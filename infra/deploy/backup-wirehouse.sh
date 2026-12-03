#!/usr/bin/env bash
set -euo pipefail
umask 077
cd /opt/wirehouse
mkdir -p backups
stamp=$(date -u +%Y%m%dT%H%M%S%NZ)
target="backups/$stamp"
mkdir "$target"
docker compose -p wirehouse -f compose.yml exec -T db pg_dump -U wirehouse -d wirehouse -Fc > "$target/database.dump"
docker compose -p wirehouse -f compose.yml run --rm --no-deps -T --entrypoint tar api -czf - -C /data . > "$target/uploads.tar.gz"
cp .env "$target/deployment.env"
cp compose.yml "$target/compose.yml"
if [[ -f compose.network.yml ]]; then cp compose.network.yml "$target/compose.network.yml"; fi
if [[ -f compose.fcm.yml ]]; then cp compose.fcm.yml "$target/compose.fcm.yml"; fi
if [[ -f compose.runtime.yml ]]; then cp compose.runtime.yml "$target/compose.runtime.yml"; fi
if [[ -f compose.tls.yml ]]; then cp compose.tls.yml "$target/compose.tls.yml"; fi
if [[ -f compose.logging.yml ]]; then cp compose.logging.yml "$target/compose.logging.yml"; fi
readlink -f /var/www/wirehouse/current > "$target/web-release.txt"
sha256sum "$target/database.dump" "$target/uploads.tar.gz" > "$target/SHA256SUMS"
if [[ -n "${WIREHOUSE_BACKUP_PUBLIC_CERT:-}" || -n "${WIREHOUSE_ENCRYPTED_BACKUP_DIR:-}" ]]; then
  bash "$(dirname "$(realpath "$0")")/seal-backup.sh" "$target" \
    "${WIREHOUSE_BACKUP_PUBLIC_CERT:?Set the public RSA certificate path}" \
    "${WIREHOUSE_ENCRYPTED_BACKUP_DIR:?Set the encrypted backup destination}"
fi
printf '%s\n' "$target"
# Backups are retained; remove only after verifying off-server copies.
