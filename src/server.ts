import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { translateQuery } from "./alias";
import type { Db } from "./db";
import {
	ATTRIBUTION,
	cheapestBasket,
	findCheapest,
	findNearbyStores,
	getLocalDeals,
	getLocalPriceSummary,
	getPriceDrops,
	getPriceHistory,
	resolveItem,
	resolveLocation,
	searchItems,
	type BasketResult,
	type CheapestResult,
	type DealResult,
	type ItemRow,
	type LocalItemSummary,
	type NearbyStoreResult,
	type PriceDropResult,
	type PriceHistoryPoint,
	type StoreTypeCount,
} from "./query";

const locationSchema = z.union([
	z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180) }),
	z.string().min(1),
]);

const clarificationSchema = z.object({
	needs_clarification: z.boolean().optional(),
	query: z.string().optional(),
	kind: z.string().optional(),
	candidates: z
		.array(
			z.object({
				label: z.string(),
				lat: z.number().optional(),
				lng: z.number().optional(),
				item_code: z.string().optional(),
				unit: z.string().optional(),
			}),
		)
		.max(4)
		.optional(),
});

const searchItemsOutput = z.object({
	results: z.array(
		z.object({
			item_code: z.string(),
			item: z.string(),
			unit: z.string(),
			item_group: z.string(),
			item_category: z.string(),
		}),
	),
	attribution: z.array(z.string()),
});

const findCheapestOutput = z.object({
	results: z
		.array(
			z.object({
				premise_code: z.string(),
				premise: z.string(),
				premise_note: z.string().nullable().optional(),
				premise_type: z.string().nullable(),
				address: z.string().nullable(),
				district: z.string().nullable(),
				state: z.string().nullable(),
				price: z.number(),
				price_collection_date: z.string(),
				stale: z.boolean(),
				distance_km: z.number(),
				location_precision: z.string().nullable(),
				google_maps_url: z.string().nullable(),
				outside_radius: z.boolean(),
			}),
		)
		.optional(),
	outliers_excluded: z.number().optional(),
	attribution: z.array(z.string()).optional(),
}).merge(clarificationSchema);

const basketOutput = z
	.object({
		results: z
			.array(
				z.object({
					premise_code: z.string(),
					premise: z.string(),
					premise_note: z.string().nullable().optional(),
					premise_type: z.string().nullable(),
					address: z.string().nullable(),
					district: z.string().nullable(),
					state: z.string().nullable(),
					total: z.number(),
					coverage: z.object({ found: z.number(), requested: z.number() }),
					missing_items: z.array(z.object({ item_code: z.string(), item: z.string() })),
					stale_items: z.array(
						z.object({
							item_code: z.string(),
							item: z.string(),
							price_collection_date: z.string(),
						}),
					),
					distance_km: z.number(),
					location_precision: z.string().nullable(),
					google_maps_url: z.string().nullable(),
					outside_radius: z.boolean(),
				}),
			)
			.optional(),
		attribution: z.array(z.string()).optional(),
	})
	.merge(clarificationSchema);

const dealOutput = z
	.object({
		results: z
			.array(
				z.object({
					item_code: z.string(),
					item: z.string(),
					unit: z.string(),
					price: z.number(),
					price_collection_date: z.string(),
					stale: z.boolean(),
					premise_code: z.string(),
					premise: z.string(),
					premise_note: z.string().nullable().optional(),
					premise_type: z.string().nullable(),
					address: z.string().nullable(),
					district: z.string().nullable(),
					state: z.string().nullable(),
					distance_km: z.number(),
					location_precision: z.string().nullable(),
					google_maps_url: z.string().nullable(),
					outside_radius: z.boolean(),
				}),
			)
			.optional(),
		attribution: z.array(z.string()).optional(),
	})
	.merge(clarificationSchema);

const dropsOutput = z
	.object({
		results: z
			.array(
				z.object({
					item_code: z.string(),
					item: z.string(),
					unit: z.string(),
					recent_avg: z.number(),
					prior_avg: z.number(),
					change: z.number(),
					change_pct: z.number(),
					direction: z.enum(["drop", "rise"]),
					recent_premises: z.number(),
				}),
			)
			.optional(),
		attribution: z.array(z.string()).optional(),
	})
	.merge(clarificationSchema);

