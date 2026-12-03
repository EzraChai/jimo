import { translateQuery } from "./alias";
import type { Db } from "./db";
import { haversineKm, googleMapsUrl } from "./geo";
import { rebrandNote } from "./rebrand";

export interface ItemRow {
	item_code: string;
	item: string;
	unit: string;
	item_group: string;
	item_category: string;
}

export interface PremiseRow {
	premise_code: string;
	premise: string;
	address: string;
	premise_type: string;
	state: string;
	district: string;
	lat: number;
	lng: number;
	location_precision: string | null;
}

export interface PricedPremise {
	premise: PremiseRow;
	price: number;
	date: string;
}

export interface ItemCandidate {
	label: string;
	item_code: string;
	item: string;
	unit: string;
}

export type ItemResolution =
	| { kind: "item"; item: ItemRow }
	| { kind: "clarification"; candidates: ItemCandidate[] }
	| { kind: "not_found"; suggestions: ItemCandidate[] };

export type LocationResolution =
	| { kind: "resolved"; lat: number; lng: number; label: string }
	| { kind: "clarification"; candidates: { label: string; lat: number; lng: number }[] }
	| { kind: "error"; message: string };

export const ATTRIBUTION = [
	"Price data: KPDN/DOSM PriceCatcher via data.gov.my, CC BY 4.0",
	"Geocoding: © OpenStreetMap contributors (ODbL), via Nominatim",
];

const NOMINATIM_SEARCH = "https://nominatim.openstreetmap.org/search";
const NOMINATIM_UA = "ManaMurah/0.1 (MCP price discovery server; results cached)";

export function tokenize(query: string): string[] {
	return translateQuery(query)
		.toLowerCase()
		.split(/[\s,()]+/)
		.map((t) => t.trim())
		.filter((t) => t.length > 0);
}

export async function searchItems(
	db: Db,
	query: string,
	limit: number,
): Promise<ItemRow[]> {
	const tokens = tokenize(query);
	if (tokens.length === 0) {
		return [];
	}
	const conditions = tokens
		.map((_, i) => `lower(item || ' ' || item_group || ' ' || item_category) LIKE $${i + 1}`)
		.join(" AND ");
	const params: (string | number)[] = tokens.map((t) => `%${t}%`);
	params.push(limit);
	return db.query<ItemRow>(
		`SELECT item_code, item, unit, item_group, item_category
		 FROM items
		 WHERE ${conditions}
		 ORDER BY length(item)
		 LIMIT $${params.length}`,
		params,
	);
}

export async function resolveItem(db: Db, input: string): Promise<ItemResolution> {
	const text = input.trim();
	if (/^\d{1,5}$/.test(text)) {
		const padded = text.padStart(5, "0");
		const candidates = text === padded ? [text] : [text, padded];
		for (const code of candidates) {
			const rows = await db.query<ItemRow>(
				"SELECT item_code, item, unit, item_group, item_category FROM items WHERE item_code = $1",
				[code],
			);
			if (rows.length > 0) {
				return { kind: "item", item: rows[0] };
			}
		}
	}
	const termTokens = tokenize(text);
	if (termTokens.length > 0) {
		const conditions = termTokens.map((_, i) => `lower(item) LIKE $${i + 1}`).join(" AND ");
		const matches = await db.query<ItemRow>(
			`SELECT item_code, item, unit, item_group, item_category
			 FROM items
			 WHERE ${conditions}
			 ORDER BY length(item)
			 LIMIT 4`,
			termTokens.map((t) => `%${t}%`),
		);
		if (matches.length === 1) {
			return { kind: "item", item: matches[0] };
		}
		if (matches.length > 1) {
			return {
				kind: "clarification",
				candidates: matches.map((m) => ({
					label: `${m.item} (${m.unit})`,
					item_code: m.item_code,
					item: m.item,
					unit: m.unit,
				})),
			};
		}
	}
	const suggestions = await searchItems(db, text, 4);
	return {
		kind: "not_found",
		suggestions: suggestions.map((m) => ({
			label: `${m.item} (${m.unit})`,
			item_code: m.item_code,
			item: m.item,
			unit: m.unit,
		})),
	};
}

const COORD_PAIR_RE = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/;

const GEOCODE_CACHE_UPSERT = `INSERT INTO geocode_cache (query, label, lat, lng)
	VALUES ($1, $2, $3, $4)
	ON CONFLICT (query) DO UPDATE SET label = excluded.label, lat = excluded.lat, lng = excluded.lng`;

