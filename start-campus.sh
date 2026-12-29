#!/usr/bin/env sh
# On-demand launch. No existing database is destroyed or overwritten.
set -eu
cd -- "$(dirname -- "$0")"
command -v node >/dev/null || { echo 'Node.js 24 is required.'; exit 1; }
[ -f node_modules/pg/package.json ] || npm ci
printf '1. Public reference map (no database)\n2. Local administrator and database (Docker)\n3. Local administrator (existing PostgreSQL/PostGIS)\nChoose 1, 2 or 3: '
read -r mode
case "$mode" in 2) exec npm run local:setup:docker;; 3) exec npm run local:setup:native;; 1) echo 'Open http://127.0.0.1:4174/'; exec npm start;; *) echo 'Invalid selection'; exit 2;; esac