const summaryOutput = z
	.object({
		total_stores: z.number().optional(),
		stores_by_type: z
			.array(
				z.object({
					premise_type: z.string().nullable(),
					count: z.number(),
				}),
			)
			.optional(),
		items: z
			.array(
				z.object({
					item_code: z.string(),
					item: z.string(),
					unit: z.string(),
					premises_stocking: z.number(),
					local_min: z.number(),
					local_avg: z.number(),
					local_max: z.number(),
					stale_prices: z.number(),
					national_avg: z.number().nullable(),
				}),
			)
			.optional(),
		window_days: z.number().optional(),
		attribution: z.array(z.string()).optional(),
	})
	.merge(clarificationSchema);

const DEFAULT_ESSENTIALS = ["beras", "telur", "minyak masak", "ayam", "gula", "garam"];

const SEARCH_ITEMS_DESCRIPTION = `Search PriceCatcher standardized grocery items by name in Bahasa Malaysia or English (English essentials auto-translate: rice→beras, eggs→telur, cooking oil→minyak masak, chicken→ayam, onion→bawang). If the user asks in another language (Chinese, Tamil, ...), YOU translate the item term to Bahasa Malaysia or English before calling — the server only understands BM and English. Use this first to find the exact item_code before calling find_cheapest or cheapest_basket. Data: KPDN/DOSM PriceCatcher (data.gov.my), CC BY 4.0.`;

const FIND_CHEAPEST_DESCRIPTION = `Find premises (stores/markets) near a location with the lowest recorded price for one item, ranked by price then distance. Results include price, price collection date, distance, geocode precision and a Google Maps directions link. Prices are KPDN collector observations, not live shelf prices; results older than the freshness window are flagged stale. Premise names come from the official dataset and may use old brandings (e.g. Tesco is now Lotus's; a premise_note flags this). Location: either {lat, lng} or a free-text place/district name (e.g. "Bangsar", "Petaling"). If the location or item is ambiguous the tool returns needs_clarification with candidates — ask the user, then re-call with the chosen candidate's lat/lng or item_code. Data: KPDN/DOSM PriceCatcher (data.gov.my), CC BY 4.0. Geocoding: © OpenStreetMap contributors (ODbL).`;

const CHEAPEST_BASKET_DESCRIPTION = `Rank premises near a location by the total price of a shopping basket (max 20 items). Premises are ranked by the total of the items they stock; each result reports coverage (found/requested), missing items, and stale-dated prices. strict=true keeps only premises stocking every item. Items are PriceCatcher item_codes or free text (Bahasa Malaysia; common English terms auto-translated; translate other languages to BM/English before calling) — call search_items to discover codes. Ambiguous items or locations return needs_clarification with candidates. Data: KPDN/DOSM PriceCatcher (data.gov.my), CC BY 4.0. Geocoding: © OpenStreetMap contributors (ODbL).`;

const FIND_NEARBY_STORES_DESCRIPTION = `List grocery premises (supermarkets, wet markets, sundry shops) near a location, sorted by distance, with type, address, geocode precision and Google Maps links. Use this when the user wants to discover stores rather than compare a specific item. Location: {lat, lng} or a place/district name (e.g. "Bangsar"). If nothing is within the radius, the 5 nearest beyond it are returned flagged outside_radius. Data: KPDN/DOSM PriceCatcher (data.gov.my), CC BY 4.0. Geocoding: © OpenStreetMap contributors (ODbL).`;

const PRICE_HISTORY_DESCRIPTION = `Show how one item's recorded price moved over recent days: per collection date, the number of premises reporting plus the minimum, maximum and average price, optionally scoped to one district or one premise. Note: only the ingested window of history is available (the last 45 days). Item is a PriceCatcher item_code or free text (Bahasa Malaysia; common English terms auto-translated; translate other languages to BM/English before calling); ambiguous text returns needs_clarification. Data: KPDN/DOSM PriceCatcher (data.gov.my), CC BY 4.0.`;

const LOCAL_DEALS_DESCRIPTION = `Return the cheapest recorded prices per item across multiple products within a radius — a per-item deals list (each item's best prices and where), unlike cheapest_basket which ranks premises by basket total. Give a list of items (PriceCatcher item_codes or free text) and a location; each item comes back with its cheapest premises nearby, price, collection date, distance and Google Maps links. Items not stocked within the radius show their single nearest stocking premise flagged outside_radius. Data: KPDN/DOSM PriceCatcher (data.gov.my), CC BY 4.0. Geocoding: © OpenStreetMap contributors (ODbL).`;

