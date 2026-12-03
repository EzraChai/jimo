# Jimo

Jimo is a remote MCP server that helps students and families in Malaysia find the cheapest groceries and household essentials nearby, using the KPDN PriceCatcher dataset. MCP tools only; no frontend.

## Language

### Data source terms

**Premise**:
A physical retail outlet tracked by PriceCatcher, identified by `premise_code` (e.g. `A0053`), with name, type, address, state, and district.
_Avoid_: Store, shop, outlet

**Item**:
A standardized product tracked by PriceCatcher: name + unit + grade + grouping (e.g. "Bawang Besar (India) 1kg"). There is no brand or UPC level.
_Avoid_: Product, SKU, good

**Recorded Price**:
The price in RM observed by a KPDN collector for one item at one premise on one date. Not a guarantee of today's shelf price.
_Avoid_: Shelf price, current price

**Price Collection Date**:
The date a Recorded Price was observed. Governs freshness: results prefer prices collected within a freshness window and flag older ones as stale.

**Lookup File**:
A PriceCatcher reference file (`lookup_item`, `lookup_premise`) that maps codes to item or premise attributes.

### Location terms

**Location Precision**:
Whether a Premise's coordinates came from a premise-level geocode, a postcode-point approximation, or a district-centroid approximation. Results carry this so distances are honest.
_Avoid_: Accuracy, geocode quality

**Postcode Approximation**:
Coordinates of the postcode point covering a premise's address, used when the full address fails to geocode. Finer than a District Centroid, coarser than a premise-level geocode.

**District Centroid**:
Approximate coordinates computed from the average of premise coordinates in a district, used as the fallback position for ungeocodable premises.

### Search terms

**Freshness Window**:
The maximum age (in days) of Recorded Prices considered primary in ranking; default 7, max 30. Older prices appear only as stale fallback.

**Basket**:
A list of Items the user wants priced together. Ranked per-premise by total of available items plus coverage; never by multi-stop trip planning.

**Radius**:
The maximum search distance from the user's location, capped at 10 km.

**Clarification**:
A tool result of the form `{needs_clarification: true, query, candidates[]}` returned when a location string or item text matches multiple referents; the client re-calls with the chosen candidate's coordinates.
_Avoid_: Ambiguity error, best guess

**Alias Map**:
A curated static file mapping common English grocery terms to Bahasa Malaysia item names, guaranteeing essential-item matches for non-translating clients. Languages beyond English and Bahasa Malaysia are the calling AI's job to translate before invoking a tool.
