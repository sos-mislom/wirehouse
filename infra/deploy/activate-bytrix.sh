#!/usr/bin/env bash
# Keep the existing mobile and 1C origin available. Each hostname has its own
# certificate so validating www cannot hold up the application.
set -euo pipefail
base=/etc/nginx/sites-available/wirehouse.conf
site=/etc/nginx/sites-available/wirehouse-bytrix.conf
webroot=/var/www/wirehouse/acme
old=sklad-kontur.92.118.115.96.nip.io
[[ "$(readlink -f /etc/nginx/sites-enabled/wirehouse-bytrix.conf)" == "$site" ]]

ensure_certificate() {
  local host=$1 directory=/etc/letsencrypt/live/$1
  if [[ -s "$directory/fullchain.pem" && -s "$directory/privkey.pem" ]] &&
     openssl x509 -in "$directory/fullchain.pem" -checkend 86400 -noout >/dev/null &&
     openssl verify -verify_hostname "$host" -untrusted "$directory/chain.pem" "$directory/cert.pem" >/dev/null; then
    return
  fi
  local credentials=/etc/letsencrypt/bytrix-private/cloudflare.ini
  local -a auth=(--webroot -w "$webroot")
  if [[ -s "$credentials" ]]; then
    auth=(--dns-cloudflare --dns-cloudflare-credentials "$credentials" --dns-cloudflare-propagation-seconds 30)
  fi
  certbot certonly --non-interactive --keep-until-expiring "${auth[@]}" --cert-name "$host" -d "$host"
}

publish() (
  local include_www=$1 candidate backup
  exec 9>/opt/wirehouse/.deploy.lock
  flock -w 120 9
  candidate=$(mktemp "${site}.new.XXXXXX")
  backup=$(mktemp "${site}.previous.XXXXXX")
  trap 'rm -f -- "$candidate" "$backup"' EXIT
  cp -p "$site" "$backup"
  python3 - "$base" "$candidate" "$old" "$include_www" "$site" <<'PY'
from pathlib import Path
import sys
base, candidate, old, include_www, previous = sys.argv[1:]
source = Path(base).read_text()
name = f"    server_name {old};"
assert source.count(name) == 1
block = source[source.rindex("\nserver {", 0, source.index(name)):]
cert = "/etc/letsencrypt/live/wirehouse.92.118.115.96.nip.io/"
assert block.count("\nserver {") == 1 and block.count(cert) == 2 and "root /var/www/wirehouse/current;" in block
block = block.replace(name, "    server_name bytrix.ru;").replace(cert, "/etc/letsencrypt/live/bytrix.ru/").replace(f"wss://{old}", "wss://bytrix.ru")
http = """server {
    listen 80;
    listen [::]:80;
    server_name bytrix.ru www.bytrix.ru;
    access_log /var/log/nginx/wirehouse.access.log wirehouse_minimal;
    error_log /dev/null;
    location ^~ /.well-known/acme-challenge/ {
        root /var/www/wirehouse/acme;
        default_type text/plain;
        try_files $uri =404;
    }
    location / { return 301 https://bytrix.ru$request_uri; }
}
"""
www = """
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name www.bytrix.ru;
    access_log /var/log/nginx/wirehouse.access.log wirehouse_minimal;
    error_log /dev/null;
    ssl_certificate /etc/letsencrypt/live/www.bytrix.ru/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/www.bytrix.ru/privkey.pem;
    return 308 https://bytrix.ru$request_uri;
}
"""
# This alias loads before the original site on Debian. Preserve the format
# installed here by enable-private-access-log.py across hostname renewals.
declaration = "".join(line for line in Path(previous).read_text().splitlines(keepends=True)
                      if line.startswith("log_format wirehouse_minimal "))
if not declaration and "log_format wirehouse_minimal " not in source:
    # Support initial activation on the older installation before the format
    # is installed. There is no safe named stream for its redirect-only sites.
    http = http.replace("access_log /var/log/nginx/wirehouse.access.log wirehouse_minimal;", "access_log off;")
    www = www.replace("access_log /var/log/nginx/wirehouse.access.log wirehouse_minimal;", "access_log off;")
Path(candidate).write_text(declaration + http + block + (www if include_www == "yes" else ""))
PY
  if ! cmp -s "$candidate" "$site"; then
    chmod 644 "$candidate"
    mv -T "$candidate" "$site"
  fi
  probe=(curl --noproxy '*' --fail --silent --show-error --connect-timeout 4 --max-time 10 --retry 4 --retry-all-errors)
  verify() {
    local home target
    "${probe[@]}" --resolve bytrix.ru:443:127.0.0.1 https://bytrix.ru/health >/dev/null || return 1
    home=$("${probe[@]}" --resolve bytrix.ru:443:127.0.0.1 https://bytrix.ru/) || return 1
    grep -qi '<title>bytrix' <<< "$home" || return 1
    if [[ "$include_www" == yes ]]; then
      target=$("${probe[@]}" --resolve www.bytrix.ru:443:127.0.0.1 -o /dev/null -w '%{http_code} %{redirect_url}' 'https://www.bytrix.ru/health?probe=1') || return 1
      [[ "$target" == '308 https://bytrix.ru/health?probe=1' ]] || return 1
    fi
  }
  if ! nginx -t || ! systemctl reload nginx || ! verify; then
    cp -p "$backup" "$site"
    nginx -t && systemctl reload nginx
    return 1
  fi
)

if grep -q '^log_format wirehouse_minimal ' "$base"; then
  # The earlier alias must declare the shared format before using it.
  python3 "$(dirname "$(realpath "$0")")/enable-private-access-log.py"
fi
ensure_certificate bytrix.ru
if ! [[ -s /etc/letsencrypt/live/www.bytrix.ru/fullchain.pem ]] && ! grep -Eq '^[[:space:]]*server_name .*www\.bytrix\.ru.*;' <(sed -n '/listen .*443/,$p' "$site"); then
  publish no
fi
ensure_certificate www.bytrix.ru
publish yes
# Renewal happens in Certbot's system timer. Load the renewed keypair only
# after verifying nginx's complete configuration.
install -d -m 755 /etc/letsencrypt/renewal-hooks/deploy
install -m 755 /dev/stdin /etc/letsencrypt/renewal-hooks/deploy/bytrix-reload.sh <<'HOOK'
#!/bin/sh
case "$RENEWED_LINEAGE" in
  /etc/letsencrypt/live/bytrix.ru|/etc/letsencrypt/live/www.bytrix.ru)
    nginx -t && systemctl reload nginx ;;
esac
HOOK
