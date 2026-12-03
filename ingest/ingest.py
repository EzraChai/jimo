import argparse
import csv
import datetime as dt
import os
import shutil
import urllib.error
import urllib.request

import polars as pl

BASE_URL = "https://storage.data.gov.my/pricecatcher"
USER_AGENT = "manamurah-ingest/0.1"
PRICE_ROWS_PER_FILE = 100_000
LOOKUP_STATEMENT_ROWS = 200
HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_DATA = os.path.join(HERE, "data")
DEFAULT_OUT = os.path.join(HERE, "out")


def download(url: str, dest: str) -> str | None:
    if os.path.exists(dest):
        return dest
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=180) as resp, open(dest + ".part", "wb") as f:
            while True:
                chunk = resp.read(1 << 20)
                if not chunk:
                    break
                f.write(chunk)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise
    os.rename(dest + ".part", dest)
    return dest


def month_range(start: dt.date, end: dt.date) -> list[str]:
    months = []
    y, m = start.year, start.month
    while (y, m) <= (end.year, end.month):
        months.append(f"{y:04d}-{m:02d}")
        m += 1
        if m == 13:
            m, y = 1, y + 1
    return months


def sql_str(value: str | None) -> str:
    if value is None:
        return "NULL"
    return "'" + value.replace("'", "''") + "'"


def write_statements(
	path: str, header: str, rows: list[str], per_statement: int, suffix: str = ""
) -> None:
	with open(path, "w") as f:
		for i in range(0, len(rows), per_statement):
			chunk = rows[i : i + per_statement]
			f.write(header + "\nVALUES\n" + ",\n".join(chunk) + suffix + ";\n")


def load_prices(datadir: str, window_start: str) -> pl.DataFrame:
    frames = []
    for name in sorted(os.listdir(datadir)):
        if not name.startswith("pricecatcher_") or not name.endswith(".parquet"):
            continue
        df = pl.read_parquet(os.path.join(datadir, name))
        frames.append(df)
        print(f"loaded {name}: {df.height} rows")
    if not frames:
        raise SystemExit("no price files downloaded")
    df = pl.concat(frames, how="vertical")
    if df.schema["date"] == pl.Date:
        df = df.with_columns(pl.col("date").dt.strftime("%Y-%m-%d"))
    else:
        df = df.with_columns(pl.col("date").cast(pl.Utf8))
    df = (
        df.with_columns(
            pl.col("premise_code").cast(pl.Utf8),
            pl.col("item_code").cast(pl.Utf8),
            pl.col("price").cast(pl.Float64),
        )
        .filter(pl.col("date") >= window_start)
        .sort(["date", "premise_code", "item_code"])
        .unique(subset=["date", "premise_code", "item_code"], keep="last")
    )
    return df


def read_csv(path: str) -> list[dict[str, str]]:
    with open(path, newline="", encoding="utf-8-sig") as f:
        return list(csv.DictReader(f))


