#!/usr/bin/env bash
set -euo pipefail

DAYS="${1:-3}"

echo "== ingesting last $DAYS day(s) of PriceCatcher data"
ingest/.venv/bin/python ingest/ingest.py --days "$DAYS"

echo "== geocoding any new premises"
ingest/.venv/bin/python ingest/geocode.py run --interval 15

echo "== finalizing coordinates"
ingest/.venv/bin/python ingest/geocode.py finalize

echo "== importing into local D1"
for f in ingest/out/*.sql; do
	bunx wrangler d1 execute DB --local --file "$f" -y >/dev/null
done

echo "== importing into remote D1"
bash scripts/remote-import.sh

echo "== data freshness"
bunx wrangler d1 execute DB --remote --command "SELECT MIN(date) AS min_date, MAX(date) AS max_date, COUNT(*) AS rows FROM prices" --json
