import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname === "/health") {
			try {
				const stats = await env.DB.prepare(
					`SELECT (SELECT MAX(date) FROM prices) AS max_price_date,
							(SELECT MIN(date) FROM prices) AS min_price_date,
							(SELECT COUNT(*) FROM prices) AS price_rows,
							(SELECT COUNT(*) FROM premises) AS premises,
							(SELECT COUNT(*) FROM items) AS items`,
				).first();
				const precision = await env.DB.prepare(
					"SELECT location_precision, COUNT(*) AS n FROM premises GROUP BY location_precision",
				).all();
				return Response.json({
					status: "ok",
					...stats,
					location_precision: precision.results ?? [],
				});
			} catch (e) {
				return Response.json({ status: "degraded", error: String(e) }, { status: 503 });
			}
		}
		const handler = createMcpHandler(() => createServer(env.DB));
		return handler(request, env, ctx);
	},
} satisfies ExportedHandler<Env>;
