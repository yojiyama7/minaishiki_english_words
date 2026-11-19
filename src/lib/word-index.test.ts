import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePanelText, parseWordIndex, searchWords, wordCount } from './word-index.ts';

// Synthetic OCR output in the shape tesseract produces (not text from the book).
const ocr = `@ CHECK YOUR VOCABULARY BD

1. [] apple         2. [1 banana          3. [] cherry
4. [A grape          5. [J lemon            6. [|] mango
7.0 melon          8. [Ll orange       9. 7 peach
10. [J take part in  11. [Jplum  12. [f'kiwi
13. L¥lime  14. ZTpear  15. []fig  16. [] the North Sea`;

test('parsePanelText drops the header and misread checkboxes', () => {
	const { words, problems } = parsePanelText(ocr);
	assert.deepEqual(words, [
		'apple', 'banana', 'cherry', 'grape', 'lemon', 'mango', 'melon', 'orange', 'peach',
		'take part in', 'plum', 'kiwi', 'lime', 'pear', 'fig', 'the North Sea'
	]);
	assert.deepEqual(problems, []);
});

test('parsePanelText reads "i." as the first number and keeps inner apostrophes', () => {
	assert.deepEqual(parsePanelText("i. [J] apple 2. [] o'clock").words, ['apple', "o'clock"]);
});

test('parsePanelText reports gaps and odd words', () => {
	const { problems } = parsePanelText('1. [] apple 3. [] bAnana 4. [] c 5. [] d 6. [] e 7. [] f');
	assert.ok(problems.some((p) => p.includes('expected number 2')));
	assert.ok(problems.some((p) => p.includes('bAnana')));
});

const index = parseWordIndex({
	format: 'minaishiki-words',
	version: 1,
	units: { '3': ['insight', 'sight'], '1': ['insightful', ' '], '2': ['take sight of', 'nightly'] }
});

test('parseWordIndex validates and drops blank words', () => {
	assert.equal(wordCount(index), 5);
	assert.throws(() => parseWordIndex({ format: 'other', version: 1, units: {} }), /format/);
	assert.throws(() => parseWordIndex({ format: 'minaishiki-words', version: 1, units: { '999': ['x'] } }), /範囲外/);
	assert.throws(() => parseWordIndex({ format: 'minaishiki-words', version: 1, units: { '1': [1] } }), /文字列/);
	assert.throws(() => parseWordIndex(null), /JSON/);
});

test('searchWords ranks exact, prefix, word-start, then other matches', () => {
	assert.deepEqual(searchWords(index, 'Sight'), [
		{ word: 'sight', unit: 3 },
		{ word: 'take sight of', unit: 2 },
		{ word: 'insightful', unit: 1 },
		{ word: 'insight', unit: 3 }
	]);
	assert.deepEqual(searchWords(index, 'ins', 1), [{ word: 'insightful', unit: 1 }]);
	assert.deepEqual(searchWords(index, '  '), []);
});
