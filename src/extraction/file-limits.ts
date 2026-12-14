import * as fs from "node:fs";
import * as fsp from "node:fs/promises";

/**
 * Maximum source file size parsed into the code graph (4 MiB).
 * Replaces the previous silent 256 KiB preview truncation with an explicit ceiling
 * that indexes full large modules while skipping huge vendored/binary artifacts.
 */
export const MAX_SOURCE_FILE_SIZE_BYTES = 4 * 1024 * 1024;

export function oversizeStamp(size: number): string {
  return `devloop:oversize:${size}`;
}

export function indexedHashInput(size: number, content: () => string): string {
  return size > MAX_SOURCE_FILE_SIZE_BYTES ? oversizeStamp(size) : content();
}

export interface BoundedSource {
  stats: fs.Stats;
  bytes: Buffer | null;
}

const READ_CHUNK_BYTES = 64 * 1024;
const MPEG_TS_PACKET_SIZE = 188;
const MPEG_TS_SYNC_BYTE = 0x47;
const MPEG_TS_MIN_PACKETS = 16;
const MPEG_TS_MIN_CONTROL_SHARE = 1 / 64;

function assertRegularFile(stats: fs.Stats): void {
  if (!stats.isFile()) {
    throw new Error("Source path is not a regular file");
  }
}

export function isMpegTransportStream(head: Uint8Array): boolean {
  const lastSync = MPEG_TS_PACKET_SIZE * (MPEG_TS_MIN_PACKETS - 1);
  if (head.length <= lastSync) return false;
  for (let off = 0; off <= lastSync; off += MPEG_TS_PACKET_SIZE) {
    if (head[off] !== MPEG_TS_SYNC_BYTE) return false;
  }
  let control = 0;
  for (let i = 0; i < head.length; i++) {
    const b = head[i]!;
    if (b < 0x20 && (b < 0x09 || b > 0x0d)) control += 1;
  }
  return control >= head.length * MPEG_TS_MIN_CONTROL_SHARE;
}

export function isMpegTsBytes(filePath: string, bytes: Uint8Array): boolean {
  if (!filePath.toLowerCase().endsWith(".ts")) return false;
  return isMpegTransportStream(bytes);
}

export async function readBoundedSource(file: string): Promise<BoundedSource> {
  const initial = await fsp.stat(file);
  assertRegularFile(initial);
  if (initial.size > MAX_SOURCE_FILE_SIZE_BYTES) {
    return { stats: initial, bytes: null };
  }
  const handle = await fsp.open(file, "r");
  try {
    let stats = await handle.stat();
    assertRegularFile(stats);
    if (stats.size > MAX_SOURCE_FILE_SIZE_BYTES) {
      return { stats, bytes: null };
    }
    const chunks: Buffer[] = [];
    let size = 0;
    while (size <= MAX_SOURCE_FILE_SIZE_BYTES) {
      const chunk = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, MAX_SOURCE_FILE_SIZE_BYTES + 1 - size));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, size);
      if (!bytesRead) break;
      chunks.push(chunk.subarray(0, bytesRead));
      size += bytesRead;
    }
    stats = await handle.stat();
    if (size > MAX_SOURCE_FILE_SIZE_BYTES || stats.size > MAX_SOURCE_FILE_SIZE_BYTES) {
      return { stats, bytes: null };
    }
    return { stats, bytes: Buffer.concat(chunks, size) };
  } finally {
    await handle.close();
  }
}

export function readBoundedSourceSync(file: string): BoundedSource {
  const initial = fs.statSync(file);
  assertRegularFile(initial);
  if (initial.size > MAX_SOURCE_FILE_SIZE_BYTES) {
    return { stats: initial, bytes: null };
  }
  const fd = fs.openSync(file, "r");
  try {
    let stats = fs.fstatSync(fd);
    assertRegularFile(stats);
    if (stats.size > MAX_SOURCE_FILE_SIZE_BYTES) {
      return { stats, bytes: null };
    }
    const chunks: Buffer[] = [];
    let size = 0;
    while (size <= MAX_SOURCE_FILE_SIZE_BYTES) {
      const chunk = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, MAX_SOURCE_FILE_SIZE_BYTES + 1 - size));
      const bytesRead = fs.readSync(fd, chunk, 0, chunk.length, size);
      if (!bytesRead) break;
      chunks.push(chunk.subarray(0, bytesRead));
      size += bytesRead;
    }
    stats = fs.fstatSync(fd);
    if (size > MAX_SOURCE_FILE_SIZE_BYTES || stats.size > MAX_SOURCE_FILE_SIZE_BYTES) {
      return { stats, bytes: null };
    }
    return { stats, bytes: Buffer.concat(chunks, size) };
  } finally {
    fs.closeSync(fd);
  }
}

export function readRegularFileSync(file: string, encoding: BufferEncoding = "utf8"): string {
  const fd = fs.openSync(file, fs.constants.O_RDONLY);
  try {
    const stats = fs.fstatSync(fd);
    assertRegularFile(stats);
    return fs.readFileSync(fd, encoding);
  } finally {
    fs.closeSync(fd);
  }
}