export async function resolveLocation(
	db: Db,
	input: { lat: number; lng: number } | string,
): Promise<LocationResolution> {
	if (typeof input !== "string") {
		return { kind: "resolved", lat: input.lat, lng: input.lng, label: `${input.lat},${input.lng}` };
	}
	const query = input.trim();

	const coordMatch = query.match(COORD_PAIR_RE);
	if (coordMatch) {
		const lat = Number(coordMatch[1]);
		const lng = Number(coordMatch[2]);
		if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
			return { kind: "resolved", lat, lng, label: query };
		}
	}

	const districts = await db.query<{ district: string; state: string; lat: number; lng: number }>(
		`SELECT district, state, lat, lng FROM districts WHERE lower(district) = lower($1) LIMIT 5`,
		[query],
	);
	if (districts.length === 1) {
		const d = districts[0];
		return { kind: "resolved", lat: d.lat, lng: d.lng, label: `${d.district}, ${d.state}` };
	}
	if (districts.length > 1) {
		return {
			kind: "clarification",
			candidates: districts.map((d) => ({
				label: `${d.district}, ${d.state}`,
				lat: d.lat,
				lng: d.lng,
			})),
		};
	}

	const cached = await db.query<{ label: string; lat: number; lng: number }>(
		"SELECT label, lat, lng FROM geocode_cache WHERE query = $1",
		[query],
	);
	if (cached.length > 0) {
		return { kind: "resolved", lat: cached[0].lat, lng: cached[0].lng, label: cached[0].label };
	}

	let results: { lat: string; lon: string; display_name: string }[] = [];
	try {
		const params = new URLSearchParams({
			q: query,
			format: "jsonv2",
			limit: "4",
			countrycodes: "my",
		});
		const response = await fetch(`${NOMINATIM_SEARCH}?${params}`, {
			headers: { "User-Agent": NOMINATIM_UA, "Accept-Language": "en" },
		});
		if (response.ok) {
			results = (await response.json()) as typeof results;
		}
	} catch {
		results = [];
	}
	if (results.length === 1) {
		const top = results[0];
		const lat = Number(top.lat);
		const lng = Number(top.lon);
		try {
			await db.query(GEOCODE_CACHE_UPSERT, [query, top.display_name, lat, lng]);
		} catch {
			// geocode caching is best-effort; never fail a search on it
		}
		return { kind: "resolved", lat, lng, label: top.display_name };
	}
	if (results.length > 1) {
		const ranked = results
			.map((r) => ({
				lat: Number(r.lat),
				lng: Number(r.lon),
				label: r.display_name.split(",").slice(0, 3).join(",").trim(),
				importance: Number((r as { importance?: number }).importance ?? 0),
			}))
			.sort((a, b) => b.importance - a.importance);
		if (ranked[0].importance - ranked[1].importance >= 0.5) {
			const top = ranked[0];
			try {
				await db.query(GEOCODE_CACHE_UPSERT, [query, top.label, top.lat, top.lng]);
			} catch {
				// best-effort cache
			}
			return { kind: "resolved", lat: top.lat, lng: top.lng, label: top.label };
		}
		return {
			kind: "clarification",
			candidates: ranked.slice(0, 4).map((r) => ({ label: r.label, lat: r.lat, lng: r.lng })),
		};
	}
	return {
		kind: "error",
		message: `Could not resolve location "${query}". Try a district name (e.g. "Petaling", "Kinta"), a place name, or provide lat/lng coordinates.`,
	};
}

interface NewestPriceRow {
	item_code: string;
	premise_code: string;
	price: number;
	date: string;
	premise: string;
	address: string;
	premise_type: string;
	state: string;
	district: string;
	lat: number;
	lng: number;
	location_precision: string | null;
}

/**
 * Newest recorded price per (premise, item), joined with premise details.
 * Reads the latest_prices snapshot (rebuilt by the import pipeline) instead
 * of scanning the full price history: ranking never needs older rows, and a
 * fresh DISTINCT ON over millions of rows is too slow on small databases.
 */
