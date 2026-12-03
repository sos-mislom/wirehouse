#!/usr/bin/env bash
# One-off cutover after registrar delegation. The existing HTTPS origin serves
# mobile clients and 1C throughout. Certbot subsequently renews via webroot.
set -eu
base=/etc/nginx/sites-available/wirehouse.conf
alias=/etc/nginx/sites-available/wirehouse-bytrix.conf
old=sklad-kontur.92.118.115.96.nip.io
webroot=/var/www/wirehouse/acme
hosts=(bytrix.ru www.bytrix.ru)
dns_ready() {
  local resolver host
  for resolver in local cloudflare; do
    local -a server=()
    if [[ "$resolver" == cloudflare ]]; then server=(@1.1.1.1); fi
    for host in "${hosts[@]}"; do
      [[ "$(dig "${server[@]}" "$host" A +short +time=3 +tries=1)" == 92.118.115.96 ]] || return 1
      [[ -z "$(dig "${server[@]}" "$host" AAAA +short +time=3 +tries=1)" ]] || return 1
    done
  done
}
[[ "$(readlink -f /etc/nginx/sites-enabled/wirehouse-bytrix.conf)" == "$alias" ]]
if grep -q '^# bytrix HTTPS enabled$' "$alias"; then exit 0; fi
grep -q '^# Wirehouse custom domain, pending public DNS and certificate issuance\.$' "$alias"
deadline=$((SECONDS + 172800))
until dns_ready; do
  if (( SECONDS >= deadline )); then echo 'DNS cutover timed out' >&2; exit 1; fi
  sleep 300
done
for attempt in 1 2 3; do
  if certbot certonly --non-interactive --keep-until-expiring --webroot -w "$webroot" \
      --cert-name bytrix.ru -d bytrix.ru -d www.bytrix.ru; then break; fi
  if [[ "$attempt" == 3 ]]; then exit 1; fi
  sleep 3600
done
exec 9>/opt/wirehouse/.deploy.lock
flock -w 120 9
backup=$(mktemp "${alias}.pre-tls.XXXXXX")
cp -p "$alias" "$backup"
candidate=$(mktemp "${alias}.next.XXXXXX")
python3 - "$base" "$backup" "$candidate" "$old" <<'PY'
from pathlib import Path
import sys
base, pending, output = map(Path, sys.argv[1:4])
old = sys.argv[4]
source = base.read_text()
name = f"    server_name {old};"
assert source.count(name) == 1
block = source[source.rindex("\nserver {", 0, source.index(name)):]
assert block.count("\nserver {") == 1 and "root /var/www/wirehouse/current;" in block
cert = "/etc/letsencrypt/live/wirehouse.92.118.115.96.nip.io/"
assert block.count(cert) == 2
block = block.replace(name, "    server_name bytrix.ru www.bytrix.ru;")
block = block.replace(cert, "/etc/letsencrypt/live/bytrix.ru/")
block = block.replace(f"wss://{old}", "wss://bytrix.ru wss://www.bytrix.ru")
http = pending.read_text()
redirect = f"return 302 https://{old}$request_uri;"
assert http.count(redirect) == 1
http = http[http.index("server {"):].replace(redirect, "return 301 https://bytrix.ru$request_uri;")
output.write_text("# bytrix HTTPS enabled\n" + http + block)
PY
chmod 644 "$candidate"
mv -T "$candidate" "$alias"
rollback() {
  cp -p "$backup" "$alias"
  nginx -t && systemctl reload nginx
}
if ! nginx -t || ! systemctl reload nginx; then rollback; exit 1; fi
for host in "${hosts[@]}"; do
  local_get=(curl --noproxy '*' --resolve "$host:443:127.0.0.1" --connect-timeout 3 --max-time 10 --silent --show-error)
  if ! "${local_get[@]}" --retry 4 --retry-all-errors -f "https://$host/health" -o /dev/null ||
     ! "${local_get[@]}" -f "https://$host/" | grep -qi '<title>bytrix' ||
     [[ "$("${local_get[@]}" -H "Origin: https://$host" -o /dev/null -w '%{http_code}' "https://$host/api/auth/csrf")" != 401 ]]; then
    rollback
    exit 1
  fi
done
echo 'bytrix.ru and www.bytrix.ru are serving the application over HTTPS'
