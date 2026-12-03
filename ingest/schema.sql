CREATE TABLE IF NOT EXISTS items (
	item_code TEXT PRIMARY KEY,
	item TEXT NOT NULL,
	unit TEXT,
	item_group TEXT,
	item_category TEXT
);

CREATE TABLE IF NOT EXISTS premises (
	premise_code TEXT PRIMARY KEY,
	premise TEXT NOT NULL,
	address TEXT,
	premise_type TEXT,
	state TEXT,
	district TEXT,
	lat DOUBLE PRECISION,
	lng DOUBLE PRECISION,
	location_precision TEXT
);

CREATE TABLE IF NOT EXISTS prices (
	date TEXT NOT NULL,
	premise_code TEXT NOT NULL,
	item_code TEXT NOT NULL,
	price DOUBLE PRECISION NOT NULL,
	PRIMARY KEY (date, premise_code, item_code)
);

CREATE INDEX IF NOT EXISTS idx_prices_item_date ON prices (item_code, date);
CREATE INDEX IF NOT EXISTS idx_prices_premise_date ON prices (premise_code, date);

-- Newest recorded price per (premise, item): the ranking tools never need the
-- full history, and reading it fresh from prices is too slow on small
-- instances. Reloaded from ingest/out/020_latest_prices.tsv (built client-side
-- by the ingest pipeline) by scripts/import.mjs after each price load.
CREATE TABLE IF NOT EXISTS latest_prices (
	premise_code TEXT NOT NULL,
	item_code TEXT NOT NULL,
	price DOUBLE PRECISION NOT NULL,
	date TEXT NOT NULL,
	PRIMARY KEY (premise_code, item_code)
);

CREATE INDEX IF NOT EXISTS idx_latest_prices_item ON latest_prices (item_code);

-- Daily per-item aggregates backing get_price_history's default (unscoped)
-- path; scoped (district/premise) queries read raw prices. Reloaded from
-- ingest/out/021_history_daily.tsv by scripts/import.mjs.
CREATE TABLE IF NOT EXISTS price_history_daily (
	item_code TEXT NOT NULL,
	date TEXT NOT NULL,
	premises INTEGER NOT NULL,
	min_price DOUBLE PRECISION NOT NULL,
	max_price DOUBLE PRECISION NOT NULL,
	avg_price DOUBLE PRECISION NOT NULL,
	PRIMARY KEY (item_code, date)
);

CREATE TABLE IF NOT EXISTS districts (
	district TEXT NOT NULL,
	state TEXT NOT NULL,
	lat DOUBLE PRECISION NOT NULL,
	lng DOUBLE PRECISION NOT NULL,
	premise_count INTEGER NOT NULL,
	PRIMARY KEY (district, state)
);

CREATE TABLE IF NOT EXISTS geocode_cache (
	query TEXT PRIMARY KEY,
	label TEXT,
	lat DOUBLE PRECISION,
	lng DOUBLE PRECISION
);
