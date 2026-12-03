# Jimo — Spec & Handoff Roadmap

Decision-complete specification for a remote MCP server for Malaysian local grocery price discovery. All decisions were settled through wayfinder grilling (rounds 1–3); this document is the handoff to the coding agent. Implementation code does not exist yet; this is the plan.

Related vocabulary: see `CONTEXT.md` for the domain glossary (Premise, Item, Recorded Price, Freshness Window, Basket, Clarification, Location Precision, District Centroid, Alias Map).

---

## 1. Destination

A deployed, public remote MCP server on Cloudflare Workers that lets an MCP client (e.g. Claude) answer: *"where near me is my shopping list cheapest?"* — ranked on KPDN PriceCatcher recorded prices, with honest distance, freshness, and geocode-precision signals. MCP tools only; no frontend.

## 2. Product decisions

| # | Decision | Choice |
|---|----------|--------|
| D1 | Product surface | Five MCP tools: `search_items`, `find_cheapest`, `cheapest_basket`, `find_nearby_stores` (premise discovery by distance), `get_price_history` (daily min/max/avg per item, optional district/premise scope) |
| D2 | Basket semantics | Hybrid: rank by available-items total, tiebreak coverage, `missing_items[]` always returned; `strict` param restricts to fully-stocking premises. Multi-stop trip planning is out of scope. |
| D3 | Freshness | Freshness Window: default 7 days, max 30 (tool param `window_days`). Older prices served only as `stale: true` fallback. `price_collection_date` always in results. |
| D4 | Location input | `lat`+`lng` **or** `location` free-text string. Resolution order: exact match against 179 district names + states (local, instant) → Nominatim (result cached in D1 forever) → structured error prompting for a district. |
| D5 | Disambiguation | Ambiguous location or item text → `{needs_clarification: true, query, candidates[]}` (max 4). Client re-calls with chosen candidate's coords. Never best-guess — except a single Nominatim result whose `importance` dominates the runner-up by ≥0.5 auto-resolves. `location` accepts `{lat,lng}`, a `"lat,lng"` string, or a place name. |
| D6 | Geocoding | Offline, one-time at ingestion: Nominatim single-threaded (≤1 req/s), variant ladder — full address (premise-level) → postcode segment (postcode point, deduped via a shared query cache) → District Centroid fallback. `location_precision` ∈ `premise` \| `postcode_approximate` \| `district_approximate`. No query-time geocoding except cached district/Nominatim lookups. |
| D7 | Radius | Hard cap 10 km. Empty-within-radius → return nearest matches beyond radius, capped 5, flagged `outside_radius: true`. Never auto-widen. |
| D8 | Ranking | Price asc → distance asc → date desc. `sort` param on `find_cheapest` switches to distance-first ranking ("closest store"). Implausible prices (beyond 20× the per-item median) are excluded as data errors and the count reported. |
| D9 | Item matching | BM names primary; tool descriptions instruct LLM clients to translate; static English Alias Map guarantees ~30 common essentials. Multi-match items flow through D5. |
| D10 | Validation | Explicit rejection with clear messages for `radius_km > 10`, `window_days > 30`, basket > 20 items, unknown codes. Only `limit` clamps silently. |
| D11 | Auth | Public (authless) remote MCP; Cloudflare rate limiting on `/mcp`. OAuth is post-hackathon. |
| D12 | Refresh | Scheduled: GitHub Actions cron daily (~13:30 MYT, after the 12:00 MYT file rewrite). Same script as seed: `--days 45` seed, `--days 3` daily (45-day prune). |
| D13 | Directions | `google_maps_url` constructed as `https://www.google.com/maps/dir/?api=1&destination=<lat>,<lng>` — no Google API key, no cost, no transport-cost calculation. Omitted (null) for `district_approximate` premises so approximate points never mislead directions. |

## 3. Data source facts (verified Dec 2026)

- **Catalog**: https://data.gov.my/data-catalogue/pricecatcher (license CC BY 4.0).
- **Storage**: `https://storage.data.gov.my/pricecatcher/pricecatcher_YYYY-MM.parquet` (or `.csv`); current month file **rewritten daily at 12:00 MYT**, ~1-day lag; months finalized at month end; history back to 2022-01.
- **`lookup_item.csv`**: `item_code, item, unit, item_group, item_category` — 797 items.
- **`lookup_premise.csv`**: `premise_code, premise, address, premise_type, state, district` — 3,932 premises. **No lat/lon.** District/state are columns here; old `lookup_district`/`lookup_state` files are gone (404).
- **Monthly price rows**: ~1.4M (~62k/day). 45-day seed ≈ 2.5M rows.
- **Joins**: `pricecatcher.premise_code → lookup_premise.premise_code`; `item_code → lookup_item.item_code`.
- **Gotcha**: `item_code`/`premise_code` are zero-padded strings (`00001`). They are **TEXT** in D1, never INTEGER, or every join silently breaks.
- **Address quality**: free-text, often malformed; even successful Nominatim geocodes can be nearby-street matches. Trust only what's flagged.

