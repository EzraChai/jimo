import { createReadStream, existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Client } from "pg";
import { from as copyFrom } from "pg-copy-streams";

/**
 * Import ingest/out/*.sql and *.tsv into the Neon Postgres database.
 * SQL files run as statement batches (upserts); price TSVs bulk-load via COPY,
 * which is orders of magnitude faster than INSERT over a WAN link. The
 * 003_prices_000.sql window-delete (and its 45-day prune) runs before the
 * COPYs, so no PK conflicts.
 *
 * After the files load, the derived tables are RECOMPUTED from the prices
 * table in the database (latest_prices — newest price per premise+item for
 * the ranking tools, and price_history_daily — daily per-item aggregates for
 * get_price_history), so they always match whatever the DB actually holds —
 * including after the daily 3-day re-ingest and the 45-day prune.
 *
 *   NEON_DB_URL=postgres://... bun scripts/import.mjs
 *   NEON_DB_URL=postgres://... bun scripts/import.mjs --prices-only
 *   NEON_DB_URL=postgres://... bun scripts/import.mjs --concurrency=6
 *   NEON_DB_URL=postgres://... bun scripts/import.mjs --start-from=003_prices_032
 *   NEON_DB_URL=postgres://... bun scripts/import.mjs --files=003_prices_030.tsv,003_prices_031.tsv
 *   NEON_DB_URL=postgres://... bun scripts/import.mjs --snapshot-only
 *
 * Files are partitioned across `concurrency` connections; each file is
 * idempotent, so interrupted runs resume safely with --start-from.
 */

const RETRIES = 5;
const RETRY_WAIT_S = 30;
const DEFAULT_CONCURRENCY = 4;

const url = process.env.NEON_DB_URL;
if (!url) {
	console.error("NEON_DB_URL must be set to the Neon direct connection string");
	process.exit(1);
}

const arg = (name, fallback) => {
	const match = process.argv.find((a) => a.startsWith(`--${name}=`));
	return match ? match.slice(name.length + 3) : fallback;
};
const pricesOnly = process.argv.includes("--prices-only");
const snapshotOnly = process.argv.includes("--snapshot-only");
const concurrency = Math.max(1, Number(arg("concurrency", DEFAULT_CONCURRENCY)));
const startFrom = arg("start-from", "");
const filesArg = arg("files", "");

const SNAPSHOT_FILE = "020_latest_prices.tsv";
const HISTORY_FILE = "021_history_daily.tsv";

const allFiles = readdirSync("ingest/out")
	.filter((f) => f.endsWith(".sql") || f.endsWith(".tsv"))
	// legacy client-side snapshots: superseded by the in-DB recompute below
	.filter((f) => f !== SNAPSHOT_FILE && f !== HISTORY_FILE)
	.filter((f) => !pricesOnly || f.startsWith("003_"))
	.filter((f) => !startFrom || f >= startFrom)
	.filter((f) => !filesArg || filesArg.split(",").includes(f))
	.sort();
if (
	!snapshotOnly &&
	(allFiles.length === 0 || !allFiles.every((f) => existsSync(join("ingest/out", f))))
) {
	console.error("selected SQL files missing in ingest/out — run the ingest pipeline first");
	process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function importFile(file) {
	const path = join("ingest/out", file);
	for (let attempt = 1; attempt <= RETRIES; attempt++) {
		// fresh connection per attempt: after a network error the client is not
		// queryable, so reusing it would fail every retry
		const client = new Client({ connectionString: url });
		try {
			await client.connect();
			// long COPYs can outrun provider statement timeouts
			await client.query("SET statement_timeout = 0");
			if (file.endsWith(".tsv")) {
				const copy = client.query(copyFrom("COPY prices (date, premise_code, item_code, price) FROM STDIN"));
				await pipeline(createReadStream(path), copy);
			} else {
				await client.query(readFileSync(path, "utf8"));
			}
			console.log(`OK  ${path}`);
			return true;
		} catch (e) {
			// COPY is atomic: a duplicate-key error on retry means the previous
			// attempt committed server-side even though the client saw a network
			// error, so the file is fully loaded.
			if (file.endsWith(".tsv") && /duplicate key/.test(e.message)) {
				console.log(`OK  ${path} (already loaded)`);
				return true;
			}
			console.error(`retry ${attempt} failed for ${file}: ${e.message}`);
			if (attempt < RETRIES) await sleep(RETRY_WAIT_S * 1000);
		} finally {
			await client.end().catch(() => {});
		}
	}
	console.error(`FAILED ${path}`);
	return false;
}

/**
 * Recompute the derived tables from the prices table itself. Runs after the
 * file imports (or alone with --snapshot-only, e.g. after manual pruning).
 * Aggregating ~2.5M rows takes a few seconds on Neon's burst compute.
 */
async function recomputeSnapshots() {
	for (let attempt = 1; attempt <= RETRIES; attempt++) {
		const client = new Client({ connectionString: url });
		try {
			await client.connect();
			await client.query("SET statement_timeout = 0");
			await client.query("TRUNCATE latest_prices");
			await client.query(
				`INSERT INTO latest_prices (premise_code, item_code, price, date)
				 SELECT DISTINCT ON (premise_code, item_code) premise_code, item_code, price, date
				 FROM prices ORDER BY premise_code, item_code, date DESC`,
			);
			await client.query("TRUNCATE price_history_daily");
			await client.query(
				`INSERT INTO price_history_daily (item_code, date, premises, min_price, max_price, avg_price)
				 SELECT item_code, date, COUNT(DISTINCT premise_code), MIN(price), MAX(price), AVG(price)
				 FROM prices GROUP BY item_code, date`,
			);
			console.log("OK  recomputed latest_prices and price_history_daily from prices");
			return true;
		} catch (e) {
			console.error(`recompute retry ${attempt} failed: ${e.message}`);
			if (attempt < RETRIES) await sleep(RETRY_WAIT_S * 1000);
		} finally {
			await client.end().catch(() => {});
		}
	}
	console.error("FAILED recomputeSnapshots");
	return false;
}

const shards = Array.from({ length: concurrency }, () => []);
for (const [i, file] of allFiles.entries()) {
	shards[i % concurrency].push(file);
}

const results = snapshotOnly
	? []
	: await Promise.all(
			shards
				.filter((shard) => shard.length > 0)
				.map((shard) =>
					shard.reduce((p, file) => p.then(() => importFile(file)), Promise.resolve()),
				),
		);
const failed = results.some((ok) => !ok) || !(await recomputeSnapshots());

const client = new Client({ connectionString: url });
await client.connect();
await client.query("SET statement_timeout = 0");
const status = await client.query("SELECT MIN(date) AS min_date, MAX(date) AS max_date FROM prices");
const snapshot = await client.query("SELECT COUNT(*)::int AS rows FROM latest_prices");
console.log("prices:", status.rows[0], "| latest_prices:", snapshot.rows[0]);
await client.end();
process.exit(failed ? 1 : 0);
