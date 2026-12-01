import { describe, expect, it } from "vitest";
import { rebrandNote } from "./rebrand";

describe("rebrandNote", () => {
	it("flags old TESCO names", () => {
		expect(rebrandNote("TESCO EXTRA CHERAS")).toBe("listed as TESCO; now Lotus's");
	});

	it("flags old JUSCO names", () => {
		expect(rebrandNote("JUSCO AYER KEROH")).toBe("listed as JUSCO; now AEON");
	});

	it("returns null for current names", () => {
		expect(rebrandNote("ECONSAVE CASH AND CARRY")).toBeNull();
		expect(rebrandNote("AEON BIG MID VALLEY")).toBeNull();
	});
});
