// Builds the word index (headword -> unit) from your own scanned PDF of the book.
// The index is copied from the book, so it stays on your machine: keep the output in
// local-materials/ and register it in the app. It must never be committed or published.
//
//   npm run words -- <book.pdf> <page of Unit 1> > local-materials/words.json
//   npm run words -- <book.pdf> <page of Unit 1> --raw [--units 1-4]   (prints the OCR text)
//
// Progress and the units worth checking by hand go to stderr.

import { mkdirSync, readFileSync } from 'node:fs';
import { createCanvas, type Canvas } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createWorker, PSM } from 'tesseract.js';
import { unitCount } from '../src/lib/catalog.ts';
import { detectUnits, lastPageNeeded, toRaster, unitPages, type Rect } from '../src/lib/crop-layout.ts';
import { parsePanelText, wordIndexFormat, wordIndexVersion, type WordIndex } from '../src/lib/word-index.ts';

const args = process.argv.slice(2);
const raw = args.includes('--raw');
const unitsArg = args.indexOf('--units');
const [pdfPath, firstPageArg] = args.filter(
	(arg, index) => !arg.startsWith('--') && (unitsArg === -1 || index !== unitsArg + 1)
);
const firstPage = Number(firstPageArg);
if (!pdfPath || !Number.isInteger(firstPage) || firstPage < 1) {
	console.error('usage: npm run words -- <book.pdf> <page of Unit 1> [--raw] [--units 1-4]');
	process.exit(1);
}
let [fromUnit, toUnit] = [1, unitCount];
if (unitsArg !== -1) {
	const match = /^(\d+)(?:-(\d+))?$/.exec(args[unitsArg + 1] ?? '');
	if (!match) throw new Error('--units takes a unit or a range such as 1-4');
	fromUnit = Number(match[1]);
	toUnit = Number(match[2] ?? match[1]);
}

const renderWidth = 1420; // the same resolution as the app's import
// Tried in order until the numbering checks out. The words read best at about twice the scan's
// size; the others recover rows or numbers the first one drops.
const attempts: { scale: number; psm: PSM }[] = [
	{ scale: 2, psm: PSM.SINGLE_BLOCK },
	{ scale: 3, psm: PSM.SINGLE_BLOCK },
	{ scale: 2, psm: PSM.AUTO },
	{ scale: 2, psm: PSM.SPARSE_TEXT }
];

async function renderPage(pdf: Awaited<ReturnType<typeof getDocument>['promise']>, pageNumber: number) {
	const page = await pdf.getPage(pageNumber);
	const viewport = page.getViewport({ scale: renderWidth / page.getViewport({ scale: 1 }).width });
	const canvas = createCanvas(Math.round(viewport.width), Math.round(viewport.height));
	const context = canvas.getContext('2d');
	// pdf.js accepts any canvas-like object in Node.
	await page.render({ canvas: canvas as never, canvasContext: context as never, viewport, intent: 'print' }).promise;
	page.cleanup();
	return canvas;
}

function crop(canvas: Canvas, [x, y, w, h]: Rect, ocrScale: number): Buffer {
	const width = Math.round(w * canvas.width);
	const height = Math.round(h * canvas.height);
	const out = createCanvas(width * ocrScale, height * ocrScale);
	const context = out.getContext('2d');
	context.fillStyle = '#fff';
	context.fillRect(0, 0, out.width, out.height);
	context.drawImage(
		canvas,
		Math.round(x * canvas.width),
		Math.round(y * canvas.height),
		width,
		height,
		0,
		0,
		out.width,
		out.height
	);
	return out.toBuffer('image/png');
}

const pdf = await getDocument({ data: new Uint8Array(readFileSync(pdfPath)), verbosity: 0 }).promise;
if (pdf.numPages < lastPageNeeded(firstPage)) {
	throw new Error(`Unit 1 = page ${firstPage} needs ${lastPageNeeded(firstPage)} pages; the PDF has ${pdf.numPages}.`);
}

// The English model is downloaded once and cached outside the repository.
const cachePath = 'node_modules/.cache/tesseract';
mkdirSync(cachePath, { recursive: true }); // tesseract.js silently skips caching otherwise
const worker = await createWorker('eng', undefined, { cachePath });
await worker.setParameters({ preserve_interword_spaces: '1' });

async function readPanel(canvas: Canvas, panel: Rect) {
	let best: (ReturnType<typeof parsePanelText> & { text: string }) | null = null;
	for (const { scale, psm } of attempts) {
		await worker.setParameters({ tessedit_pageseg_mode: psm });
		const { text } = (await worker.recognize(crop(canvas, panel, scale))).data;
		const parsed = { ...parsePanelText(text), text };
		const score = (r: typeof parsed) => r.problems.length * 100 - r.words.length;
		if (!best || score(parsed) < score(best)) best = parsed;
		if (!parsed.problems.length) break;
	}
	return best!;
}

const index: WordIndex = { format: wordIndexFormat, version: wordIndexVersion, units: {} };
const warnings: string[] = [];

try {
	for (let unit = fromUnit - ((fromUnit - 1) % 2); unit <= toUnit; unit += 2) {
		const { q } = unitPages(unit, firstPage);
		const canvas = await renderPage(pdf, q);
		const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
		let panels: (Rect | null)[];
		try {
			panels = detectUnits(toRaster(data as unknown as Uint8ClampedArray, canvas.width, canvas.height), 'Q').map(
				(found) => found.panel
			);
		} catch (error) {
			panels = [null, null];
			warnings.push(`Units ${unit}-${unit + 1}: layout not recognised (${(error as Error).message})`);
		}
		for (const [offset, panel] of panels.entries()) {
			const current = unit + offset;
			if (current < fromUnit || current > toUnit || !panel) continue;
			const { words, problems, text } = await readPanel(canvas, panel);
			if (raw) {
				console.log(`--- Unit ${current}\n${text}`);
				continue;
			}
			index.units[String(current)] = words;
			for (const problem of problems) warnings.push(`Unit ${current}: ${problem}`);
		}
		process.stderr.write(`\rUnit ${Math.min(unit + 1, toUnit)}/${toUnit}`);
	}
} finally {
	await worker.terminate();
	await pdf.loadingTask.destroy();
}
process.stderr.write('\n');

if (!raw) {
	console.log(JSON.stringify(index, null, '\t'));
	const total = Object.values(index.units).reduce((sum, words) => sum + words.length, 0);
	console.error(`${total} words in ${Object.keys(index.units).length} units.`);
	if (warnings.length) console.error(`Check by hand (${warnings.length}):\n${warnings.join('\n')}`);
}
