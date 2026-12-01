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
	lat REAL,
	lng REAL,
	location_precision TEXT
);

CREATE TABLE IF NOT EXISTS prices (
	date TEXT NOT NULL,
	premise_code TEXT NOT NULL,
	item_code TEXT NOT NULL,
	price REAL NOT NULL,
	PRIMARY KEY (date, premise_code, item_code)
);

CREATE INDEX IF NOT EXISTS idx_prices_item_date ON prices (item_code, date);
CREATE INDEX IF NOT EXISTS idx_prices_premise_date ON prices (premise_code, date);

CREATE TABLE IF NOT EXISTS districts (
	district TEXT NOT NULL,
	state TEXT NOT NULL,
	lat REAL NOT NULL,
	lng REAL NOT NULL,
	premise_count INTEGER NOT NULL,
	PRIMARY KEY (district, state)
);

CREATE TABLE IF NOT EXISTS geocode_cache (
	query TEXT PRIMARY KEY,
	label TEXT,
	lat REAL,
	lng REAL
);
