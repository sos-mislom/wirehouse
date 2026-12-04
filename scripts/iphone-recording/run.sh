#!/bin/bash
set -euo pipefail
export CAPTURE_DIR="$RUNNER_TEMP/bytrix-iphone"
mkdir -p "$CAPTURE_DIR"
pgbin=''
for version in 17 16 15 14 18; do
  candidate="$(brew --prefix)/opt/postgresql@$version/bin"
  if [[ -x "$candidate/initdb" ]]; then pgbin="$candidate"; break; fi
done
if [[ -z "$pgbin" ]]; then brew install postgresql@16; pgbin="$(brew --prefix postgresql@16)/bin"; fi
"$pgbin/initdb" -A trust -U bytrix_ci -D "$CAPTURE_DIR/pg" --locale=C --encoding=UTF8 >/dev/null
"$pgbin/pg_ctl" -D "$CAPTURE_DIR/pg" -o "-h 127.0.0.1 -p 19444" -l "$CAPTURE_DIR/pg.log" -w start
export TEST_POSTGRES_URL=postgres://bytrix_ci@127.0.0.1:19444/postgres
ossl="$(brew --prefix)/opt/openssl@3/bin/openssl"
[[ -x "$ossl" ]] || ossl=openssl
"$ossl" req -x509 -newkey rsa:2048 -nodes -days 2 -subj '/CN=Bytrix disposable recording CA' -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign' -keyout "$CAPTURE_DIR/ca.key" -out "$CAPTURE_DIR/ca.crt" >/dev/null 2>&1
"$ossl" req -new -newkey rsa:2048 -nodes -subj '/CN=127.0.0.1' -keyout "$CAPTURE_DIR/tls.key" -out "$CAPTURE_DIR/tls.csr" >/dev/null 2>&1
printf '%s\n' 'subjectAltName=IP:127.0.0.1,DNS:localhost' 'extendedKeyUsage=serverAuth' 'keyUsage=digitalSignature,keyEncipherment' > "$CAPTURE_DIR/ext"
"$ossl" x509 -req -in "$CAPTURE_DIR/tls.csr" -CA "$CAPTURE_DIR/ca.crt" -CAkey "$CAPTURE_DIR/ca.key" -CAcreateserial -days 2 -extfile "$CAPTURE_DIR/ext" -out "$CAPTURE_DIR/tls.crt"
node scripts/iphone-recording/api.mjs &
api_pid=$!
trap 'kill "$api_pid" 2>/dev/null || true; wait "$api_pid" || true; "$pgbin/pg_ctl" -D "$CAPTURE_DIR/pg" -m fast stop' EXIT
for ((i=0;i<100;i++)); do [[ -f "$CAPTURE_DIR/backend-ready" ]] && break; kill -0 "$api_pid"; sleep 1; done
test -f "$CAPTURE_DIR/backend-ready"
python3 scripts/iphone-recording/record.py