async function newestPrices(
	db: Db,
	itemCodes: string[],
	origin: { lat: number; lng: number },
	radiusKm: number | null,
): Promise<NewestPriceRow[]> {
	const placeholders = itemCodes.map((_, i) => `$${i + 1}`).join(", ");
	const bboxClause =
		radiusKm === null
			? "AND p.lat IS NOT NULL"
			: `AND p.lat IS NOT NULL AND p.lat >= $${itemCodes.length + 1} AND p.lat <= $${itemCodes.length + 2} AND p.lng >= $${itemCodes.length + 3} AND p.lng <= $${itemCodes.length + 4}`;
	const params: (string | number)[] = [...itemCodes];
	if (radiusKm !== null) {
		const dLat = radiusKm / 111;
		const dLng = radiusKm / (111 * Math.cos((origin.lat * Math.PI) / 180));
		params.push(
			origin.lat - dLat,
			origin.lat + dLat,
			origin.lng - dLng,
			origin.lng + dLng,
		);
	}
	return db.query<NewestPriceRow>(
		`SELECT l.item_code, l.premise_code, l.price, l.date,
				p.premise, p.address, p.premise_type, p.state, p.district, p.lat, p.lng, p.location_precision
		 FROM latest_prices l
		 JOIN premises p ON p.premise_code = l.premise_code
		 WHERE l.item_code IN (${placeholders}) ${bboxClause}`,
		params,
	);
}

export interface CheapestResult {
	premise_code: string;
	premise: string;
	premise_note: string | null;
	premise_type: string;
	address: string;
	district: string;
	state: string;
	price: number;
	price_collection_date: string;
	stale: boolean;
	distance_km: number;
	location_precision: string | null;
	google_maps_url: string | null;
	outside_radius: boolean;
}

