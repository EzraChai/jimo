#!/usr/bin/env bash
# Full refresh: ingest PriceCatcher window, geocode new premises, import into Supabase.
# Requires SUPABASE_DB_URL (direct connection string, not the pooled one).
set -euo pipefail

DAYS="${1:-3}"

: "${SUPABASE_DB_URL:?SUPABASE_DB_URL must be set to the Supabase connection string}"

echo "== ingesting last $DAYS day(s) of PriceCatcher data"
ingest/.venv/bin/python ingest/ingest.py --days "$DAYS"

echo "== geocoding any new premises"
ingest/.venv/bin/python ingest/geocode.py run --interval 15

echo "== finalizing coordinates"
ingest/.venv/bin/python ingest/geocode.py finalize

echo "== importing into Supabase"
bun scripts/import.mjs