def main() -> None:
    parser = argparse.ArgumentParser(description="Download PriceCatcher data and emit Postgres SQL")
    parser.add_argument("--days", type=int, default=90)
    parser.add_argument(
        "--keep-days",
        type=int,
        default=0,
        help="prune prices older than this many days (default: no pruning)",
    )
    parser.add_argument("--datadir", default=DEFAULT_DATA)
    parser.add_argument("--outdir", default=DEFAULT_OUT)
    args = parser.parse_args()

    os.makedirs(args.datadir, exist_ok=True)
    outdir = os.path.abspath(args.outdir)
    if os.path.exists(outdir):
        shutil.rmtree(outdir)
    os.makedirs(outdir, exist_ok=True)

    today = dt.date.today()
    window_start = today - dt.timedelta(days=args.days)
    window_start_str = window_start.isoformat()
    print(f"window: {window_start_str} .. {today.isoformat()} ({args.days} days)")

    lookup_item = download(f"{BASE_URL}/lookup_item.csv", os.path.join(args.datadir, "lookup_item.csv"))
    lookup_premise = download(
        f"{BASE_URL}/lookup_premise.csv", os.path.join(args.datadir, "lookup_premise.csv")
    )
    if lookup_item is None or lookup_premise is None:
        raise SystemExit("lookup files unavailable")

    months = month_range(window_start, today)
    for month in months:
        dest = os.path.join(args.datadir, f"pricecatcher_{month}.parquet")
        result = download(f"{BASE_URL}/pricecatcher_{month}.parquet", dest)
        print(f"{month}: {'ok' if result else 'not published yet (skipped)'}")

    shutil.copyfile(os.path.join(HERE, "schema.sql"), os.path.join(outdir, "000_schema.sql"))

    items = read_csv(lookup_item)
    item_rows = [
        f"({sql_str(r['item_code'])}, {sql_str(r['item'])}, {sql_str(r['unit'])}, "
        f"{sql_str(r['item_group'])}, {sql_str(r['item_category'])})"
        for r in items
    ]
    write_statements(
        os.path.join(outdir, "001_items.sql"),
        "INSERT INTO items (item_code, item, unit, item_group, item_category)",
        item_rows,
        LOOKUP_STATEMENT_ROWS,
        " ON CONFLICT (item_code) DO UPDATE SET item=excluded.item, unit=excluded.unit, "
        "item_group=excluded.item_group, item_category=excluded.item_category",
    )

    premises = read_csv(lookup_premise)
    premise_rows = [
        f"({sql_str(r['premise_code'])}, {sql_str(r['premise'])}, {sql_str(r['address'])}, "
        f"{sql_str(r['premise_type'])}, {sql_str(r['state'])}, {sql_str(r['district'])}, NULL, NULL, NULL)"
        for r in premises
    ]
    write_statements(
        os.path.join(outdir, "002_premises.sql"),
        "INSERT INTO premises (premise_code, premise, address, premise_type, state, district, lat, lng, location_precision)",
        premise_rows,
        LOOKUP_STATEMENT_ROWS,
        " ON CONFLICT(premise_code) DO UPDATE SET premise=excluded.premise, address=excluded.address, "
        "premise_type=excluded.premise_type, state=excluded.state, district=excluded.district",
    )

    prices = load_prices(args.datadir, window_start_str)
    file_count = 0
    with open(os.path.join(outdir, "003_prices_000.sql"), "w") as f:
        # Delete the window in day-sized statements so each transaction stays
        # short regardless of table size.
        for offset in range((today - window_start).days + 1):
            day = (window_start + dt.timedelta(days=offset)).isoformat()
            f.write(f"DELETE FROM prices WHERE date = '{day}';\n")
        f.write(f"DELETE FROM prices WHERE date > '{today.isoformat()}';\n")
        if args.keep_days > 0:
            prune_before = today - dt.timedelta(days=args.keep_days)
            month = dt.date(2022, 1, 1)
            while month < prune_before:
                next_month = dt.date(
                    month.year + (month.month // 12), month.month % 12 + 1, 1
                )
                if next_month > prune_before:
                    next_month = prune_before
                f.write(
                    f"DELETE FROM prices WHERE date >= '{month.isoformat()}' "
                    f"AND date < '{next_month.isoformat()}';\n"
                )
                month = next_month
    # Prices load via COPY (bulk), not INSERT: row-at-a-time upserts over a WAN
    # link to Supabase are orders of magnitude slower. The window delete above
    # guarantees no primary-key conflicts for the COPY.
    for i in range(0, prices.height, PRICE_ROWS_PER_FILE):
        file_count += 1
        prices[i : i + PRICE_ROWS_PER_FILE].select(
            "date", "premise_code", "item_code", "price"
        ).write_csv(
            os.path.join(outdir, f"003_prices_{file_count:03d}.tsv"),
            separator="\t",
            include_header=False,
        )
    # Newest recorded price per (premise, item): the ranking tools read this
    # snapshot instead of scanning the full history (too slow on small
    # instances). Computed here, client-side, so loading it is a tiny COPY.
    latest = (
        prices.sort("date")
        .unique(subset=["premise_code", "item_code"], keep="last")
        .select("premise_code", "item_code", "price", "date")
    )
    latest.write_csv(
        os.path.join(outdir, "020_latest_prices.tsv"),
        separator="\t",
        include_header=False,
    )
    # Daily per-item aggregates for get_price_history's default (unscoped)
    # path: aggregating one item's raw rows on small instances is too slow, so
    # the series is precomputed here and loaded as a tiny table.
    history = (
        prices.group_by("item_code", "date")
        .agg(
            pl.col("premise_code").n_unique().alias("premises"),
            pl.col("price").min().alias("min_price"),
            pl.col("price").max().alias("max_price"),
            pl.col("price").mean().alias("avg_price"),
        )
        .select("item_code", "date", "premises", "min_price", "max_price", "avg_price")
        .sort("item_code", "date")
    )
    history.write_csv(
        os.path.join(outdir, "021_history_daily.tsv"),
        separator="\t",
        include_header=False,
    )

    distinct_dates = prices.select(pl.col("date").n_unique()).item()
    active_premises = prices.select(pl.col("premise_code").n_unique()).item()
    active_items = prices.select(pl.col("item_code").n_unique()).item()
    print(
        f"prices: {prices.height} rows | dates: {distinct_dates} "
        f"({prices.height / max(distinct_dates, 1):.0f}/day) | premises active: {active_premises} | items active: {active_items}"
    )
    print(f"lookup: {len(items)} items, {len(premises)} premises")
    print(f"date range in data: {prices['date'].min()} .. {prices['date'].max()}")
    print(
        f"emitted {file_count} price files, latest snapshot ({latest.height} rows), "
        f"daily history ({history.height} rows) to {outdir}"
    )


if __name__ == "__main__":
    main()
