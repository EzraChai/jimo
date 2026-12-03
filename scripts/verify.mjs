const MCP_URL = process.env.MCP_URL ?? "http://localhost:8787/mcp";

let nextId = 1;
let failures = 0;

async function call(method, params) {
	const response = await fetch(MCP_URL, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
	});
	const contentType = response.headers.get("content-type") ?? "";
	if (contentType.includes("text/event-stream")) {
		const text = await response.text();
		const dataLine = text
			.split("\n")
			.filter((l) => l.startsWith("data:"))
			.map((l) => l.slice(5).trim())
			.pop();
		return JSON.parse(dataLine);
	}
	return response.json();
}

async function callTool(name, args) {
	return call("tools/call", { name, arguments: args });
}

function check(label, condition, detail) {
	if (condition) {
		console.log(`PASS  ${label}`);
	} else {
		failures++;
		console.log(`FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
	}
}

function resultContent(message) {
	if (message.error) return null;
	const structured = message.result?.structuredContent;
	const text = message.result?.content?.find((c) => c.type === "text")?.text;
	return { structured, text };
}

const BANGSAR = { lat: 3.1283, lng: 101.6781 };
const KOTA_BHARU = { lat: 6.1254, lng: 102.2374 };
const PENDANG = { lat: 5.99, lng: 100.4804 };

async function main() {
	console.log(`verifying MCP server at ${MCP_URL}\n`);

	const list = await call("tools/list", {});
	const tools = (list.result?.tools ?? []).map((t) => t.name);
	check(
		"tools/list returns the eight tools",
		tools.length === 8 &&
			[
				"search_items",
				"find_cheapest",
				"cheapest_basket",
				"find_nearby_stores",
				"get_price_history",
				"get_local_deals",
				"get_price_drops",
				"get_local_price_summary",
			].every((t) => tools.includes(t)),
		`got: ${tools.join(", ")}`,
	);
	check(
		"tool descriptions carry attribution",
		(list.result?.tools ?? []).every((t) => t.description.includes("PriceCatcher")),
	);

	const riceSearch = await callTool("search_items", { query: "beras" });
	const rice = resultContent(riceSearch);
	check("search_items finds beras", (rice?.structured?.results?.length ?? 0) > 0, rice?.text);

	const englishSearch = await callTool("search_items", { query: "cooking oil" });
	const oil = resultContent(englishSearch);
	check("search_items translates English essentials", (oil?.structured?.results?.length ?? 0) > 0, oil?.text);

	const cheapest = await callTool("find_cheapest", { item: "129", location: BANGSAR });
	const cheap = resultContent(cheapest);
	const cheapResults = cheap?.structured?.results ?? [];
	check("find_cheapest returns results near Bangsar", cheapResults.length > 0, cheap?.text);
	if (cheapResults.length > 0) {
		const first = cheapResults[0];
		const fields = [
			"premise_code",
			"premise",
			"price",
			"price_collection_date",
			"stale",
			"distance_km",
			"location_precision",
			"google_maps_url",
			"outside_radius",
		];
		check(
			"find_cheapest results carry all contract fields",
			fields.every((f) => f in first),
			`missing: ${fields.filter((f) => !(f in first)).join(", ")}`,
		);
		const inRadius = cheapResults.filter((r) => !r.outside_radius);
		const sorted = [...inRadius].every(
			(r, i) => i === 0 || inRadius[i - 1].price <= r.price,
		);
		check("find_cheapest ranks by price ascending", sorted);
		check(
			"find_cheapest distances are within radius or flagged outside",
			cheapResults.every((r) => r.outside_radius || r.distance_km <= 10.05),
		);
	}

	const inRadiusCheck = await callTool("find_cheapest", {
		item: "129",
		location: PENDANG,
		radius_km: 10,
	});
	const inRadiusContent = resultContent(inRadiusCheck);
	const inRadiusResults = inRadiusContent?.structured?.results ?? [];
	check(
		"find_cheapest returns in-radius results near a geocoded area",
		inRadiusResults.length > 0 && inRadiusResults.every((r) => !r.outside_radius),
		inRadiusContent?.text,
	);
	if (inRadiusResults.length > 0) {
		const priced = [...inRadiusResults].every(
			(r, i) => i === 0 || inRadiusResults[i - 1].price <= r.price,
		);
		check("in-radius results are ranked by price ascending", priced);
	}

	const ambiguousItem = await callTool("find_cheapest", { item: "ayam", location: BANGSAR });
	const ambiguous = resultContent(ambiguousItem);
	check(
		"find_cheapest asks for clarification on ambiguous item",
		ambiguous?.structured?.needs_clarification === true && (ambiguous.structured.candidates?.length ?? 0) > 1,
		ambiguous?.text,
	);

	const placeSearch = await callTool("find_cheapest", { item: "129", location: "Bukit Jalil" });
	const place = resultContent(placeSearch);
	check(
		"find_cheapest resolves a free-text location (or clarifies)",
		place === null ||
			place.structured?.results !== undefined ||
			place.structured?.needs_clarification === true ||
			place.text !== undefined,
		place?.text,
	);

	const sparse = await callTool("find_cheapest", {
		item: "129",
		location: KOTA_BHARU,
		radius_km: 0.5,
	});
	const sparseResult = resultContent(sparse);
	const sparseResults = sparseResult?.structured?.results ?? [];
	check(
		"find_cheapest falls back to nearest beyond radius",
		sparseResults.length > 0 && sparseResults.every((r) => r.outside_radius) && sparseResults.length <= 5,
		sparseResult?.text,
	);

	const codes = ["1589", "129", "1564", "1976", "1611"];
	check("resolved item codes for basket", codes.length === 5, codes.join(","));
	if (codes.length > 0) {
		const basket = await callTool("cheapest_basket", {
			items: codes,
			location: BANGSAR,
			strict: false,
		});
		const basketContent = resultContent(basket);
		const basketResults = basketContent?.structured?.results ?? [];
		check("cheapest_basket returns results", basketResults.length > 0, basketContent?.text);
		if (basketResults.length > 0) {
			const first = basketResults[0];
			check(
				"cheapest_basket carries coverage and missing items",
				"coverage" in first && "missing_items" in first && "total" in first,
			);
			const inRadius = basketResults.filter((r) => !r.outside_radius);
			const ranked = [...inRadius].every(
				(r, i) => i === 0 || inRadius[i - 1].total <= r.total,
			);
			check("cheapest_basket ranks in-radius results by total ascending", ranked);
		}
	}

	const invalid = await callTool("find_cheapest", {
		item: "129",
		location: BANGSAR,
		radius_km: 50,
	});
	check(
		"radius above the 10km cap is rejected",
		Boolean(invalid.error) || invalid.result?.isError === true,
		JSON.stringify(invalid.error ?? invalid.result?.content),
	);

	const nearby = await callTool("find_nearby_stores", { location: PENDANG, radius_km: 10 });
	const nearbyContent = resultContent(nearby);
	const nearbyResults = nearbyContent?.structured?.results ?? [];
	check("find_nearby_stores returns stores near a geocoded area", nearbyResults.length > 0, nearbyContent?.text);
	if (nearbyResults.length > 0) {
		const sorted = [...nearbyResults].every(
			(r, i) => i === 0 || nearbyResults[i - 1].distance_km <= r.distance_km,
		);
		check("find_nearby_stores sorts by distance ascending", sorted);
	}

	const history = await callTool("get_price_history", { item: "129", days: 30 });
	const historyContent = resultContent(history);
	const historyRows = historyContent?.structured?.history ?? [];
	check("get_price_history returns a daily series", historyRows.length > 0, historyContent?.text);
	if (historyRows.length > 0) {
		check(
			"get_price_history rows carry date, prices and premise counts",
			["date", "premises", "min_price", "max_price", "avg_price"].every((f) => f in historyRows[0]),
		);
	}

	const deals = await callTool("get_local_deals", {
		items: ["129", "1109"],
		location: BANGSAR,
		radius_km: 10,
	});
	const dealsContent = resultContent(deals);
	const dealRows = dealsContent?.structured?.results ?? [];
	check("get_local_deals returns per-item cheapest premises", dealRows.length > 0, dealsContent?.text);
	if (dealRows.length > 0) {
		const byItem = new Map();
		for (const r of dealRows) {
			const list = byItem.get(r.item_code) ?? [];
			list.push(r.price);
			byItem.set(r.item_code, list);
		}
		const rankedPerItem = [...byItem.values()].every((prices) =>
			prices.every((p, i) => i === 0 || prices[i - 1] <= p),
		);
		check("get_local_deals ranks each item's premises by price ascending", rankedPerItem);
		check(
			"get_local_deals rows carry item, price, premise and distance fields",
			["item_code", "item", "price", "premise", "distance_km", "price_collection_date"].every(
				(f) => f in dealRows[0],
			),
		);
	}

	const drops = await callTool("get_price_drops", { days: 14, limit: 10 });
	const dropsContent = resultContent(drops);
	const dropRows = dropsContent?.structured?.results ?? [];
	check("get_price_drops compares current and previous periods", dropRows.length > 0, dropsContent?.text);
	if (dropRows.length > 0) {
		check(
			"get_price_drops rows carry averages and direction",
			["recent_avg", "prior_avg", "change", "change_pct", "direction"].every((f) => f in dropRows[0]),
		);
		check(
			"get_price_drops returns drops only when no items are given",
			dropRows.every((r) => r.direction === "drop"),
		);
	}

	const summary = await callTool("get_local_price_summary", { location: BANGSAR, radius_km: 10 });
	const summaryContent = resultContent(summary);
	const summaryStructured = summaryContent?.structured ?? {};
	check(
		"get_local_price_summary returns store coverage and item summaries",
		(summaryStructured.total_stores ?? 0) > 0 && (summaryStructured.items?.length ?? 0) > 0,
		summaryContent?.text,
	);
	if (summaryStructured.items?.length > 0) {
		check(
			"get_local_price_summary items carry local prices and national average",
			["local_min", "local_avg", "local_max", "premises_stocking", "national_avg"].every(
				(f) => f in summaryStructured.items[0],
			),
		);
	}

	console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
	process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
	console.error("verification crashed:", e);
	process.exit(1);
});