const PRICE_DROPS_DESCRIPTION = `Compare current and previous price periods: the average recorded price of items over the last N days versus the N days before that, reporting drops (and rises when specific items are given). With no items, returns the biggest national price drops across all tracked items — a deals radar. Optionally scoped to one district. Requires data in both windows; the ingested window is 45 days, so keep N small (default 7, max 20). Data: KPDN/DOSM PriceCatcher (data.gov.my), CC BY 4.0.`;

const LOCAL_SUMMARY_DESCRIPTION = `Summarize local grocery prices and store coverage: for a location and radius, how many premises of each type are nearby, plus a per-item price summary (local min/avg/max, how many nearby premises stock it, staleness) compared against the national average over the same window. Items are optional — without them a default essentials basket (rice, eggs, cooking oil, chicken, sugar, salt) is summarized. Use this for "how expensive is my area?" questions. Data: KPDN/DOSM PriceCatcher (data.gov.my), CC BY 4.0. Geocoding: © OpenStreetMap contributors (ODbL).`;

export function createServer(db: Db): McpServer {
	const server = new McpServer({ name: "jimo", version: "0.1.0" });

	server.registerTool(
		"search_items",
		{
			description: SEARCH_ITEMS_DESCRIPTION,
			inputSchema: z.object({
				query: z.coerce.string().min(1).describe("Item name in Bahasa Malaysia or English (translate other languages before calling)"),
				limit: z.coerce.number().int().min(1).max(50).optional().describe("Max results (default 10, max 50)"),
			}),
			outputSchema: searchItemsOutput,
		},
		async ({ query, limit }) => {
			const results = await searchItems(db, query, limit ?? 10);
			const text =
				results.length === 0
					? `No items match "${query}". Try the Bahasa Malaysia name (e.g. "beras" for rice).`
					: `Found ${results.length} item(s) matching "${translateQuery(query)}":\n` +
						results
							.map(
								(r, i) =>
									`${i + 1}. ${r.item} (${r.unit}) [item_code ${r.item_code}] — ${r.item_group}/${r.item_category}`,
							)
							.join("\n");
			return {
				content: [{ type: "text" as const, text }],
				structuredContent: { results, attribution: ATTRIBUTION },
			};
		},
	);

	server.registerTool(
		"find_cheapest",
		{
			description: FIND_CHEAPEST_DESCRIPTION,
			inputSchema: z.object({
				item: z.coerce.string().min(1).describe("PriceCatcher item_code (e.g. 00001) or item name"),
				location: locationSchema.describe('Location: {lat, lng} or place/district name, e.g. "Bangsar"'),
				radius_km: z.coerce.number().min(0.1).max(10).default(10).describe("Search radius in km (max 10)"),
				window_days: z
					.coerce.number()
					.int()
					.min(1)
					.max(30)
					.default(7)
					.describe("Freshness window in days (max 30); older prices are flagged stale"),
				sort: z
					.enum(["price", "distance"])
					.default("price")
					.describe("Rank by lowest price (default) or by closest distance"),
			}),
			outputSchema: findCheapestOutput,
		},
		async ({ item, location, radius_km, window_days, sort }) => {
			const itemResolution = await resolveItem(db, item);
			if (itemResolution.kind === "not_found") {
				return {
					isError: true,
					content: [
						{
							type: "text" as const,
							text: `No PriceCatcher item matches "${item}". ${
								itemResolution.suggestions.length > 0
									? `Did you mean: ${itemResolution.suggestions.map((s) => s.label).join("; ")}?`
									: 'Try the Bahasa Malaysia name (e.g. "beras" for rice), or call search_items.'
							}`,
						},
					],
				};
			}
			if (itemResolution.kind === "clarification") {
				return clarificationResponse("item", item, itemResolution.candidates);
			}
			const locationResolution = await resolveLocation(db, location);
			if (locationResolution.kind === "error") {
				return { isError: true, content: [{ type: "text" as const, text: locationResolution.message }] };
			}
			if (locationResolution.kind === "clarification") {
				return clarificationResponse("location", String(location), locationResolution.candidates);
			}
			const { results, outliers_excluded } = await findCheapest(
				db,
				itemResolution.item.item_code,
				{ lat: locationResolution.lat, lng: locationResolution.lng },
				radius_km,
				window_days,
				sort,
			);
			return cheapestResponse(itemResolution.item, locationResolution, results, outliers_excluded);
		},
	);

	server.registerTool(
		"cheapest_basket",
		{
			description: CHEAPEST_BASKET_DESCRIPTION,
			inputSchema: z.object({
				items: z
					.array(z.coerce.string().min(1))
					.min(1)
					.max(20)
					.describe("PriceCatcher item_codes or item names (Bahasa Malaysia; English essentials auto-translated; translate other languages first)"),
				location: locationSchema.describe('Location: {lat, lng} or place/district name, e.g. "Bangsar"'),
				radius_km: z.coerce.number().min(0.1).max(10).default(10).describe("Search radius in km (max 10)"),
				window_days: z
					.coerce.number()
					.int()
					.min(1)
					.max(30)
					.default(7)
					.describe("Freshness window in days (max 30); older prices are flagged stale"),
				strict: z.boolean().default(false).describe("Only rank premises stocking every item in the basket"),
			}),
			outputSchema: basketOutput,
		},
		async ({ items, location, radius_km, window_days, strict }) => {
			const resolved: ItemRow[] = [];
			for (const input of items) {
				const resolution = await resolveItem(db, input);
				if (resolution.kind === "not_found") {
					return {
						isError: true,
						content: [
							{
								type: "text" as const,
								text: `No PriceCatcher item matches "${input}" in the basket. ${
									resolution.suggestions.length > 0
										? `Did you mean: ${resolution.suggestions.map((s) => s.label).join("; ")}?`
										: "Try the Bahasa Malaysia name, or call search_items."
								}`,
							},
						],
					};
				}
				if (resolution.kind === "clarification") {
					return clarificationResponse("item", input, resolution.candidates);
				}
				if (!resolved.some((r) => r.item_code === resolution.item.item_code)) {
					resolved.push(resolution.item);
				}
			}
			const locationResolution = await resolveLocation(db, location);
			if (locationResolution.kind === "error") {
				return { isError: true, content: [{ type: "text" as const, text: locationResolution.message }] };
			}
			if (locationResolution.kind === "clarification") {
				return clarificationResponse("location", String(location), locationResolution.candidates);
			}
			const results = await cheapestBasket(
				db,
				resolved,
				{ lat: locationResolution.lat, lng: locationResolution.lng },
				radius_km,
				window_days,
				strict,
			);
			return basketResponse(resolved, locationResolution, results);
		},
	);

	server.registerTool(
		"find_nearby_stores",
		{
			description: FIND_NEARBY_STORES_DESCRIPTION,
			inputSchema: z.object({
				location: locationSchema.describe('Location: {lat, lng} or place/district name, e.g. "Bangsar"'),
				radius_km: z.coerce.number().min(0.1).max(10).default(10).describe("Search radius in km (max 10)"),
				limit: z.coerce
					.number()
					.int()
					.min(1)
					.max(50)
					.optional()
					.describe("Max stores to return (default 15, max 50)"),
			}),
			outputSchema: z
				.object({
					results: z
						.array(
							z.object({
								premise_code: z.string(),
								premise: z.string(),
								premise_note: z.string().nullable().optional(),
								premise_type: z.string().nullable(),
								address: z.string().nullable(),
								district: z.string().nullable(),
								state: z.string().nullable(),
								distance_km: z.number(),
								location_precision: z.string().nullable(),
								google_maps_url: z.string().nullable(),
								outside_radius: z.boolean(),
							}),
						)
						.optional(),
					attribution: z.array(z.string()).optional(),
				})
				.merge(clarificationSchema),
		},
		async ({ location, radius_km, limit }) => {
			const locationResolution = await resolveLocation(db, location);
			if (locationResolution.kind === "error") {
				return { isError: true, content: [{ type: "text" as const, text: locationResolution.message }] };
			}
			if (locationResolution.kind === "clarification") {
				return clarificationResponse("location", String(location), locationResolution.candidates);
			}
			const results = await findNearbyStores(
				db,
				{ lat: locationResolution.lat, lng: locationResolution.lng },
				radius_km,
				limit ?? 15,
			);
			const formatRow = (r: NearbyStoreResult) => {
				const link = r.google_maps_url ?? "approximate location — no directions link";
				return (
					`${r.premise}${r.premise_note ? ` (${r.premise_note})` : ""} — ${r.premise_type ?? "unknown type"}, ` +
					`${r.distance_km} km, ${r.district ?? "?"}, ${r.state ?? "?"}${r.location_precision ? ` [location: ${r.location_precision}]` : ""} — ${link}`
				);
			};
			const outside = results.some((r) => r.outside_radius);
			const text =
				results.length === 0
					? `No geocoded premises found.`
					: outside
						? `No premises within the radius; the ${results.length} nearest are:\n` +
							results.map(formatRow).join("\n")
						: `Premises near ${locationResolution.label} (closest first):\n` + results.map(formatRow).join("\n");
			return {
				content: [{ type: "text" as const, text }],
				structuredContent: { results, attribution: ATTRIBUTION },
			};
		},
	);

	server.registerTool(
		"get_price_history",
		{
			description: PRICE_HISTORY_DESCRIPTION,
			inputSchema: z.object({
				item: z.coerce.string().min(1).describe("PriceCatcher item_code or item name"),
				days: z.coerce
					.number()
					.int()
					.min(1)
					.max(90)
					.default(30)
					.describe("Days of history to show (max 90; only the ingested window is available)"),
				district: z.string().optional().describe("Restrict to one district name, e.g. 'Petaling'"),
				premise_code: z.coerce.string().optional().describe("Restrict to one premise_code"),
			}),
			outputSchema: z
				.object({
					item: z
						.object({
							item_code: z.string(),
							item: z.string(),
							unit: z.string().nullable().optional(),
						})
						.optional(),
					history: z
						.array(
							z.object({
								date: z.string(),
								premises: z.number(),
								min_price: z.number(),
								max_price: z.number(),
								avg_price: z.number(),
							}),
						)
						.optional(),
					attribution: z.array(z.string()).optional(),
				})
				.merge(clarificationSchema),
		},
		async ({ item, days, district, premise_code }) => {
			const itemResolution = await resolveItem(db, item);
			if (itemResolution.kind === "not_found") {
				return {
					isError: true,
					content: [
						{
							type: "text" as const,
							text: `No PriceCatcher item matches "${item}". ${
								itemResolution.suggestions.length > 0
									? `Did you mean: ${itemResolution.suggestions.map((s) => s.label).join("; ")}?`
									: 'Try the Bahasa Malaysia name (e.g. "beras" for rice), or call search_items.'
							}`,
						},
					],
				};
			}
			if (itemResolution.kind === "clarification") {
				return clarificationResponse("item", item, itemResolution.candidates);
			}
			const resolvedItem = itemResolution.item;
			const history = await getPriceHistory(
				db,
				resolvedItem.item_code,
				days,
				district,
				premise_code,
			);
			const scope = district ? ` in ${district}` : premise_code ? ` at premise ${premise_code}` : "";
			const text =
				history.length === 0
					? `No recorded prices for ${resolvedItem.item}${scope} in the last ${days} days.`
					: `Recorded prices for ${resolvedItem.item} (${resolvedItem.unit})${scope}, last ${history.length} collection days:\n` +
						history
							.map(
								(h) =>
									`${h.date}: RM${h.min_price.toFixed(2)}–${h.max_price.toFixed(2)} (avg RM${h.avg_price.toFixed(2)}, ${h.premises} premises)`,
							)
							.join("\n");
			return {
				content: [{ type: "text" as const, text }],
				structuredContent: {
					item: {
						item_code: resolvedItem.item_code,
						item: resolvedItem.item,
						unit: resolvedItem.unit,
					},
					history,
					attribution: ATTRIBUTION,
				},
			};
		},
	);

	server.registerTool(
		"get_local_deals",
		{
			description: LOCAL_DEALS_DESCRIPTION,
			inputSchema: z.object({
				items: z
					.array(z.coerce.string().min(1))
					.min(1)
					.max(20)
					.describe("PriceCatcher item_codes or item names (Bahasa Malaysia; English essentials auto-translated; translate other languages first)"),
				location: locationSchema.describe('Location: {lat, lng} or place/district name, e.g. "Bangsar"'),
				radius_km: z.coerce.number().min(0.1).max(10).default(10).describe("Search radius in km (max 10)"),
				window_days: z
					.coerce.number()
					.int()
					.min(1)
					.max(30)
					.default(7)
					.describe("Freshness window in days (max 30); older prices are flagged stale"),
				per_item: z
					.coerce.number()
					.int()
					.min(1)
					.max(5)
					.default(3)
					.describe("Cheapest premises to return per item (default 3, max 5)"),
			}),
			outputSchema: dealOutput,
		},
		async ({ items, location, radius_km, window_days, per_item }) => {
			const itemResolution = await resolveItemInputs(db, items);
			if (itemResolution.kind !== "items") {
				return itemResolution.response;
			}
			const locationResolution = await resolveLocation(db, location);
			if (locationResolution.kind === "error") {
				return { isError: true, content: [{ type: "text" as const, text: locationResolution.message }] };
			}
			if (locationResolution.kind === "clarification") {
				return clarificationResponse("location", String(location), locationResolution.candidates);
			}
			const results = await getLocalDeals(
				db,
				itemResolution.items,
				{ lat: locationResolution.lat, lng: locationResolution.lng },
				radius_km,
				window_days,
				per_item,
			);
			return dealsResponse(itemResolution.items, locationResolution, results);
		},
	);

	server.registerTool(
		"get_price_drops",
		{
			description: PRICE_DROPS_DESCRIPTION,
			inputSchema: z.object({
				items: z
					.array(z.coerce.string().min(1))
					.max(20)
					.optional()
					.describe("PriceCatcher item_codes or item names; omit for the biggest national drops"),
				days: z.coerce
					.number()
					.int()
					.min(1)
					.max(20)
					.default(7)
					.describe("Window length in days: last N days vs the N days before (max 20)"),
				district: z.string().optional().describe("Restrict to one district name, e.g. 'Petaling'"),
				limit: z.coerce.number().int().min(1).max(25).default(10).describe("Max items to return (default 10)"),
			}),
			outputSchema: dropsOutput,
		},
		async ({ items, days, district, limit }) => {
			let itemCodes: string[] | null = null;
			if (items && items.length > 0) {
				const itemResolution = await resolveItemInputs(db, items);
				if (itemResolution.kind !== "items") {
					return itemResolution.response;
				}
				itemCodes = itemResolution.items.map((i) => i.item_code);
			}
			const results = await getPriceDrops(db, itemCodes, days, district, limit);
			return dropsResponse(results, days, district, Boolean(items && items.length > 0));
		},
	);

	server.registerTool(
		"get_local_price_summary",
		{
			description: LOCAL_SUMMARY_DESCRIPTION,
			inputSchema: z.object({
				location: locationSchema.describe('Location: {lat, lng} or place/district name, e.g. "Bangsar"'),
				radius_km: z.coerce.number().min(0.1).max(10).default(10).describe("Search radius in km (max 10)"),
				items: z
					.array(z.coerce.string().min(1))
					.min(1)
					.max(10)
					.optional()
					.describe("Item codes/names to summarize; omit for the default essentials basket"),
				window_days: z
					.coerce.number()
					.int()
					.min(1)
					.max(30)
					.default(7)
					.describe("Freshness window in days for staleness and the national average (max 30)"),
			}),
			outputSchema: summaryOutput,
		},
		async ({ location, radius_km, items, window_days }) => {
			const locationResolution = await resolveLocation(db, location);
			if (locationResolution.kind === "error") {
				return { isError: true, content: [{ type: "text" as const, text: locationResolution.message }] };
			}
			if (locationResolution.kind === "clarification") {
				return clarificationResponse("location", String(location), locationResolution.candidates);
			}
			let resolved: ItemRow[];
			if (items && items.length > 0) {
				const itemResolution = await resolveItemInputs(db, items);
				if (itemResolution.kind !== "items") {
					return itemResolution.response;
				}
				resolved = itemResolution.items;
			} else {
				resolved = [];
				for (const term of DEFAULT_ESSENTIALS) {
					// deterministic pick: first match by shortest name
					const matches = await searchItems(db, term, 1);
					if (matches.length > 0) resolved.push(matches[0]);
				}
				if (resolved.length === 0) {
					return { isError: true, content: [{ type: "text" as const, text: "No default essentials matched — pass explicit items." }] };
				}
			}
			const summary = await getLocalPriceSummary(
				db,
				resolved,
				{ lat: locationResolution.lat, lng: locationResolution.lng },
				radius_km,
				window_days,
			);
			return summaryResponse(locationResolution, summary);
		},
	);

	return server;
}

