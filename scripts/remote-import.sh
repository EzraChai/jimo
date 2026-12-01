#!/usr/bin/env bash
set -uo pipefail

for f in ingest/out/*.sql; do
	echo "== $f"
	ok=0
	for attempt in 1 2 3 4 5; do
		if bunx wrangler d1 execute DB --remote --file "$f" -y; then
			ok=1
			break
		fi
		echo "retry $attempt failed for $f, waiting 30s"
		sleep 30
	done
	if [ "$ok" != "1" ]; then
		echo "FAILED: $f"
		exit 1
	fi
done
echo REMOTE_IMPORT_DONE
