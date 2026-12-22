// A minimal ZIP writer and reader for the unit images. JPEGs do not compress, so they are written
// uncompressed; the reader also accepts deflated entries because the archive may have been re-zipped.
// Entries are slices of blobs, so the images are never all held in memory.

const localSignature = 0x04034b50;
const centralSignature = 0x02014b50;
const endSignature = 0x06054b50;
const endSize = 22;
const utf8Flag = 0x0800;

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
	for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
	return value;
});

function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
	return (crc ^ 0xffffffff) >>> 0;
}

export async function createZip(files: readonly File[]): Promise<Blob> {
	const body: BlobPart[] = [];
	const directory: BlobPart[] = [];
	let offset = 0;
	let directorySize = 0;
	for (const file of files) {
		const name = new TextEncoder().encode(file.name);
		// The fields shared by the local header and the central directory, from "version needed" on.
		const fields = new DataView(new ArrayBuffer(26));
		fields.setUint16(0, 20, true);
		fields.setUint16(2, utf8Flag, true);
		fields.setUint16(8, (1 << 5) | 1, true); // 1980-01-01, the earliest ZIP date
		fields.setUint32(10, crc32(new Uint8Array(await file.arrayBuffer())), true);
		fields.setUint32(14, file.size, true);
		fields.setUint32(18, file.size, true);
		fields.setUint16(22, name.length, true);

		const local = new DataView(new ArrayBuffer(4));
		local.setUint32(0, localSignature, true);
		body.push(local, fields, name, file);

		const centralStart = new DataView(new ArrayBuffer(6));
		centralStart.setUint32(0, centralSignature, true);
		centralStart.setUint16(4, 20, true);
		const centralEnd = new DataView(new ArrayBuffer(14));
		centralEnd.setUint32(10, offset, true);
		directory.push(centralStart, fields, centralEnd, name);

		offset += 30 + name.length + file.size;
		directorySize += 46 + name.length;
	}
	const end = new DataView(new ArrayBuffer(endSize));
	end.setUint32(0, endSignature, true);
	end.setUint16(8, files.length, true);
	end.setUint16(10, files.length, true);
	end.setUint32(12, directorySize, true);
	end.setUint32(16, offset, true);
	return new Blob([...body, ...directory, end], { type: 'application/zip' });
}

export type ZipEntry = { path: string; read: () => Promise<Blob> };

const viewOf = async (blob: Blob) => new DataView(await blob.arrayBuffer());

export async function readZip(zip: Blob): Promise<ZipEntry[]> {
	// The end record is last, followed only by a comment of up to 65535 bytes.
	const tail = await viewOf(zip.slice(Math.max(0, zip.size - endSize - 0xffff)));
	let end = tail.byteLength - endSize;
	while (end >= 0 && tail.getUint32(end, true) !== endSignature) end--;
	if (end < 0) throw new Error('ZIPファイルとして読み取れませんでした。');
	const count = tail.getUint16(end + 10, true);
	const directorySize = tail.getUint32(end + 12, true);
	const directoryOffset = tail.getUint32(end + 16, true);
	if (directoryOffset + directorySize > zip.size) throw new Error('ZIPファイルが壊れているか、対応していない形式です。');

	const directory = await viewOf(zip.slice(directoryOffset, directoryOffset + directorySize));
	const entries: ZipEntry[] = [];
	for (let index = 0, at = 0; index < count; index++) {
		if (at + 46 > directory.byteLength || directory.getUint32(at, true) !== centralSignature) {
			throw new Error('ZIPファイルが壊れています。');
		}
		const flags = directory.getUint16(at + 8, true);
		const method = directory.getUint16(at + 10, true);
		const size = directory.getUint32(at + 20, true);
		const nameLength = directory.getUint16(at + 28, true);
		const offset = directory.getUint32(at + 42, true);
		const path = new TextDecoder().decode(new Uint8Array(directory.buffer, at + 46, nameLength));
		at += 46 + nameLength + directory.getUint16(at + 30, true) + directory.getUint16(at + 32, true);

		entries.push({
			path,
			read: async () => {
				if (flags & 1) throw new Error('パスワード付きのZIPには対応していません。');
				if (method !== 0 && method !== 8) throw new Error(`対応していない圧縮形式です: ${path}`);
				// The local header has its own extra field, whose length can differ from the directory's.
				const local = await viewOf(zip.slice(offset, offset + 30));
				if (local.byteLength < 30 || local.getUint32(0, true) !== localSignature) {
					throw new Error('ZIPファイルが壊れています。');
				}
				const start = offset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
				const data = zip.slice(start, start + size);
				if (method === 0) return data;
				return new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
			}
		});
	}
	return entries;
}
