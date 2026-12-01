const EN_TO_BM: Record<string, string> = {
	rice: "beras",
	eggs: "telur",
	egg: "telur",
	chicken: "ayam",
	"chicken egg": "telur",
	onion: "bawang",
	onions: "bawang",
	"red onion": "bawang besar",
	garlic: "bawang putih",
	"cooking oil": "minyak masak",
	oil: "minyak masak",
	flour: "tepung",
	"wheat flour": "tepung gandum",
	sugar: "gula",
	"white sugar": "gula putih",
	salt: "garam",
	milk: "susu",
	bread: "roti",
	potato: "kentang",
	potatoes: "kentang",
	tomato: "tomato",
	tomatoes: "tomato",
	fish: "ikan",
	"red fish": "ikan merah",
	beef: "daging lembu",
	mutton: "daging kambing",
	noodles: "mee",
	"egg noodles": "mee",
	vermicelli: "bihun",
	anchovies: "ikan bilis",
	anchovy: "ikan bilis",
	"chilli": "cili",
	chili: "cili",
	"chilli sauce": "sos cili",
	carrot: "lobak merah",
	cabbage: "kobis",
	"water spinach": "kangkung",
	banana: "pisang",
	apple: "epal",
	orange: "oren",
	watermelon: "tembikai",
	papaya: "betik",
	pineapple: "nanas",
	coffee: "kopi",
	"coffee powder": "serbuk kopi",
	tea: "teh",
	margarine: "margarin",
	butter: "mentega",
	lentils: "dhal",
	dhal: "dhal",
	"sweet potato": "keledek",
	yam: "ubi",
	tapioca: "ubi kayu",
	"coconut milk": "santan",
};

export function translateQuery(input: string): string {
	const trimmed = input.trim().toLowerCase();
	if (EN_TO_BM[trimmed]) {
		return EN_TO_BM[trimmed];
	}
	return trimmed
		.split(/\s+/)
		.map((word) => EN_TO_BM[word] ?? word)
		.join(" ");
}
