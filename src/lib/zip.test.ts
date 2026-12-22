import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readUnitImages } from './unit-zip.ts';
import { createZip, readZip } from './zip.ts';

const text = 'abc'.repeat(1000);

function inTemporaryDirectory(run: (directory: string) => Promise<void>) {
	const directory = mkdtempSync(join(tmpdir(), 'zip-test-'));
	return run(directory).finally(() => rmSync(directory, { recursive: true }));
}

test('a written ZIP is read back', async () => {
	const zip = await createZip([new File([text], 'unit001_Q_text.jpg'), new File(['x'], 'unit001_Q_panel.jpg')]);
	const files = await readUnitImages(zip);
	assert.deepEqual(files.map((file) => file.name), ['unit001_Q_text.jpg', 'unit001_Q_panel.jpg']);
	assert.equal(await files[0].text(), text);
	assert.equal(await files[1].text(), 'x');
});

test('a written ZIP passes the integrity check of unzip', () =>
	inTemporaryDirectory(async (directory) => {
		const path = join(directory, 'a.zip');
		const zip = await createZip([new File([text], 'unit001_Q_text.jpg')]);
		writeFileSync(path, new Uint8Array(await zip.arrayBuffer()));
		assert.match(execFileSync('unzip', ['-t', path], { encoding: 'utf8' }), /No errors detected/);
	}));

test('a re-zipped folder with compressed entries is read', () =>
	inTemporaryDirectory(async (directory) => {
		mkdirSync(join(directory, 'units'));
		writeFileSync(join(directory, 'units/unit002_A_text.jpg'), text);
		writeFileSync(join(directory, 'units/._unit002_A_text.jpg'), 'metadata');
		execFileSync('zip', ['-qr', 'a.zip', 'units'], { cwd: directory });
		const files = await readUnitImages(new Blob([readFileSync(join(directory, 'a.zip'))]));
		assert.deepEqual(files.map((file) => file.name), ['unit002_A_text.jpg']);
		assert.equal(await files[0].text(), text);
	}));

test('files that are not usable ZIPs are rejected', async () => {
	await assert.rejects(readZip(new Blob(['not a zip'])), /ZIPファイルとして/);
	const zip = await createZip([new File([text], 'unit001_Q_text.jpg')]);
	await assert.rejects(readZip(zip.slice(0, 500)), /ZIPファイルとして/);
	await assert.rejects(readUnitImages(await createZip([new File(['x'], 'photo.jpg')])), /見つかりません/);
	await assert.rejects(readUnitImages(await createZip([new File(['x'], 'unit001_Q.jpg')])), /以前の形式/);
});
