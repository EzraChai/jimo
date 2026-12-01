import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/server";

const url = process.env.MCP_URL ?? "http://localhost:8787/mcp";

const client = new Client({ name: "claude-desktop-repro", version: "0.0.0" });
const transport = new StreamableHTTPClientTransport(new URL(url));
await client.connect(transport);
console.log("connected:", client.getServerVersion());

try {
	const tools = await client.listTools();
	console.log("tools:", tools.tools.map((t) => t.name).join(", "));

	const search = await client.callTool({ name: "search_items", arguments: { query: "telur" } });
	console.log("\nsearch_items OK, text:", search.content?.[0]?.text?.slice(0, 80));

	const result = await client.callTool({
		name: "find_cheapest",
		arguments: { item: "1110", location: "Gelugor" },
	});
	console.log("\nfind_cheapest OK");
	console.log("isError:", result.isError);
	console.log("structuredContent keys:", Object.keys(result.structuredContent ?? {}));
	console.log("results n:", result.structuredContent?.results?.length);
	console.log("text head:", result.content?.[0]?.text?.slice(0, 200));

	const basket = await client.callTool({
		name: "cheapest_basket",
		arguments: { items: ["1109", "129", "1589"], location: { lat: 3.13083, lng: 101.66944 } },
	});
	console.log("\ncheapest_basket OK, results n:", basket.structuredContent?.results?.length);
} catch (e) {
	console.error("\nCLIENT FAILED:", e.constructor.name, e.message);
	if (e.response) console.error("response body head:", String(e.response).slice(0, 300));
}
await client.close();
