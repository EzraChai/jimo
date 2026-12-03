# Jimo

A remote MCP server for Malaysian local grocery price discovery. Ask it where nearby premises (supermarkets, wet markets, sundry shops) recorded the lowest prices for your shopping list, using the KPDN/DOSM **PriceCatcher** government dataset.

- **Endpoint**: `https://jimo.wolfram-7b5.workers.dev/mcp` (Streamable HTTP, public)
- **Stack**: Cloudflare Workers (stateless Agents SDK MCP handler) + Neon Postgres (via Hyperdrive) + Python/Polars ingestion in GitHub Actions

## Tools

| Tool | What it does |
|------|--------------|
| `search_items` | Find PriceCatcher standardized items by name in Bahasa Malaysia or English; the calling AI translates other languages (Chinese, Tamil, ...) to BM/English before invoking |
| `find_cheapest` | Rank premises near a location by lowest recorded price for one item, with distance, collection date, stale flags and Google Maps links |
| `cheapest_basket` | Rank premises by the total of a shopping basket (max 20 items), with coverage and missing-items reporting; `strict` mode keeps only fully-stocking premises |
| `find_nearby_stores` | Discover grocery premises near a location, sorted by distance, with type, address and Maps links |
| `get_price_history` | Daily price movement for one item (min/max/avg, premise counts), optionally scoped to a district or premise, over the ingested window (45 days) |
| `get_local_deals` | Per-item cheapest prices across multiple products within a radius — each item's best prices and where (a deals list, unlike cheapest_basket's per-premise ranking) |
| `get_price_drops` | Compare current and previous price periods: average price over the last N days vs the N before; with no items, the biggest national price drops |
| `get_local_price_summary` | Summarize an area: premise count by type plus per-item local min/avg/max and stocking coverage vs the national average (default essentials basket when no items given) |

Locations accept `{lat, lng}` or a free-text place/district name. Ambiguous items or locations return a clarification request with candidates. Search radius is capped at 10 km; the freshness window defaults to 7 days (max 30) and older prices are flagged `stale`.


- `GET /health` — JSON status: data date range, row counts, geocode precision breakdown (503 when the database is unreachable).
## Connect

Add to your MCP client config (Claude Code: `.mcp.json` / Cursor: `~/.cursor/mcp.json`):

```json
{
	"mcpServers": {
		"jimo": {
			"url": "https://jimo.wolfram-7b5.workers.dev/mcp"
		}
	}
}
```

Then ask, for example: *"Where is the cheapest place to buy rice, eggs, cooking oil and onions near Bangsar, Kuala Lumpur?"*

## Data & attribution

- Prices: KPDN/DOSM PriceCatcher via [data.gov.my](https://data.gov.my/data-catalogue/pricecatcher) — CC BY 4.0. Prices are collector observations with a ~1-day lag, **not** live shelf prices; always check `price_collection_date` and the `stale` flag.
- Geocoding: © OpenStreetMap contributors (ODbL), via Nominatim. Premise coordinates are geocoded offline at ingestion; `location_precision` reports whether a location is `premise`, `postcode_approximate`, or `district_approximate`.

## Development

```
bun run dev          # local dev server on :8787 (connects straight to Neon)
bun scripts/verify.mjs   # end-to-end MCP verification against the dev server
bunx vitest run      # unit tests
bunx wrangler deploy
bunx wrangler types  # after changing bindings
```

Without a Neon project you can still run everything locally against PGlite
(WASM Postgres) speaking the Postgres wire protocol:

```
bun scripts/local-db.mjs        # loads ingest/out into a local PGlite on :5433
export CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_DB="postgres://postgres:postgres@127.0.0.1:5433/postgres"
bun run dev
```

### Neon + Hyperdrive setup (one-time)

The Worker reaches Neon through a [Hyperdrive](https://developers.cloudflare.com/hyperdrive/) binding, which pools connections and caches queries. Use Neon's **direct connection** string (`ep-<name>.<region>.aws.neon.tech:5432`, connection pooling unchecked in the Neon dashboard), not the pooled `-pooler` hostname — Hyperdrive does the pooling:

```
bunx wrangler hyperdrive create jimo-db --connection-string="postgres://USER:PASS@ep-<name>.<region>.aws.neon.tech:5432/neondb?sslmode=require"
# paste the returned id into wrangler.jsonc under "hyperdrive"
```

For `wrangler dev`, connect directly without Hyperdrive:

```
export CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_DB="postgres://USER:PASS@ep-<name>.<region>.aws.neon.tech:5432/neondb?sslmode=require"
bun run dev
```

Import scripts and CI use the same connection string in `NEON_DB_URL`
(`bun scripts/import.mjs`, no local psql needed).

### Ingestion pipeline

```
python ingest/ingest.py --days 45    # download + transform PriceCatcher window (45-day retention), emit SQL + TSV
python ingest/geocode.py run         # Nominatim batch geocoding (resumable, cached)
python ingest/geocode.py finalize    # emit premises coords, districts, geocode cache
NEON_DB_URL=postgres://... bun scripts/import.mjs
```

Prices bulk-load via Postgres COPY (`003_prices_*.tsv`); `scripts/import.mjs` then recomputes the two derived tables (`latest_prices` — newest price per premise+item for the ranking tools, and `price_history_daily` — daily per-item aggregates for `get_price_history`) from the database, so they always match the loaded window. Python dependencies: `pip install polars` (in `ingest/.venv`).

### Scheduled refresh

`.github/workflows/refresh.yml` runs daily at 05:30 UTC (~13:30 MYT, after the 12:00 MYT PriceCatcher rewrite): re-ingests the last 3 days idempotently (delete window + re-insert), prunes prices older than 45 days, geocodes only new premises at Nominatim's 4 req/min recurring rate, and imports to Neon (recomputing the derived tables from the DB). It requires the repo secret `NEON_DB_URL` (direct connection string, pooling unchecked).

## Known issues

- Coverage is government-collector dependent: outside urban areas the nearest stocked premise may be beyond the 10 km radius (returned flagged `outside_radius` with true distance).
- Premise names come from the KPDN dataset and may be stale: ~100 premises carry pre-rebrand names (46 TESCO, 3 JUSCO, 55 GIANT). Results keep the official name but add a `premise_note` for known rebrands (TESCO→Lotus's, JUSCO→AEON, CARREFOUR→AEON Big).
- Many premise addresses are malformed; coordinates may be postcode- or district-approximate (`location_precision` says which).
- The endpoint is public on `workers.dev`, which does not support Cloudflare rate limiting rules; add a custom domain + WAF rate limit before any real exposure.
- Prices only cover premises active in the 45-day ingested window (the DB keeps all 3,932 premises).

## Docs

- `docs/SPEC.md` — decision-complete spec and roadmap
- `CONTEXT.md` — domain glossary