type ToolResponse = {
	isError?: boolean;
	content: { type: "text"; text: string }[];
	structuredContent?: Record<string, unknown>;
};

type ItemListResolution =
	| { kind: "items"; items: ItemRow[] }
	| { kind: "response"; response: ToolResponse };

async function resolveItemInputs(db: Db, inputs: string[]): Promise<ItemListResolution> {
	const resolved: ItemRow[] = [];
	for (const input of inputs) {
		const resolution = await resolveItem(db, input);
		if (resolution.kind === "not_found") {
			return {
				kind: "response",
				response: {
					isError: true,
					content: [
						{
							type: "text" as const,
							text: `No PriceCatcher item matches "${input}". ${
								resolution.suggestions.length > 0
									? `Did you mean: ${resolution.suggestions.map((s) => s.label).join("; ")}?`
									: "Try the Bahasa Malaysia name, or call search_items."
							}`,
						},
					],
				},
			};
		}
		if (resolution.kind === "clarification") {
			return {
				kind: "response",
				response: clarificationResponse("item", input, resolution.candidates),
			};
		}
		if (!resolved.some((r) => r.item_code === resolution.item.item_code)) {
			resolved.push(resolution.item);
		}
	}
	return { kind: "items", items: resolved };
}

function clarificationResponse(
	kind: "location" | "item",
	query: string,
	candidates: { label: string; lat?: number; lng?: number; item_code?: string; unit?: string }[],
) {
	const lines = candidates
		.slice(0, 4)
		.map((c, i) => {
			const detail =
				kind === "location"
					? `lat ${c.lat}, lng ${c.lng}`
					: `item_code ${c.item_code}${c.unit ? `, ${c.unit}` : ""}`;
			return `${i + 1}. ${c.label} — ${detail}`;
		})
		.join("\n");
	return {
		content: [
			{
				type: "text" as const,
				text: `Multiple matches for "${query}". Ask the user which one they mean, then re-call the tool with the chosen candidate's ${
					kind === "location" ? "lat/lng" : "item_code"
				}:\n${lines}`,
			},
		],
		structuredContent: {
			needs_clarification: true as const,
			query,
			kind,
			candidates: candidates.slice(0, 4),
		},
	};
}

