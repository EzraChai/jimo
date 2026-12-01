import { describe, expect, it } from "vitest";
import { translateQuery } from "./alias";

describe("translateQuery", () => {
	it("translates single English words", () => {
		expect(translateQuery("rice")).toBe("beras");
		expect(translateQuery("Eggs")).toBe("telur");
	});

	it("translates multi-word phrases before words", () => {
		expect(translateQuery("cooking oil")).toBe("minyak masak");
		expect(translateQuery("red onion")).toBe("bawang besar");
	});

	it("passes Bahasa Malaysia through", () => {
		expect(translateQuery("Bawang Besar")).toBe("bawang besar");
	});

	it("translates word-by-word when no phrase matches", () => {
		expect(translateQuery("cheap rice")).toBe("cheap beras");
	});
});
