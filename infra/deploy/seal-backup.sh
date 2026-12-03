#!/usr/bin/env bash
# Encrypt the entire completed DB/files/config pair for off-host custody.
# The origin holds the recipient's public RSA certificate only.
set -euo pipefail
umask 077
src=$(realpath -e -- "${1:?missing backup directory}")
cert=$(realpath -e -- "${2:?missing recipient certificate}")
dest=$(realpath -e -- "${3:?missing encrypted archive directory}")
[[ -d "$src" && -d "$dest" && -f "$cert" && "$src" != "$dest" && "$dest" != "$src/"* ]]
files=(database.dump uploads.tar.gz SHA256SUMS deployment.env compose.yml web-release.txt)
for extra in compose.network.yml compose.fcm.yml compose.runtime.yml compose.tls.yml compose.logging.yml; do
  if [[ -e "$src/$extra" ]]; then files+=("$extra"); fi
done
for f in "${files[@]}"; do [[ -f "$src/$f" && ! -L "$src/$f" ]]; done
openssl x509 -in "$cert" -checkend 0 -noout >/dev/null
target="$dest/$(basename -- "$src").tar.cms"
tmp=$(mktemp "$dest/.wirehouse-cms.XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT
tar -C "$src" -cf - -- "${files[@]}" | openssl cms -encrypt -binary -stream -outform DER \
  -aes-256-gcm -recip "$cert" -keyopt rsa_padding_mode:oaep -keyopt rsa_oaep_md:sha256 -out "$tmp"
# link(2) publishes the completed ciphertext without replacing a previous copy.
ln -- "$tmp" "$target"