## 4. Architecture

```
storage.data.gov.my (daily parquet)
        │
        ▼  GitHub Actions cron (~13:30 MYT daily)
Python + Polars ingestion (download → transform → geocode new premises → emit SQL)
        │
        ▼  wrangler d1 / REST import (batched)
Cloudflare D1  ◄──────────┐
  items / premises /      │
  prices / geocode_cache  │
        │                 │
        ▼                 │
Cloudflare Worker — stateless Agents SDK createMcpHandler,
/mcp endpoint, Streamable HTTP, public + CF rate limiting
        │
        ▼
MCP client (Claude etc.)
```

- **Worker**: TypeScript, Agents SDK `createMcpHandler` (stateless — no Durable Object; state lives in D1). Reference: https://developers.cloudflare.com/agents/model-context-protocol/ , authless template `cloudflare/ai/demos/remote-mcp-authless`.
- **D1**: no spatial extensions — 10 km radius = indexed bounding-box prefilter (`lat BETWEEN … AND lon BETWEEN …`) + haversine refinement in SQL. Trivial at 3,932 premises.
- **D1 limits to respect**: 10 GB max DB; 100 bound params per statement; batch writes ~1,000-row chunks; 30 s query duration; `d1 execute` SQL import limit 5 GB (via R2).
- **Nominatim policy**: recurring geocode jobs capped at 4 req/min; cache results permanently; valid User-Agent required; attribution (ODbL / © OpenStreetMap contributors) mandatory.

## 5. D1 data model

Single source of truth; no materialized "latest" table (revisit only if a measured query exceeds ~1s).

- `items` — `item_code TEXT PK, item TEXT, unit TEXT, item_group TEXT, item_category TEXT` (+ optional normalized-name + alias columns for D9).
- `premises` — `premise_code TEXT PK, premise TEXT, address TEXT, premise_type TEXT, state TEXT, district TEXT, lat REAL, lng REAL, location_precision TEXT ('premise' | 'postcode_approximate' | 'district_approximate')`.
- `prices` — `date TEXT (ISO), premise_code TEXT, item_code TEXT, price REAL`; PK `(date, premise_code, item_code)`; index `(item_code, date)` for the hot query path; index `(premise_code, date)` for basket assembly.
- `geocode_cache` — `query TEXT PK, label TEXT, lat REAL, lng REAL` (district names resolved locally never enter this table; only Nominatim results do, plus district centroids as a derived table or query-time aggregate).
- District centroids: computed at ingestion from premise coords per district; store in a small `districts` table (`district TEXT, state TEXT, lat REAL, lng REAL, premise_count INT`).

## 6. Ingestion pipeline (Python + Polars, GitHub Actions)

One script, two modes: `--days N` (N=90 seed, N=3 daily refresh).

