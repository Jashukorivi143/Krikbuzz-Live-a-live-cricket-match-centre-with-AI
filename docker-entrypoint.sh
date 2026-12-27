#!/bin/sh
set -eu

db_path="${DATABASE_PATH:-${KRIKBUZZ_DB_PATH:-/data/krikbuzz.db}}"
db_dir="$(dirname "$db_path")"

if [ "$(id -u)" -eq 0 ]; then
  mkdir -p "$db_dir"
  chown -R node:node "$db_dir"
  exec setpriv --reuid="$(id -u node)" --regid="$(id -g node)" --init-groups "$@"
fi

mkdir -p "$db_dir" 2>/dev/null || true
exec "$@"
