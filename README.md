# ManaMurah

A remote MCP server for Malaysian local grocery price discovery. Ask it where nearby premises (supermarkets, wet markets, sundry shops) recorded the lowest prices for your shopping list, using the KPDN/DOSM **PriceCatcher** government dataset.

- **Endpoint**: `https://manamurah.wolfram-7b5.workers.dev/mcp` (Streamable HTTP, public)
- **Stack**: Cloudflare Workers (stateless Agents SDK MCP handler) + D1 + Python/Polars ingestion in GitHub Actions

## Tools

| Tool | What it does |
|------|--------------|
| `search_items` | Find PriceCatcher standardized items by name (Bahasa Malaysia; common English essentials auto-translate) |
| `find_cheapest` | Rank premises near a location by lowest recorded price for one item, with distance, collection date, stale flags and Google Maps links |
| `cheapest_basket` | Rank premises by the total of a shopping basket (max 20 items), with coverage and missing-items reporting; `strict` mode keeps only fully-stocking premises |
| `find_nearby_stores` | Discover grocery premises near a location, sorted by distance, with type, address and Maps links |
| `get_price_history` | Daily price movement for one item (min/max/avg, premise counts), optionally scoped to a district or premise, over the ingested window (~30 days) |

Locations accept `{lat, lng}` or a free-text place/district name. Ambiguous items or locations return a clarification request with candidates. Search radius is capped at 10 km; the freshness window defaults to 7 days (max 30) and older prices are flagged `stale`.


- `GET /health` — JSON status: data date range, row counts, geocode precision breakdown (503 when the database is unreachable).
## Connect

Add to your MCP client config (Claude Code: `.mcp.json` / Cursor: `~/.cursor/mcp.json`):

```json
{
	"mcpServers": {
		"manamurah": {
			"url": "https://manamurah.wolfram-7b5.workers.dev/mcp"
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
bun run dev          # local dev server on :8787 (uses local D1 state)
bun scripts/verify.mjs   # end-to-end MCP verification against the dev server
bunx vitest run      # unit tests
bunx wrangler deploy
bunx wrangler types  # after changing bindings
```

### Ingestion pipeline

```
python ingest/ingest.py --days 90    # download + transform PriceCatcher window, emit SQL
python ingest/geocode.py run         # Nominatim batch geocoding (resumable, cached)
python ingest/geocode.py finalize    # emit premises coords, districts, geocode cache
bunx wrangler d1 execute DB --local --file ingest/out/<file>.sql -y
```

Python dependencies: `pip install polars` (in `ingest/.venv`).

### Scheduled refresh

`.github/workflows/refresh.yml` runs daily at 05:30 UTC (~13:30 MYT, after the 12:00 MYT PriceCatcher rewrite): re-ingests the last 3 days idempotently (delete window + re-insert), geocodes only new premises at Nominatim's 4 req/min recurring rate, and imports to remote D1. It requires repo secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.

## Known issues

- Coverage is government-collector dependent: outside urban areas the nearest stocked premise may be beyond the 10 km radius (returned flagged `outside_radius` with true distance).
- Premise names come from the KPDN dataset and may be stale: ~100 premises carry pre-rebrand names (46 TESCO, 3 JUSCO, 55 GIANT). Results keep the official name but add a `premise_note` for known rebrands (TESCO→Lotus's, JUSCO→AEON, CARREFOUR→AEON Big).
- Many premise addresses are malformed; coordinates may be postcode- or district-approximate (`location_precision` says which).
- The endpoint is public on `workers.dev`, which does not support Cloudflare rate limiting rules; add a custom domain + WAF rate limit before any real exposure.
- Only premises active in the last 90 days are seeded (~2,150 of 3,932).

## Docs

- `docs/SPEC.md` — decision-complete spec and roadmap
- `CONTEXT.md` — domain glossary