function cheapestResponse(
	item: ItemRow,
	location: { lat: number; lng: number; label: string },
	results: CheapestResult[],
	outliersExcluded = 0,
) {
	const formatRow = (r: CheapestResult) => {
		const tags = [
			r.stale ? "stale" : null,
			r.outside_radius ? "outside radius" : null,
			r.location_precision ? `location: ${r.location_precision}` : null,
		]
			.filter(Boolean)
			.join(", ");
		const link = r.google_maps_url ?? "approximate location — no directions link";
		return (
			`${r.premise}${r.premise_note ? ` (${r.premise_note})` : ""} — RM${r.price.toFixed(2)}, ` +
			`${r.distance_km} km, ${r.price_collection_date}${tags ? ` [${tags}]` : ""} — ${link}`
		);
	};
	const shown = results.slice(0, 15);
	const text =
		results.length === 0
			? `No premises with ${item.item} were found in the data.`
			: results.some((r) => r.outside_radius)
				? `No premises within the radius stock ${item.item} (${item.unit}); the ${results.length} nearest beyond it are:\n` +
					shown.map(formatRow).join("\n")
				: `Cheapest ${item.item} (${item.unit}) near ${location.label} — ${results.length} premises, ranked by price then distance:\n` +
					shown.map(formatRow).join("\n") +
					(results.length > shown.length ? `\n…and ${results.length - shown.length} more premises.` : "") +
					(outliersExcluded > 0 ? `\n(${outliersExcluded} implausible price entries excluded as data errors.)` : "");
	return {
		content: [{ type: "text" as const, text }],
		structuredContent: { results, outliers_excluded: outliersExcluded, attribution: ATTRIBUTION },
	};
}

