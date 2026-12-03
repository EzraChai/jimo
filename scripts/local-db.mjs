import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { readFileSync, readdirSync } from "node:fs";

/**
 * Local Postgres stand-in for `bun run dev`: loads ingest/out/*.sql into
 * PGlite (WASM Postgres) and exposes it on the Postgres wire protocol, so the
 * Worker connects exactly like it would to Supabase:
 *
 *   export CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_DB="postgres://postgres:postgres@127.0.0.1:5433/postgres"
 *   bun scripts/local-db.mjs        # in one terminal
 *   bun run dev                     # in another
 */
const port = Number(process.env.PORT ?? 5433);

const db = new PGlite();
const files = readdirSync("ingest/out")
	.filter((f) => f.endsWith(".sql"))
	.sort();
for (const f of files) {
	const t0 = Date.now();
	await db.exec(readFileSync(`ingest/out/${f}`, "utf8"));
	console.log(`loaded ${f} (${Date.now() - t0}ms)`);
}
const counts = await db.query(
	"SELECT (SELECT COUNT(*)::int FROM prices) AS prices, (SELECT MAX(date) FROM prices) AS max_date",
);
console.log("fixture:", counts.rows[0]);

const server = new PGLiteSocketServer({ db, port, maxConnections: 10 });
await server.start();
console.log(`PGlite listening on postgres://postgres:postgres@127.0.0.1:${port}/postgres`);
