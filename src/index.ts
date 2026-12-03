import { createMcpHandler } from "agents/mcp/server";
import type { Db } from "./db";
import { PgDb } from "./db";
import { createServer } from "./server";

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname === "/health") {
			let db: Db;
			try {
				db = await PgDb.connect(env.DB.connectionString);
			} catch (e) {
				return Response.json({ status: "degraded", error: String(e) }, { status: 503 });
			}
			try {
				// row counts come from planner statistics (pg_class.reltuples):
				// full COUNT(*) scans over the price table do not fit the
				// database's small compute + statement timeout
				const stats = (
					await db.query<{
						max_price_date: string | null;
						min_price_date: string | null;
						price_rows: number;
						premises: number;
						items: number;
					}>(
						`SELECT (SELECT MAX(date) FROM prices) AS max_price_date,
								(SELECT MIN(date) FROM prices) AS min_price_date,
								(SELECT reltuples::int FROM pg_class WHERE relname = 'prices') AS price_rows,
								(SELECT reltuples::int FROM pg_class WHERE relname = 'premises') AS premises,
								(SELECT reltuples::int FROM pg_class WHERE relname = 'items') AS items`,
					)
				)[0];
				const precision = await db.query<{ location_precision: string | null; n: number }>(
					"SELECT location_precision, COUNT(*)::int AS n FROM premises GROUP BY location_precision",
				);
				return Response.json({ status: "ok", ...stats, location_precision: precision });
			} catch (e) {
				return Response.json({ status: "degraded", error: String(e) }, { status: 503 });
			} finally {
				await db.close();
			}
		}
		const db = await PgDb.connect(env.DB.connectionString);
		const handler = createMcpHandler(() => createServer(db));
		const response = await handler(request, env, ctx);
		// MCP responses stream; tool queries may still run while the body is
		// in flight, so only close the connection once the stream completes.
		if (!response.body) {
			ctx.waitUntil(db.close());
			return response;
		}
		const { readable, writable } = new TransformStream();
		ctx.waitUntil(response.body.pipeTo(writable).then(db.close, db.close));
		return new Response(readable, response);
	},
} satisfies ExportedHandler<Env>;
