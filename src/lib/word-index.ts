// The word index maps each unit to the headwords of its CHECK YOUR VOCABULARY box.
// It is built locally from the reader's own scan (scripts/build-word-index.ts) and registered
// in the app by the reader; it is never shipped with the site.

import { isUnit } from './catalog.ts';

export const wordIndexFormat = 'minaishiki-words';
export const wordIndexVersion = 1;

export type WordIndex = {
	format: typeof wordIndexFormat;
	version: typeof wordIndexVersion;
	units: Record<string, string[]>;
};

export type WordMatch = { word: string; unit: number };

/** Validates a parsed JSON file as a word index. */
export function parseWordIndex(json: unknown): WordIndex {
	const fail = (reason: string): never => {
		throw new Error(`単語データの形式が正しくありません（${reason}）。`);
	};
	if (typeof json !== 'object' || json === null) fail('JSONオブジェクトではありません');
	const value = json as Record<string, unknown>;
	if (value.format !== wordIndexFormat) fail(`format が "${wordIndexFormat}" ではありません`);
	if (value.version !== wordIndexVersion) fail(`version ${String(value.version)} には対応していません`);
	if (typeof value.units !== 'object' || value.units === null || Array.isArray(value.units)) fail('units がありません');
	const units: Record<string, string[]> = {};
	for (const [key, words] of Object.entries(value.units as Record<string, unknown>)) {
		if (!/^\d+$/.test(key) || !isUnit(Number(key))) fail(`Unit番号 "${key}" が範囲外です`);
		if (!Array.isArray(words) || !words.every((word) => typeof word === 'string')) {
			fail(`Unit ${key} の単語が文字列の配列ではありません`);
		}
		const cleaned = (words as string[]).map((word) => word.trim()).filter(Boolean);
		if (cleaned.length) units[String(Number(key))] = cleaned;
	}
	if (!Object.keys(units).length) fail('単語が1つもありません');
	return { format: wordIndexFormat, version: wordIndexVersion, units };
}

export function wordCount(index: WordIndex): number {
	return Object.values(index.units).reduce((sum, words) => sum + words.length, 0);
}

const normalize = (text: string) => text.toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim();

/**
 * Words containing the query, best first: exact matches, then words starting with it (or with
 * a word of a phrase starting with it), then any other occurrence; ties in unit order.
 */
export function searchWords(index: WordIndex, query: string, limit = 30): WordMatch[] {
	const needle = normalize(query);
	if (!needle) return [];
	const ranked: { match: WordMatch; rank: number }[] = [];
	for (const [key, words] of Object.entries(index.units)) {
		for (const word of words) {
			const hay = normalize(word);
			const at = hay.indexOf(needle);
			if (at === -1) continue;
			const rank = hay === needle ? 0 : at === 0 ? 1 : hay[at - 1] === ' ' ? 2 : 3;
			ranked.push({ match: { word, unit: Number(key) }, rank });
		}
	}
	ranked.sort((a, b) => a.rank - b.rank || a.match.unit - b.match.unit || a.match.word.localeCompare(b.match.word));
	return ranked.slice(0, limit).map(({ match }) => match);
}

/** A misread checkbox: "[]", "[1", "[|]", "[A", "[Ll", "7", "0", "口"… */
function isCheckbox(token: string): boolean {
	return /[\[\]|{}()口□]/.test(token) || !/[a-z]/.test(token) || /^[A-Z][a-z]?$/.test(token);
}

/**
 * Splits the OCR text of a CHECK YOUR VOCABULARY box ("1. □ literature  2. □ language …") into
 * its headwords, with notes on anything that looks wrong.
 */
export function parsePanelText(text: string): { words: string[]; problems: string[] } {
	const body = text
		.split('\n')
		.filter((line) => !/VOCABULARY/i.test(line))
		.join(' ');
	const entries: { number: number; word: string }[] = [];
	// "i." and "l." are a misread "1.".
	const marker = /(?:^|\s)(\d{1,2}|[iIl])\s?[.,]/g;
	const found = [...body.matchAll(marker)];
	for (const [i, match] of found.entries()) {
		const end = found[i + 1]?.index ?? body.length;
		const tokens = body.slice(match.index + match[0].length, end).trim().split(/\s+/).filter(Boolean);
		for (let dropped = 0; dropped < 2 && tokens.length > 1 && isCheckbox(tokens[0]); dropped++) tokens.shift();
		if (tokens.length) {
			// A checkbox read together with the word: "[Jprospect", "[f'vulgar", "L¥precious", "ZThypocrisy".
			tokens[0] = tokens[0].replace(/^(?=[^a-z])(?:[^A-Za-z]*[A-Za-z]?[^A-Za-z]+|[^A-Za-z]+[A-Z]|[A-Z]{2})(?=[a-z]{2})/, '');
		}
		const word = tokens.join(' ').replace(/^[^A-Za-z~]+|[^A-Za-z~.)]+$/g, '');
		entries.push({ number: /\d/.test(match[1]) ? Number(match[1]) : 1, word });
	}

	const problems: string[] = [];
	if (!entries.length) problems.push('no numbered words found');
	entries.forEach(({ number, word }, i) => {
		if (number !== i + 1) problems.push(`expected number ${i + 1}, read ${number} ("${word}")`);
		if (!word) problems.push(`number ${number} has no word`);
		else if (/[^A-Za-z' ~\-.()/]/.test(word) || /[a-z][A-Z]/.test(word)) {
			problems.push(`number ${number} looks misread: "${word}"`);
		}
	});
	if (entries.length && (entries.length < 6 || entries.length > 16)) problems.push(`${entries.length} words`);
	return { words: entries.map(({ word }) => word).filter(Boolean), problems };
}