function basketResponse(
	items: ItemRow[],
	location: { lat: number; lng: number; label: string },
	results: BasketResult[],
) {
	const formatRow = (r: BasketResult) => {
		const missing = r.missing_items.length > 0 ? `, missing: ${r.missing_items.map((m) => m.item).join("; ")}` : "";
		const stale = r.stale_items.length > 0 ? `, stale prices: ${r.stale_items.map((s) => s.item).join("; ")}` : "";
		const link = r.google_maps_url ?? "approximate location — no directions link";
		return (
			`${r.premise}${r.premise_note ? ` (${r.premise_note})` : ""} — total RM${r.total.toFixed(2)} for ` +
			`${r.coverage.found}/${r.coverage.requested} items, ${r.distance_km} km${missing}${stale} — ${link}`
		);
	};
	const shown = results.slice(0, 10);
	const text =
		results.length === 0
			? `No premises stock any of the ${items.length} basket items.`
			: results.some((r) => r.outside_radius)
				? `No premises within the radius stock the basket; the ${results.length} nearest with partial coverage are:\n` +
					shown.map(formatRow).join("\n")
				: `Cheapest baskets for ${items.length} items near ${location.label} — ${results.length} premises, ranked by total then coverage:\n` +
					shown.map(formatRow).join("\n") +
					(results.length > shown.length ? `\n…and ${results.length - shown.length} more premises.` : "");
	return {
		content: [{ type: "text" as const, text }],
		structuredContent: { results, attribution: ATTRIBUTION },
	};
}

