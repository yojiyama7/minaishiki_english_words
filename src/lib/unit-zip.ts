import { isLegacyImage, parseImageFilename } from './catalog.ts';
import { readZip } from './zip.ts';

export const unitZipFilename = 'minaishiki-units.zip';

/** Reads the unit images of a ZIP. Folders inside the ZIP and any other files are ignored. */
export async function readUnitImages(zip: Blob): Promise<File[]> {
	const images = new Map<string, () => Promise<Blob>>();
	let legacy = false;
	for (const { path, read } of await readZip(zip)) {
		const name = path.split('/').at(-1)!;
		if (parseImageFilename(name)) images.set(name, read);
		else legacy ||= isLegacyImage(name);
	}
	if (!images.size) {
		throw new Error(
			legacy
				? '以前の形式（unit001_Q.jpg など、切り出し前の画像）のZIPです。「PDFから切り出してZIPを作る」で作ったZIPを選択してください。'
				: 'ZIPの中に切り出した画像（unit001_Q_text.jpg など）が見つかりませんでした。'
		);
	}
	const files: File[] = [];
	for (const [name, read] of images) files.push(new File([await read()], name, { type: 'image/jpeg' }));
	return files;
}
