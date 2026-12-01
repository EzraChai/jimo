import { describe, expect, it } from "vitest";
import { boundingBox, googleMapsUrl, haversineKm } from "./geo";

describe("haversineKm", () => {
	it("returns zero for identical points", () => {
		expect(haversineKm(3.1283, 101.6781, 3.1283, 101.6781)).toBe(0);
	});

	it("computes a known distance (KL to Putrajaya ≈ 25km)", () => {
		const d = haversineKm(3.139, 101.6869, 2.9264, 101.6964);
		expect(d).toBeGreaterThan(22);
		expect(d).toBeLessThan(28);
	});
});

describe("boundingBox", () => {
	it("produces a box containing the origin", () => {
		const box = boundingBox(3.1283, 101.6781, 10);
		expect(box.minLat).toBeLessThan(3.1283);
		expect(box.maxLat).toBeGreaterThan(3.1283);
		expect(box.minLng).toBeLessThan(101.6781);
		expect(box.maxLng).toBeGreaterThan(101.6781);
	});

	it("spans about 2 * radius / 111 degrees of latitude", () => {
		const box = boundingBox(0, 0, 11.1);
		expect(box.maxLat - box.minLat).toBeCloseTo(0.2, 1);
	});
});

describe("googleMapsUrl", () => {
	it("embeds the destination coordinates", () => {
		expect(googleMapsUrl(3.1283, 101.6781)).toBe(
			"https://www.google.com/maps/dir/?api=1&destination=3.1283,101.6781",
		);
	});
});
