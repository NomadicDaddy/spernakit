import {
	createReadStream,
	createWriteStream,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

/**
 * Exported so the guard's regression test asserts against the bound this module enforces rather
 * than a copy of it. A restated limit only agrees until one side moves: raising the ratio here
 * would otherwise leave the test pinning the old number and still passing.
 */
export const MAX_DECOMPRESSED_SIZE = 1024 * 1024 * 1024;
export const MAX_COMPRESSION_RATIO = 100;

/**
 * The most bytes a restore will decompress from an archive of this size. Restore enforces it, and
 * the writer checks against it, so every archive the writer produces can be restored.
 *
 * @param compressedSize - The gzip archive's size in bytes
 * @returns The smaller of the absolute ceiling and the ratio bound
 */
function restoreLimit(compressedSize: number): number {
	return Math.min(MAX_DECOMPRESSED_SIZE, compressedSize * MAX_COMPRESSION_RATIO);
}

/**
 * Gzip a backup snapshot so that restore will accept it. A mostly-empty SQLite file compresses far
 * past the restore's ratio bound at the default level, so the writer falls back to level 0 (stored
 * blocks, about 1:1) when the default output would be rejected.
 *
 * @param inputPath - The raw snapshot
 * @param outputPath - Where to write the gzip archive
 * @throws When the snapshot is larger than any restore will decompress, before reading it
 */
function compressBackupFile(inputPath: string, outputPath: string): void {
	const sourceSize = statSync(inputPath).size;
	if (sourceSize > MAX_DECOMPRESSED_SIZE) {
		throw new Error(
			`Backup snapshot is ${sourceSize} bytes, above the ${MAX_DECOMPRESSED_SIZE}-byte limit ` +
				`a restore will decompress. Turn off backup compression for this database.`,
		);
	}

	const data = readFileSync(inputPath);
	const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
	let compressed = Bun.gzipSync(bytes);
	if (sourceSize > restoreLimit(compressed.byteLength)) {
		compressed = Bun.gzipSync(bytes, { level: 0 });
	}
	if (sourceSize > restoreLimit(compressed.byteLength)) {
		throw new Error('Backup archive would exceed the restore decompression limit');
	}
	writeFileSync(outputPath, compressed);
}

async function decompressBackupFile(inputPath: string, outputPath: string): Promise<void> {
	const sizeLimit = restoreLimit(statSync(inputPath).size);

	let bytesWritten = 0;
	const sizeGuard = new Transform({
		transform(chunk: Buffer, _encoding, callback) {
			bytesWritten += chunk.length;
			if (bytesWritten > sizeLimit) {
				callback(
					new Error(
						`Decompression aborted: output exceeds safe limit ` +
							`(${sizeLimit} bytes, ratio ${MAX_COMPRESSION_RATIO}:1)`,
					),
				);
				return;
			}
			callback(null, chunk);
		},
	});

	try {
		await pipeline(
			createReadStream(inputPath),
			createGunzip(),
			sizeGuard,
			createWriteStream(outputPath),
		);
	} catch (err) {
		// The guard aborts mid-stream, so the bytes that passed it are already in outputPath. Remove
		// that partial file here, best effort, and rethrow the original error. The restore caller
		// passes a path inside its owner-only staging directory and disposes of that whole directory
		// when the job ends, which is the outer cleanup.
		try {
			rmSync(outputPath, { force: true });
		} catch {
			// Best effort: the partial output is unusable either way, and the decompression failure
			// below is the error the caller needs to see.
		}
		throw err;
	}
}

export { compressBackupFile, decompressBackupFile, restoreLimit };
