#!/bin/sh
set -eu
cd "$(dirname "$0")"

data_dir="$PWD/.local/postgres"
checkout_key=$(printf '%s' "$PWD" | cksum)
socket_dir="$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null || printf '/tmp/')aksg-p125-$(id -u)-${checkout_key%% *}"
export PGHOST="$socket_dir" PGPORT=55438
export PORT=3101 HOST=127.0.0.1
umask 077
mkdir -p .local "$socket_dir"
chmod 700 "$socket_dir"

if [ ! -f "$data_dir/PG_VERSION" ]; then
  initdb -D "$data_dir" --auth-local=trust --auth-host=scram-sha-256
fi
if ! pg_ctl -D "$data_dir" status >/dev/null 2>&1; then
  pg_ctl -D "$data_dir" -l "$PWD/.local/postgres.log" -o "-h '' -p $PGPORT -k '$PGHOST'" -w start
fi
if ! psql -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname='aksg_p125_next'" | grep -q '^1$'; then
  createdb aksg_p125_next
fi
encoded_socket=$(node -p 'encodeURIComponent(process.argv[1])' "$PGHOST")
encoded_user=$(node -p 'encodeURIComponent(process.argv[1])' "$(id -un)")
export DATABASE_URL="postgres://$encoded_user@localhost:$PGPORT/aksg_p125_next?host=$encoded_socket"
exec node dev-server.js
