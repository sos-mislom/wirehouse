#!/usr/bin/env bash
# Run as root inside the private /opt/wirehouse/monitoring directory.
set -euo pipefail
cd "$(dirname "$0")"
test "$PWD" = /opt/wirehouse/monitoring
umask 077
chmod 0700 .
install -d -m 0700 keys
if ! docker network inspect bytrix_scrape >/dev/null 2>&1; then
  docker network create --internal bytrix_scrape >/dev/null
fi
test "$(docker network inspect -f '{{.Internal}}' bytrix_scrape)" = true
# Fail closed on partial restores. Grafana only reads the initial password on first boot.
if [[ ! -e keys/admin && ! -e keys/secret && ! -e keys/scrape && ! -e keys/api ]]; then
  if docker volume inspect bytrix-monitor_grafana-data >/dev/null 2>&1; then
    echo 'Restore existing keys before restarting Grafana.' >&2
    exit 1
  fi
  openssl rand -hex 32 | sed 's/^/G7!r/' > keys/admin
  openssl rand -hex 32 > keys/secret
  openssl rand -hex 32 > keys/scrape
  cp keys/scrape keys/api
fi
test "$(wc -l < keys/admin)" -le 1
grep -Eq '^.{32,}$' keys/admin
grep -Eq '^[0-9a-f]{64}$' keys/secret
grep -Eq '^[0-9a-f]{64}$' keys/api
cmp -s keys/scrape keys/api
chown 472:472 keys/admin keys/secret
chown 65534:65534 keys/scrape
chown 1000:1000 keys/api
chmod 0400 keys/{secret,admin,api,scrape}
install -d -m 0755 provisioning/{plugins,alerting}
chmod 0755 boards provisioning provisioning/{dashboards,datasources}
chmod 0644 boards/bytrix.json prometheus.yml provisioning/*/*.yml
docker compose config --quiet
docker compose run --rm --no-deps -T --entrypoint /bin/promtool prometheus check config /etc/prometheus/prometheus.yml </dev/null
docker compose up -d </dev/null
install -m 0600 compose.monitoring.yml ../compose.monitoring.yml
