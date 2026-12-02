#!/usr/bin/env bash
set -uo pipefail

for f in ingest/out/003_prices_*.sql; do
	[ "$f" = "ingest/out/003_prices_000.sql" ] && continue
	echo "== $f"
	ok=0
	for attempt in 1 2 3 4 5; do
		if bunx wrangler d1 execute DB --remote --file "$f" -y; then
			ok=1
			break
		fi
		echo "retry $attempt failed for $f, waiting 20s"
		sleep 20
	done
	if [ "$ok" != "1" ]; then
		echo "FAILED: $f"
		exit 1
	fi
done

echo "PRICE_IMPORT_DONE"
bunx wrangler d1 execute DB --remote --command "SELECT MAX(date) AS max_date, COUNT(*) AS rows FROM prices" --json
