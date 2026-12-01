import argparse
import csv
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

NOMINATIM_SEARCH = "https://nominatim.openstreetmap.org/search"
USER_AGENT = "ManaMurah/0.1 (hackathon local price discovery; one-time batch geocoding, results cached)"
MAX_RETRIES = 5
POSTCODE_RE = re.compile(r"\b\d{5}\b")

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_DATA = os.path.join(HERE, "data")
DEFAULT_CACHE_DIR = os.path.join(HERE, "cache")
DEFAULT_PREMISE_CACHE = os.path.join(DEFAULT_CACHE_DIR, "premises.csv")
DEFAULT_QUERY_CACHE = os.path.join(DEFAULT_CACHE_DIR, "queries.csv")
DEFAULT_OUT = os.path.join(HERE, "out")
STATEMENT_ROWS = 200


def read_csv(path: str) -> list[dict[str, str]]:
    if not os.path.exists(path):
        return []
    with open(path, newline="", encoding="utf-8-sig") as f:
        return list(csv.DictReader(f))


def write_csv(path: str, columns: list[str], rows: list[dict[str, str]]) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".part"
    with open(tmp, "w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=columns)
        writer.writeheader()
        writer.writerows(rows)
    os.replace(tmp, path)


def load_premise_cache(path: str) -> dict[str, dict]:
    return {r["premise_code"]: r for r in read_csv(path)}


def load_query_cache(path: str) -> dict[str, dict]:
    return {r["query"]: r for r in read_csv(path)}


def save_caches(premise_path: str, query_path: str, premises: dict, queries: dict) -> None:
    write_csv(premise_path, ["premise_code", "status", "precision", "lat", "lng", "label"], list(premises.values()))
    write_csv(query_path, ["query", "status", "lat", "lng", "label"], list(queries.values()))


def query_variants(premise: dict[str, str]) -> list[str]:
    address = (premise.get("address") or "").strip()
    variants = []
    if address and "unknown" not in address.lower():
        variants.append(address)
        for segment in address.split(","):
            segment = segment.strip()
            if POSTCODE_RE.search(segment) and segment != address:
                variants.append(segment)
                break
    return variants


class TransientError(Exception):
	pass


def nominatim(query: str) -> dict | None:
	params = urllib.parse.urlencode(
		{"q": query, "format": "jsonv2", "limit": 1, "countrycodes": "my"}
	)
	req = urllib.request.Request(
		f"{NOMINATIM_SEARCH}?{params}",
		headers={"User-Agent": USER_AGENT, "Accept-Language": "en"},
	)
	for attempt in range(MAX_RETRIES):
		try:
			with urllib.request.urlopen(req, timeout=30) as resp:
				results = json.loads(resp.read())
				if not results:
					return None
				top = results[0]
				return {
					"lat": float(top["lat"]),
					"lng": float(top["lon"]),
					"label": top.get("display_name", ""),
				}
		except urllib.error.HTTPError as e:
			time.sleep(60 * (attempt + 1))
			continue
		except (urllib.error.URLError, TimeoutError, ValueError):
			time.sleep(10 * (attempt + 1))
			continue
	raise TransientError(f"Nominatim unavailable for query: {query}")


def run(args: argparse.Namespace) -> None:
    all_premises = read_csv(os.path.join(args.datadir, "lookup_premise.csv"))
    premise_cache = load_premise_cache(args.premise_cache)
    query_cache = load_query_cache(args.query_cache)
    pending = [p for p in all_premises if p["premise_code"] not in premise_cache]
    if args.limit:
        pending = pending[: args.limit]
    print(
        f"premises: {len(all_premises)} | premise cache: {len(premise_cache)} | "
        f"query cache: {len(query_cache)} | pending: {len(pending)}",
        flush=True,
    )
    requests_made = 0
    for idx, premise in enumerate(pending, 1):
        code = premise["premise_code"]
        resolved = None
        for variant in query_variants(premise):
            cached = query_cache.get(variant)
            if cached is None:
                time.sleep(args.interval)
                requests_made += 1
                try:
                    result = nominatim(variant)
                except TransientError as e:
                    save_caches(args.premise_cache, args.query_cache, premise_cache, query_cache)
                    print(f"transient Nominatim failure, stopping without caching: {e}", flush=True)
                    sys.exit(1)
                if result is None:
                    query_cache[variant] = {
                        "query": variant,
                        "status": "miss",
                        "lat": "",
                        "lng": "",
                        "label": "",
                    }
                else:
                    query_cache[variant] = {
                        "query": variant,
                        "status": "ok",
                        "lat": str(result["lat"]),
                        "lng": str(result["lng"]),
                        "label": result["label"],
                    }
                cached = query_cache[variant]
            if cached["status"] == "ok":
                resolved = cached
                break
        if resolved:
            precision = "premise" if resolved["query"] == (premise.get("address") or "").strip() else "postcode_approximate"
            premise_cache[code] = {
                "premise_code": code,
                "status": "ok",
                "precision": precision,
                "lat": resolved["lat"],
                "lng": resolved["lng"],
                "label": resolved["label"],
            }
        else:
            premise_cache[code] = {
                "premise_code": code,
                "status": "miss",
                "precision": "",
                "lat": "",
                "lng": "",
                "label": "",
            }
        if idx % 25 == 0:
            save_caches(args.premise_cache, args.query_cache, premise_cache, query_cache)
            ok = sum(1 for r in premise_cache.values() if r["status"] == "ok")
            print(
                f"progress: {idx}/{len(pending)} | ok: {ok} | requests: {requests_made} | "
                f"eta: {(len(pending) - idx) * args.interval / 60:.0f}m",
                flush=True,
            )
    save_caches(args.premise_cache, args.query_cache, premise_cache, query_cache)
    status(args)


def status(args: argparse.Namespace) -> None:
    cache = load_premise_cache(args.premise_cache)
    ok = sum(1 for r in cache.values() if r["status"] == "ok")
    premise_level = sum(1 for r in cache.values() if r.get("precision") == "premise")
    postcode_level = sum(1 for r in cache.values() if r.get("precision") == "postcode_approximate")
    print(f"premise cache: {len(cache)} | ok: {ok} | premise: {premise_level} | postcode: {postcode_level} | miss: {len(cache) - ok}")


def sql_str(value: str | None) -> str:
    if value is None or value == "":
        return "NULL"
    return "'" + value.replace("'", "''") + "'"


def write_statements(path: str, header: str, rows: list[str]) -> None:
    with open(path, "w") as f:
        for i in range(0, len(rows), STATEMENT_ROWS):
            f.write(header + "\nVALUES\n" + ",\n".join(rows[i : i + STATEMENT_ROWS]) + ";\n")


def finalize(args: argparse.Namespace) -> None:
    premises = read_csv(os.path.join(args.datadir, "lookup_premise.csv"))
    premise_cache = load_premise_cache(args.premise_cache)

    coords: dict[str, tuple[float, float]] = {}
    for code, r in premise_cache.items():
        if r["status"] == "ok" and r["lat"] and r["lng"]:
            coords[code] = (float(r["lat"]), float(r["lng"]))

    centroid_sum: dict[tuple[str, str], list[float]] = {}
    for p in premises:
        c = coords.get(p["premise_code"])
        if c and p["district"] and p["state"]:
            key = (p["district"], p["state"])
            acc = centroid_sum.setdefault(key, [0.0, 0.0, 0])
            acc[0] += c[0]
            acc[1] += c[1]
            acc[2] += 1
    centroids = {k: (v[0] / v[2], v[1] / v[2], v[2]) for k, v in centroid_sum.items() if v[2] > 0}

    district_counts: dict[tuple[str, str], int] = {}
    for p in premises:
        key = (p["district"], p["state"])
        district_counts[key] = district_counts.get(key, 0) + 1

    os.makedirs(args.outdir, exist_ok=True)
    premise_rows = []
    counts = {"premise": 0, "postcode_approximate": 0, "district_approximate": 0, "none": 0}
    for p in premises:
        r = premise_cache.get(p["premise_code"])
        lat = lng = "NULL"
        precision = "NULL"
        if r and r["status"] == "ok" and r["lat"] and r["lng"]:
            lat, lng = r["lat"], r["lng"]
            precision = sql_str(r["precision"])
            counts[r["precision"]] += 1
        else:
            centroid = centroids.get((p["district"], p["state"]))
            if centroid:
                lat, lng = str(centroid[0]), str(centroid[1])
                precision = "'district_approximate'"
                counts["district_approximate"] += 1
            else:
                counts["none"] += 1
        premise_rows.append(
            f"({sql_str(p['premise_code'])}, {sql_str(p['premise'])}, {sql_str(p['address'])}, "
            f"{sql_str(p['premise_type'])}, {sql_str(p['state'])}, {sql_str(p['district'])}, "
            f"{lat}, {lng}, {precision})"
        )
    write_statements(
        os.path.join(args.outdir, "010_premises_coords.sql"),
        "INSERT OR REPLACE INTO premises (premise_code, premise, address, premise_type, state, district, lat, lng, location_precision)",
        premise_rows,
    )

    district_rows = [
        f"({sql_str(d)}, {sql_str(s)}, {v[0]}, {v[1]}, {district_counts.get((d, s), v[2])})"
        for (d, s), v in sorted(centroids.items())
    ]
    write_statements(
        os.path.join(args.outdir, "011_districts.sql"),
        "INSERT OR REPLACE INTO districts (district, state, lat, lng, premise_count)",
        district_rows,
    )

    geocache_rows = []
    for r in load_query_cache(args.query_cache).values():
        if r["status"] == "ok" and r["lat"]:
            geocache_rows.append(f"({sql_str(r['query'])}, {sql_str(r['label'])}, {r['lat']}, {r['lng']})")
    write_statements(
        os.path.join(args.outdir, "012_geocache.sql"),
        "INSERT OR REPLACE INTO geocode_cache (query, label, lat, lng)",
        geocache_rows,
    )

    print(f"precision breakdown: {counts}")
    print(f"districts with centroids: {len(centroids)} | emitted 010/011/012 to {args.outdir}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Geocode PriceCatcher premises via Nominatim")
    sub = parser.add_subparsers(dest="command", required=True)

    p_run = sub.add_parser("run", help="geocode premises not yet in cache")
    p_run.add_argument("--datadir", default=DEFAULT_DATA)
    p_run.add_argument("--premise-cache", default=DEFAULT_PREMISE_CACHE)
    p_run.add_argument("--query-cache", default=DEFAULT_QUERY_CACHE)
    p_run.add_argument("--limit", type=int, default=0)
    p_run.add_argument("--interval", type=float, default=1.0, help="seconds between requests (1.0 one-time batch, 15.0 recurring)")
    p_run.set_defaults(func=run)

    p_status = sub.add_parser("status", help="show cache counts")
    p_status.add_argument("--premise-cache", default=DEFAULT_PREMISE_CACHE)
    p_status.set_defaults(func=status)

    p_final = sub.add_parser("finalize", help="emit SQL for premises coords, districts, geocode cache")
    p_final.add_argument("--datadir", default=DEFAULT_DATA)
    p_final.add_argument("--premise-cache", default=DEFAULT_PREMISE_CACHE)
    p_final.add_argument("--query-cache", default=DEFAULT_QUERY_CACHE)
    p_final.add_argument("--outdir", default=DEFAULT_OUT)
    p_final.set_defaults(func=finalize)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