function dealsResponse(
	items: ItemRow[],
	location: { lat: number; lng: number; label: string },
	results: DealResult[],
) {
	const formatRow = (r: DealResult, rank: number) => {
		const tags = [
			r.stale ? "stale" : null,
			r.outside_radius ? "outside radius" : null,
			r.location_precision ? `location: ${r.location_precision}` : null,
		]
			.filter(Boolean)
			.join(", ");
		const link = r.google_maps_url ?? "approximate location — no directions link";
		return (
			`  ${rank}. ${r.premise}${r.premise_note ? ` (${r.premise_note})` : ""} — RM${r.price.toFixed(2)}, ` +
			`${r.distance_km} km, ${r.price_collection_date}${tags ? ` [${tags}]` : ""} — ${link}`
		);
	};
	const lines: string[] = [];
	for (const item of items) {
		const itemDeals = results.filter((r) => r.item_code === item.item_code);
		if (itemDeals.length === 0) {
			lines.push(`${item.item} (${item.unit}): not stocked in the data`);
			continue;
		}
		lines.push(`${item.item} (${item.unit}):`);
		for (const [i, r] of itemDeals.entries()) {
			lines.push(formatRow(r, i + 1));
		}
	}
	const text =
		results.length === 0
			? `No recorded prices for any of the ${items.length} items.`
			: `Best deals near ${location.label} — cheapest recorded prices per item:\n` + lines.join("\n");
	return {
		content: [{ type: "text" as const, text }],
		structuredContent: { results, attribution: ATTRIBUTION },
	};
}