function median(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

export function filterPriceOutliers<T extends { item_code: string; price: number }>(
	rows: T[],
): { kept: T[]; excluded: number } {
	const byItem = new Map<string, number[]>();
	for (const r of rows) {
		const list = byItem.get(r.item_code) ?? [];
		list.push(r.price);
		byItem.set(r.item_code, list);
	}
	const medians = new Map([...byItem.entries()].map(([code, prices]) => [code, median(prices)]));
	const kept = rows.filter((r) => {
		const m = medians.get(r.item_code);
		return m === undefined || m === 0 || (r.price >= m / 20 && r.price <= m * 20);
	});
	return { kept, excluded: rows.length - kept.length };
}

export async function findCheapest(
	db: Db,
	itemCode: string,
	origin: { lat: number; lng: number },
	radiusKm: number,
	windowDays: number,
	sort: "price" | "distance" = "price",
): Promise<{ results: CheapestResult[]; outliers_excluded: number }> {
	const rows = await newestPrices(db, [itemCode], origin, radiusKm);
	const windowStart = new Date(Date.now() - windowDays * 86400000).toISOString().slice(0, 10);
	const { kept, excluded } = filterPriceOutliers(rows);
	const inRadius = kept
		.map((r) => toCheapestResult(r, origin, windowStart, false))
		.filter((r) => r.distance_km <= radiusKm + 0.05)
		.sort(sort === "distance" ? compareByDistance : compareCheapest);
	if (inRadius.length > 0) {
		return { results: inRadius, outliers_excluded: excluded };
	}
	const all = await newestPrices(db, [itemCode], origin, null);
	const allFiltered = filterPriceOutliers(all);
	return {
		results: allFiltered.kept
			.map((r) => toCheapestResult(r, origin, windowStart, true))
			.sort((a, b) => a.distance_km - b.distance_km)
			.slice(0, 5),
		outliers_excluded: allFiltered.excluded,
	};
}

function compareByDistance(a: CheapestResult, b: CheapestResult): number {
	if (a.distance_km !== b.distance_km) return a.distance_km - b.distance_km;
	return a.price - b.price;
}

function toCheapestResult(
	r: NewestPriceRow,
	origin: { lat: number; lng: number },
	windowStart: string,
	outsideRadius: boolean,
): CheapestResult {
	const distance = haversineKm(origin.lat, origin.lng, r.lat, r.lng);
	return {
		premise_code: r.premise_code,
		premise: r.premise,
		premise_note: rebrandNote(r.premise),
		premise_type: r.premise_type,
		address: r.address,
		district: r.district,
		state: r.state,
		price: r.price,
		price_collection_date: r.date,
		stale: r.date < windowStart,
		distance_km: Math.round(distance * 10) / 10,
		location_precision: r.location_precision,
		google_maps_url:
			r.location_precision === "district_approximate" ? null : googleMapsUrl(r.lat, r.lng),
		outside_radius: outsideRadius,
	};
}

function compareCheapest(a: CheapestResult, b: CheapestResult): number {
	if (a.price !== b.price) return a.price - b.price;
	if (a.distance_km !== b.distance_km) return a.distance_km - b.distance_km;
	return b.price_collection_date.localeCompare(a.price_collection_date);
}

export interface BasketResult {
	premise_code: string;
	premise: string;
	premise_note: string | null;
	premise_type: string;
	address: string;
	district: string;
	state: string;
	total: number;
	coverage: { found: number; requested: number };
	missing_items: { item_code: string; item: string }[];
	stale_items: { item_code: string; item: string; price_collection_date: string }[];
	distance_km: number;
	location_precision: string | null;
	google_maps_url: string | null;
	outside_radius: boolean;
}

export async function cheapestBasket(
	db: Db,
	items: ItemRow[],
	origin: { lat: number; lng: number },
	radiusKm: number,
	windowDays: number,
	strict: boolean,
): Promise<BasketResult[]> {
	const itemCodes = items.map((i) => i.item_code);
	const windowStart = new Date(Date.now() - windowDays * 86400000).toISOString().slice(0, 10);

	const rows = filterPriceOutliers(await newestPrices(db, itemCodes, origin, radiusKm)).kept;
	let byPremise = groupBasket(rows, items, origin, windowStart, false).filter(
		(r) => r.distance_km <= radiusKm + 0.05,
	);
	if (byPremise.length === 0) {
		const all = filterPriceOutliers(await newestPrices(db, itemCodes, origin, null)).kept;
		byPremise = groupBasket(all, items, origin, windowStart, true)
			.sort((a, b) => b.coverage.found - a.coverage.found || a.distance_km - b.distance_km)
			.slice(0, 5);
		return byPremise;
	}
	if (strict) {
		const strictRows = byPremise.filter((r) => r.coverage.found === r.coverage.requested);
		if (strictRows.length > 0) {
			byPremise = strictRows;
		}
	}
	return byPremise.sort(compareBasket);
}

interface BasketGroup {
	premise: NewestPriceRow & { item: string };
	prices: { item_code: string; item: string; price: number; date: string }[];
}

function groupBasket(
	rows: NewestPriceRow[],
	items: ItemRow[],
	origin: { lat: number; lng: number },
	windowStart: string,
	outsideRadius: boolean,
): BasketResult[] {
	const itemByCode = new Map(items.map((i) => [i.item_code, i]));
	const groups = new Map<string, BasketGroup>();
	for (const r of rows) {
		const item = itemByCode.get(r.item_code);
		if (!item) continue;
		let group = groups.get(r.premise_code);
		if (!group) {
			group = { premise: { ...r, item: item.item }, prices: [] };
			groups.set(r.premise_code, group);
		}
		group.prices.push({
			item_code: r.item_code,
			item: item.item,
			price: r.price,
			date: r.date,
		});
	}
	const results: BasketResult[] = [];
	for (const group of groups.values()) {
		const found = group.prices.map((p) => p.item_code);
		const missing = items.filter((i) => !found.includes(i.item_code));
		const stale = group.prices.filter((p) => p.date < windowStart);
		const distance = haversineKm(origin.lat, origin.lng, group.premise.lat, group.premise.lng);
		results.push({
			premise_code: group.premise.premise_code,
			premise: group.premise.premise,
			premise_note: rebrandNote(group.premise.premise),
			premise_type: group.premise.premise_type,
			address: group.premise.address,
			district: group.premise.district,
			state: group.premise.state,
			total: Math.round(group.prices.reduce((sum, p) => sum + p.price, 0) * 100) / 100,
			coverage: { found: group.prices.length, requested: items.length },
			missing_items: missing.map((m) => ({ item_code: m.item_code, item: m.item })),
			stale_items: stale.map((s) => ({
				item_code: s.item_code,
				item: s.item,
				price_collection_date: s.date,
			})),
			distance_km: Math.round(distance * 10) / 10,
			location_precision: group.premise.location_precision,
			google_maps_url:
				group.premise.location_precision === "district_approximate"
					? null
					: googleMapsUrl(group.premise.lat, group.premise.lng),
			outside_radius: outsideRadius,
		});
	}
	return results;
}

function compareBasket(a: BasketResult, b: BasketResult): number {
	if (a.total !== b.total) return a.total - b.total;
	if (a.coverage.found !== b.coverage.found) return b.coverage.found - a.coverage.found;
	return a.distance_km - b.distance_km;
}

export interface NearbyStoreResult {
	premise_code: string;
	premise: string;
	premise_note: string | null;
	premise_type: string | null;
	address: string | null;
	district: string | null;
	state: string | null;
	distance_km: number;
	location_precision: string | null;
	google_maps_url: string | null;
	outside_radius: boolean;
}

interface PremiseCoordRow {
	premise_code: string;
	premise: string;
	address: string | null;
	premise_type: string | null;
	state: string | null;
	district: string | null;
	lat: number;
	lng: number;
	location_precision: string | null;
}

export async function findNearbyStores(
	db: Db,
	origin: { lat: number; lng: number },
	radiusKm: number,
	limit: number,
): Promise<NearbyStoreResult[]> {
	const dLat = radiusKm / 111;
	const dLng = radiusKm / (111 * Math.cos((origin.lat * Math.PI) / 180));
	const rows = await db.query<PremiseCoordRow>(
		`SELECT premise_code, premise, address, premise_type, state, district, lat, lng, location_precision
		 FROM premises
		 WHERE lat IS NOT NULL AND lat >= $1 AND lat <= $2 AND lng >= $3 AND lng <= $4`,
		[origin.lat - dLat, origin.lat + dLat, origin.lng - dLng, origin.lng + dLng],
	);
	const mapped = rows
		.map((r) => toNearbyStore(r, origin, false))
		.filter((r) => r.distance_km <= radiusKm + 0.05)
		.sort((a, b) => a.distance_km - b.distance_km)
		.slice(0, limit);
	if (mapped.length > 0) {
		return mapped;
	}
	const all = await db.query<PremiseCoordRow>(
		`SELECT premise_code, premise, address, premise_type, state, district, lat, lng, location_precision
		 FROM premises WHERE lat IS NOT NULL`,
	);
	return all
		.map((r) => toNearbyStore(r, origin, true))
		.sort((a, b) => a.distance_km - b.distance_km)
		.slice(0, 5);
}

function toNearbyStore(
	r: PremiseCoordRow,
	origin: { lat: number; lng: number },
	outsideRadius: boolean,
): NearbyStoreResult {
	const distance = haversineKm(origin.lat, origin.lng, r.lat, r.lng);
	return {
		premise_code: r.premise_code,
		premise: r.premise,
		premise_note: rebrandNote(r.premise),
		premise_type: r.premise_type,
		address: r.address,
		district: r.district,
		state: r.state,
		distance_km: Math.round(distance * 10) / 10,
		location_precision: r.location_precision,
		google_maps_url:
			r.location_precision === "district_approximate" ? null : googleMapsUrl(r.lat, r.lng),
		outside_radius: outsideRadius,
	};
}

export interface PriceHistoryPoint {
	date: string;
	premises: number;
	min_price: number;
	max_price: number;
	avg_price: number;
}

export async function getPriceHistory(
	db: Db,
	itemCode: string,
	days: number,
	district?: string,
	premiseCode?: string,
): Promise<PriceHistoryPoint[]> {
	const start = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
	// Default (unscoped) path reads the precomputed daily aggregates: a fresh
	// aggregation over one item's raw rows is too slow on small instances.
	if (!district && !premiseCode) {
		return db.query<PriceHistoryPoint>(
			`SELECT date, premises, min_price, max_price, avg_price
			 FROM price_history_daily
			 WHERE item_code = $1 AND date >= $2
			 ORDER BY date`,
			[itemCode, start],
		);
	}
	let sql = `SELECT date, COUNT(DISTINCT premise_code)::int AS premises, MIN(price) AS min_price, MAX(price) AS max_price, AVG(price) AS avg_price
		FROM prices WHERE item_code = $1 AND date >= $2`;
	const params: (string | number)[] = [itemCode, start];
	if (premiseCode) {
		params.push(premiseCode);
		sql += ` AND premise_code = $${params.length}`;
	}
	if (district) {
		params.push(district);
		sql += ` AND premise_code IN (SELECT premise_code FROM premises WHERE lower(district) = lower($${params.length}))`;
	}
	sql += " GROUP BY date ORDER BY date";
	return db.query<PriceHistoryPoint>(sql, params);
}