1. Download current-month parquet (+ previous month when the window straddles month end) and both lookup CSVs fresh each run.
2. Polars transform: filter to window, dedupe on `(date, premise_code, item_code)`, type-check, keep codes as strings.
3. Geocode: find premises not yet in `premises` (or with null coords). Nominatim single-threaded at 4 req/min (GHA is a recurring job); variant ladder — full address, then the comma-segment containing the 5-digit postcode (deduped across premises via a query-level cache), then District Centroid. Results cached — never re-geocode a known premise or query.
4. Recompute district centroids from premise coords.
5. Emit SQL: `DELETE FROM prices WHERE date >= <window_start>` then batched `INSERT` (idempotent; tolerates the current-month file's rewrites/corrections). `INSERT OR REPLACE` for lookups/premises.
6. Import: `wrangler d1 execute` with batched statements (or REST import path if files grow large).
7. GHA workflow: cron ~13:30 MYT (05:30 UTC), secrets = `CLOUDFLARE_API_TOKEN`, `D1_DATABASE_ID`.

## 7. MCP tool contracts

```
search_items(query: string, limit?: int = 10)
  → { results: [{ item_code, item, unit, item_group, item_category }] }

find_cheapest(
  item: string (item_code or free text),
  location: { lat, lng } | string,
  radius_km?: int ≤ 10 (default 10),
  window_days?: int ≤ 30 (default 7)
)
  → one of:
    { results: [{ premise_code, premise, premise_type, address, district, state,
                  price, price_collection_date, stale: bool,
                  distance_km, location_precision,
                  google_maps_url, outside_radius: bool }] }
    { needs_clarification: true, query, kind: 'location' | 'item',
      candidates: [{ label, (district, state) | (item_code, item, unit), lat?, lng? }] }  // max 4

cheapest_basket(
  items: string[] (codes or free text, max 20),
  location, radius_km?, window_days?, strict?: bool = false
)
  → { results: [{ premise_code, premise, premise_type, address, district,
                  total, coverage: {found, requested}, missing_items[],
                  distance_km, location_precision, google_maps_url,
                  outside_radius: bool }] }
```

- Location resolution (D4): lat/lng → use; string → districts/states local match → geocode_cache (Nominatim once, then cached) → Clarification or structured error.
- `find_cheapest` per premise uses that premise's **newest** Recorded Price within `window_days`; if none, newest overall flagged `stale: true`.
- Basket: available-items total; sort total asc, coverage desc, distance asc; `strict: true` filters to full coverage; multi-match item text → Clarification.
- Empty within radius: nearest beyond radius, max 5, `outside_radius: true` (D7).
- Validation (D10) and ranking ( D8) as decided.
- Tool descriptions: state BM item names + translation instruction (D9), the 10 km cap, the 30-day window cap, and attribution (see §9).

## 8. Attribution & compliance

- **PriceCatcher / data.gov.my** — CC BY 4.0: credit in tool descriptions and result metadata.
- **Nominatim / OpenStreetMap** — ODbL, © OpenStreetMap contributors: credit wherever geocoded coordinates are used; custom User-Agent on every Nominatim call; results cached permanently (no repeat queries).

## 9. Done definition (demo day)

1. Worker deployed, public `/mcp` answering over Streamable HTTP.
2. D1 seeded (45 days) by the same pipeline the GHA refresh runs; the scheduled refresh has executed at least once.
3. All three tools verified against a scripted scenario including: one Clarification, one stale-price case, one empty-radius → beyond-radius fallback.
4. README: MCP client config JSON (one paste), attribution, known-issues list.
5. Demo narrative: **a student in Bangsar, KL buying a 5-item basket** (rice, eggs, cooking oil, onion, chicken) — dense coverage, disambiguation + distance spread + stale flags all demonstrable.

## 10. Known risks (honesty as a feature)

| Risk | Mitigation |
|---|---|
| Nominatim resolves premise to a nearby street | `location_precision` flag; district centroid fallback; demo in KL |
| Sparse coverage outside urban areas | beyond-radius fallback with true distances; known-issues list |
| Recorded price ≠ today's shelf price | Freshness Window + `stale` flag + always show collection date |
| Stale premise names in KPDN lookup (TESCO→Lotus's, JUSCO→AEON, CARREFOUR→AEON Big) | Keep official name as source of truth; `premise_note` annotates known rebrands |
| Current-month file rewrites/corrections | idempotent delete+insert window refresh |
| D1 slow at 4–6M rows | measured first; materialize latest-snapshot only if a query > ~1s |
| Zero-padded codes break joins | TEXT everywhere; ingestion type-checks |

## 11. Out of scope (recorded, not forgotten)

- Transport/trip cost calculation; multi-stop route optimization.
- Server-side per-query address geocoding beyond the cached pipeline.
- OAuth for the MCP endpoint (public + rate limiting for the hackathon).
- Price-history/trend tool, English alias completeness beyond ~30 essentials, any frontend.
- Full-history ingestion (~80M rows).

## 12. Day-by-day roadmap (7 days; day 7 = buffer + demo)

Assumes full availability each day; shift later days if a demo/presentation date lands earlier.

**Day 1 — Data foundation.** D1 schema (§5; TEXT codes). Ingestion script skeleton: download lookups + 45-day window, Polars transform, SQL emit, batched `wrangler d1 execute` import. Exit: `prices`/`items`/`premises` (no coords yet) loaded locally; row counts sanity-checked against §3.

**Day 2 — Geocoding.** Nominatim batch over ungeocoded premises (single-thread, 4 req/min in GHA, 1 req/s locally); District Centroid fallback; `location_precision` set; districts table built; geocode results persisted to D1. Exit: all 3,932 premises have coordinates.

**Day 3 — Worker + MCP scaffold.** Agents SDK `createMcpHandler`, `/mcp` route, three tools stubbed with schema + descriptions (including BM translation instruction + attribution), deploy to production early. Exit: a remote MCP client can connect and list tools.

**Day 4 — `search_items` + `find_cheapest` full logic.** Location resolution chain (D4), bounding-box + haversine radius query, freshness window + stale flags, ranking (D8), beyond-radius fallback (D7), Clarification contract (D5), validation (D10). Exit: end-to-end single-item searches work in production.

**Day 5 — `cheapest_basket` + alias map + rate limiting.** Basket assembly per premise, hybrid semantics (D2), strict param, missing-items reporting; English Alias Map (~30 essentials); Cloudflare rate-limiting rule on `/mcp`. Exit: full demo scenario runs clean.

**Day 6 — Refresh + verification + README.** GHA cron workflow (cron 05:30 UTC, secrets wired), first scheduled run executed; scripted verification of all three tools incl. the three edge cases; README (connect JSON, attribution, known issues); reseed for fresh demo data.

**Day 7 — Buffer + rehearsal.** Demo rehearsal against the live URL; fix whatever surfaced; snapshot demo transcript (the scripted scenario output) as backup in case of demo-day connectivity issues.

**De-risking cut order, if the week compresses**: drop `cheapest_basket` first (single-item search is the demoable core), then the alias map (LLM translation covers it), then GHA refresh (manual reseed). Never drop: TEXT codes, freshness/stale flags, `location_precision`.
