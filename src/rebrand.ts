const REBRANDS: [RegExp, string][] = [
	[/\bJUSCO\b/i, "listed as JUSCO; now AEON"],
	[/\bTESCO\b/i, "listed as TESCO; now Lotus's"],
	[/\bCARREFOUR\b/i, "listed as CARREFOUR; now AEON Big"],
];

export function rebrandNote(premiseName: string): string | null {
	for (const [pattern, note] of REBRANDS) {
		if (pattern.test(premiseName)) {
			return note;
		}
	}
	return null;
}