function dropsResponse(
	results: PriceDropResult[],
	days: number,
	district: string | undefined,
	specificItems: boolean,
) {
	const scope = district ? ` in ${district}` : " (national)";
	const formatRow = (r: PriceDropResult) =>
		`${r.item} (${r.unit}) — RM${r.recent_avg.toFixed(2)} avg now vs RM${r.prior_avg.toFixed(2)} the ` +
		`${days} days before (${r.change_pct > 0 ? "+" : ""}${r.change_pct}%, ${r.recent_premises} premises now)`;
	const text =
		results.length === 0
			? `No items with prices in both the last ${days} days and the ${days} days before${scope}.`
			: specificItems
				? `Price changes${scope}, last ${days} days vs the ${days} days before (biggest drops first):\n` +
					results.map(formatRow).join("\n")
				: `Biggest price drops${scope}, last ${days} days vs the ${days} days before:\n` +
					results.map(formatRow).join("\n");
	return {
		content: [{ type: "text" as const, text }],
		structuredContent: { results, attribution: ATTRIBUTION },
	};
}

function summaryResponse(
	location: { lat: number; lng: number; label: string },
	summary: {
		total_stores: number;
		stores_by_type: StoreTypeCount[];
		items: LocalItemSummary[];
		window_days: number;
	},
) {
	const typeLine = summary.stores_by_type
		.map((t) => `${t.premise_type ?? "unknown type"}: ${t.count}`)
		.join(", ");
	const formatItem = (i: LocalItemSummary) => {
		if (i.premises_stocking === 0) {
			return `${i.item} (${i.unit}): not stocked nearby in the data`;
		}
		const national =
			i.national_avg === null ? "" : ` vs national avg RM${i.national_avg.toFixed(2)}`;
		const stale = i.stale_prices > 0 ? `, ${i.stale_prices} stale` : "";
		return (
			`${i.item} (${i.unit}): RM${i.local_min.toFixed(2)}–${i.local_max.toFixed(2)} ` +
			`(avg RM${i.local_avg.toFixed(2)}) at ${i.premises_stocking} nearby premises${national}${stale}`
		);
	};
	const text =
		`Local price summary near ${location.label}: ${summary.total_stores} premises — ${typeLine}\n` +
		`Prices over the last ${summary.window_days} days (older flagged stale):\n` +
		summary.items.map(formatItem).join("\n");
	return {
		content: [{ type: "text" as const, text }],
		structuredContent: { ...summary, attribution: ATTRIBUTION },
	};
}
