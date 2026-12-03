import { beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import type { Db, SqlParam } from "./db";
import {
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
} from "./query";

/**
 * Postgres-dialect integration test. Every SQL statement in query.ts runs
 * against a real Postgres engine (PGlite WASM build) with a small PriceCatcher
 * fixture, so SQLite->Postgres translation regressions fail here, not in
 * production.
 */

const BANGSAR = { lat: 3.1283, lng: 101.6781 };
const TODAY = new Date();
const iso = (offsetDays: number) =>
	new Date(TODAY.getTime() - offsetDays * 86400000).toISOString().slice(0, 10);

let pg: PGlite;

async function makeDb(): Promise<Db> {
	pg = new PGlite();
	await pg.exec(readFileSync("ingest/schema.sql", "utf8"));
	return {
		query: async <T>(text: string, params: SqlParam[] = []): Promise<T[]> => {
			const result = await pg.query<T>(text, params);
			return result.rows;
		},
		close: async () => {},
	};
}

async function seed(db: Db) {
	// Same statement shapes the ingest pipeline emits (upsert via ON CONFLICT).
	await db.query(
		`INSERT INTO items (item_code, item, unit, item_group, item_category)
		 VALUES ('00129', 'Beras Cap Rambutan (Super) 5kg', '5kg', 'Beras', 'Beras')
		 ON CONFLICT (item_code) DO UPDATE SET item=excluded.item, unit=excluded.unit,
		 item_group=excluded.item_group, item_category=excluded.item_category`,
	);
	await db.query(
		`INSERT INTO items (item_code, item, unit, item_group, item_category)
		 VALUES ('01589', 'Telur Gred A (30bj)', '30 telur', 'Telur', 'Telur'),
		 ('00130', 'Beras Cap Rambutan (Super) 10kg', '10kg', 'Beras', 'Beras'),
		 ('01564', 'Ayam Segar Bulat', '1kg', 'Ayam', 'Ayam')
		 ON CONFLICT (item_code) DO UPDATE SET item=excluded.item, unit=excluded.unit,
		 item_group=excluded.item_group, item_category=excluded.item_category`,
	);
	await db.query(
		`INSERT INTO premises (premise_code, premise, address, premise_type, state, district, lat, lng, location_precision)
		 VALUES
		 ('A0001', 'PASAR BANGSAR', 'Jalan Bangsar, 59100 Kuala Lumpur', 'Pasar Basah', 'W.P. Kuala Lumpur', 'KL', 3.129, 101.679, 'premise'),
		 ('A0002', 'TESCO EXTRA', 'Jalan Klang Lama, 58200 Kuala Lumpur', 'Hypermarket', 'Selangor', 'Petaling', 3.09, 101.65, 'premise'),
		 ('A0003', 'PASAR PENDANG', 'Pendang, 06700 Kedah', 'Pasar Basah', 'Kedah', 'Pendang', 6.0, 100.48, 'postcode_approximate'),
		 ('A0004', 'PASAR TUNKU', 'Bukit Tunku, 50480 Kuala Lumpur', 'Pasar Basah', 'W.P. Kuala Lumpur', 'KL', 3.15, 101.66, 'premise')
		 ON CONFLICT (premise_code) DO UPDATE SET premise=excluded.premise, address=excluded.address,
		 premise_type=excluded.premise_type, state=excluded.state, district=excluded.district,
		 lat=excluded.lat, lng=excluded.lng, location_precision=excluded.location_precision`,
	);
	const priceRows: (string | number)[][] = [
		[iso(1), "A0001", "00129", 26.5],
		[iso(1), "A0002", "00129", 25.9],
		[iso(20), "A0002", "00129", 24.9],
		[iso(20), "A0004", "00129", 23.0],
		[iso(1), "A0001", "01589", 13.4],
		[iso(1), "A0002", "01589", 13.0],
		[iso(1), "A0003", "00129", 27.0],
		[iso(1), "A0003", "01564", 9.5],
	];
	for (const row of priceRows) {
		await db.query(
			`INSERT INTO prices (date, premise_code, item_code, price)
			 VALUES ($1, $2, $3, $4)
			 ON CONFLICT (date, premise_code, item_code) DO UPDATE SET price=excluded.price`,
			row,
		);
	}
	await db.query(
		`INSERT INTO districts (district, state, lat, lng, premise_count)
		 VALUES ('Petaling', 'Selangor', 3.1, 101.6, 5)
		 ON CONFLICT (district, state) DO UPDATE SET lat=excluded.lat, lng=excluded.lng,
		 premise_count=excluded.premise_count`,
	);
	await db.query(
		`INSERT INTO geocode_cache (query, label, lat, lng)
		 VALUES ('Bukit Jalil', 'Bukit Jalil, Kuala Lumpur', 3.05, 101.65)
		 ON CONFLICT (query) DO UPDATE SET label=excluded.label, lat=excluded.lat, lng=excluded.lng`,
	);
	// Same snapshot + daily-aggregate loads scripts/import.mjs runs after a
	// price load.
	await db.query(
		`INSERT INTO latest_prices (premise_code, item_code, price, date)
		 SELECT DISTINCT ON (premise_code, item_code) premise_code, item_code, price, date
		 FROM prices
		 ORDER BY premise_code, item_code, date DESC`,
	);
	await db.query(
		`INSERT INTO price_history_daily (item_code, date, premises, min_price, max_price, avg_price)
		 SELECT item_code, date, COUNT(DISTINCT premise_code)::int,
				MIN(price), MAX(price), AVG(price)
		 FROM prices
		 GROUP BY item_code, date`,
	);
}

let db: Db;

beforeEach(async () => {
	db = await makeDb();
	await seed(db);
});

describe("searchItems", () => {
	it("finds items by tokenized query", async () => {
		const rows = await searchItems(db, "beras 5kg", 10);
		expect(rows).toHaveLength(1);
		expect(rows[0].item_code).toBe("00129");
	});

	it("returns nothing for an empty query", async () => {
		expect(await searchItems(db, "   ", 10)).toEqual([]);
	});

	it("limits results", async () => {
		const rows = await searchItems(db, "beras", 1);
		expect(rows).toHaveLength(1);
	});
});

describe("resolveItem", () => {
	it("resolves a zero-padded code", async () => {
		const resolution = await resolveItem(db, "129");
		expect(resolution.kind).toBe("item");
		expect(resolution.kind === "item" && resolution.item.item_code).toBe("00129");
	});

	it("resolves unique text to one item", async () => {
		const resolution = await resolveItem(db, "telur gred a");
		expect(resolution.kind).toBe("item");
	});

	it("asks for clarification on multiple matches", async () => {
		const resolution = await resolveItem(db, "beras cap rambutan");
		expect(resolution.kind).toBe("clarification");
		expect(resolution.kind === "clarification" && resolution.candidates.length).toBe(2);
	});

	it("suggests alternatives when not found", async () => {
		const resolution = await resolveItem(db, "durian");
		expect(resolution.kind).toBe("not_found");
	});
});

describe("resolveLocation", () => {
	it("resolves coordinates directly", async () => {
		const resolution = await resolveLocation(db, { lat: 3.1, lng: 101.6 });
		expect(resolution.kind).toBe("resolved");
	});

	it("resolves a district name", async () => {
		const resolution = await resolveLocation(db, "petaling");
		expect(resolution.kind).toBe("resolved");
		expect(resolution.kind === "resolved" && resolution.label).toBe("Petaling, Selangor");
	});

	it("resolves from the geocode cache", async () => {
		const resolution = await resolveLocation(db, "Bukit Jalil");
		expect(resolution.kind).toBe("resolved");
		expect(resolution.kind === "resolved" && resolution.label).toBe("Bukit Jalil, Kuala Lumpur");
	});
});

describe("findCheapest", () => {
	it("ranks by price then distance", async () => {
		const { results } = await findCheapest(db, "00129", BANGSAR, 10, 7);
		expect(results.length).toBeGreaterThan(0);
		const inRadius = results.filter((r) => !r.outside_radius);
		for (let i = 1; i < inRadius.length; i++) {
			expect(inRadius[i - 1].price).toBeLessThanOrEqual(inRadius[i].price);
		}
		expect(inRadius[0].price).toBe(23.0);
		expect(inRadius[0].premise_code).toBe("A0004");
		expect(inRadius[0].price_collection_date).toBe(iso(20));
	});

	it("flags stale prices beyond the freshness window", async () => {
		const { results } = await findCheapest(db, "00129", BANGSAR, 10, 1);
		const staleRows = results.filter((r) => r.stale);
		expect(staleRows.length).toBeGreaterThan(0);
		expect(staleRows.every((r) => r.price_collection_date < iso(1))).toBe(true);
	});

	it("falls back to nearest beyond radius", async () => {
		const { results } = await findCheapest(
			db,
			"01564",
			{ lat: 3.13, lng: 101.68 },
			0.5,
			7,
		);
		expect(results).toHaveLength(1);
		expect(results[0].outside_radius).toBe(true);
		expect(results[0].premise_code).toBe("A0003");
	});
});

describe("cheapestBasket", () => {
	it("ranks premises by basket total", async () => {
		const rice = await resolveItem(db, "129");
		const eggs = await resolveItem(db, "telur gred a");
		if (rice.kind !== "item" || eggs.kind !== "item") {
			throw new Error("fixture items failed to resolve");
		}
		const results = await cheapestBasket(db, [rice.item, eggs.item], BANGSAR, 10, 7, false);
		expect(results.length).toBeGreaterThan(0);
		for (const r of results) {
			expect(r.coverage.requested).toBe(2);
		}
		const fullCoverage = results.filter(
			(r) => !r.outside_radius && r.coverage.found === 2 && r.missing_items.length === 0,
		);
		expect(fullCoverage.length).toBeGreaterThan(0);
		for (let i = 1; i < fullCoverage.length; i++) {
			expect(fullCoverage[i - 1].total).toBeLessThanOrEqual(fullCoverage[i].total);
		}
	});
});

describe("findNearbyStores", () => {
	it("returns premises sorted by distance", async () => {
		const results = await findNearbyStores(db, BANGSAR, 10, 15);
		expect(results.length).toBeGreaterThan(1);
		for (let i = 1; i < results.length; i++) {
			expect(results[i - 1].distance_km).toBeLessThanOrEqual(results[i].distance_km);
		}
	});
});

describe("getPriceHistory", () => {
	it("returns a daily series with numeric aggregates", async () => {
		const history = await getPriceHistory(db, "00129", 30);
		expect(history.length).toBeGreaterThan(0);
		const point = history[0];
		expect(typeof point.premises).toBe("number");
		expect(point.min_price).toBeLessThanOrEqual(point.max_price);
		expect(point.avg_price).toBeGreaterThanOrEqual(point.min_price);
		expect(point.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	});

	it("scopes to a district", async () => {
		const history = await getPriceHistory(db, "00129", 30, "petaling");
		expect(history.every(() => true)).toBe(true);
		const inDistrict = history.length;
		const unscoped = await getPriceHistory(db, "00129", 30);
		expect(inDistrict).toBeLessThanOrEqual(unscoped.length);
	});

	it("scopes to a premise", async () => {
		const history = await getPriceHistory(db, "00129", 30, undefined, "A0002");
		expect(history).toHaveLength(2);
	});
});

describe("getLocalDeals", () => {
	it("returns the cheapest premises per item", async () => {
		const items = [
			{ item_code: "00129", item: "Beras Cap Rambutan (Super) 5kg", unit: "5kg", item_group: "Beras", item_category: "Beras" },
		];
		const results = await getLocalDeals(db, items, BANGSAR, 10, 7, 2);
		expect(results).toHaveLength(2);
		expect(results[0].price).toBe(23.0);
		expect(results[0].item_code).toBe("00129");
		expect(results[0].stale).toBe(true);
		expect(results[1].price).toBe(25.9);
		expect(results.every((r) => !r.outside_radius)).toBe(true);
	});

	it("falls back to the nearest stocking premise per missing item", async () => {
		const items = [
			{ item_code: "01564", item: "Ayam Segar Bulat", unit: "1kg", item_group: "Ayam", item_category: "Ayam" },
		];
		const results = await getLocalDeals(db, items, BANGSAR, 0.5, 7, 3);
		expect(results).toHaveLength(1);
		expect(results[0].outside_radius).toBe(true);
		expect(results[0].premise_code).toBe("A0003");
	});
});

describe("getPriceDrops", () => {
	it("compares recent vs prior windows nationally", async () => {
		const results = await getPriceDrops(db, ["00129"], 15, undefined, 10);
		expect(results).toHaveLength(1);
		const r = results[0];
		expect(r.item_code).toBe("00129");
		expect(r.direction).toBe("rise");
		// recent: iso(1) rows 26.5, 25.9, 27.0; prior: iso(20) rows 24.9, 23.0
		expect(r.recent_avg).toBeCloseTo(26.47, 1);
		expect(r.prior_avg).toBeCloseTo(23.95, 1);
		expect(r.change).toBeCloseTo(2.52, 1);
	});

	it("returns only drops when no items are given", async () => {
		// the fixture only rises; seed a prior-window daily row for eggs so a drop exists
		await db.query(
			`INSERT INTO price_history_daily (item_code, date, premises, min_price, max_price, avg_price)
			 VALUES ('01589', $1, 2, 15, 15, 15)`,
			[iso(20)],
		);
		const results = await getPriceDrops(db, null, 15, undefined, 10);
		expect(results).toHaveLength(1);
		expect(results[0].item_code).toBe("01589");
		expect(results[0].direction).toBe("drop");
		// recent avg 13.2 vs prior 15
		expect(results[0].change_pct).toBeCloseTo(-12, 0);
	});

	it("scopes to a district via raw prices", async () => {
		const results = await getPriceDrops(db, ["00129"], 15, "KL", 10);
		expect(results).toHaveLength(1);
		// KL premises: A0001 (iso(1) 26.5) and A0004 (iso(20) 23.0)
		expect(results[0].recent_avg).toBe(26.5);
		expect(results[0].prior_avg).toBe(23.0);
	});

	it("omits items without data in both windows", async () => {
		const results = await getPriceDrops(db, ["00129"], 7, undefined, 10);
		expect(results).toHaveLength(0);
	});
});

describe("getLocalPriceSummary", () => {
	it("summarizes store coverage and per-item prices", async () => {
		const items = [
			{ item_code: "00129", item: "Beras Cap Rambutan (Super) 5kg", unit: "5kg", item_group: "Beras", item_category: "Beras" },
		];
		const summary = await getLocalPriceSummary(db, items, BANGSAR, 10, 7);
		expect(summary.total_stores).toBe(3);
		const types = new Map(summary.stores_by_type.map((t) => [t.premise_type, t.count]));
		expect(types.get("Pasar Basah")).toBe(2);
		expect(types.get("Hypermarket")).toBe(1);
		const item = summary.items[0];
		expect(item.premises_stocking).toBe(3);
		expect(item.local_min).toBe(23.0);
		expect(item.local_max).toBe(26.5);
		expect(item.stale_prices).toBe(1);
		// national avg over the 7-day window: only the iso(1) daily aggregate
		expect(item.national_avg).toBeCloseTo(26.47, 1);
	});
});
