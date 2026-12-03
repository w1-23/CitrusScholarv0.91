import { inflateRawSync } from "node:zlib";

const MAX_ENTRY_BYTES = 8 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 32 * 1024 * 1024;

export class PreviewLimit extends Error {}

function invalid(): never { throw new Error("Invalid workbook archive"); }

function checkExtra(bytes: Buffer, from: number, to: number): void {
  for (let cursor = from; cursor < to;) {
    if (cursor + 4 > to || bytes.readUInt16LE(cursor) === 1) invalid(); // No ZIP64 size overrides.
    cursor += 4 + bytes.readUInt16LE(cursor + 2);
    if (cursor > to) invalid();
  }
}

/** Validate the ZIP envelope and actual decompression sizes before handing it to the workbook parser. */
export function checkWorkbookArchive(bytes: Buffer): void {
  if (bytes.length < 22 || bytes.readUInt32LE(0) !== 0x04034b50) invalid();
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65557); end--) {
    if (bytes.readUInt32LE(end) === 0x06054b50 && end + 22 + bytes.readUInt16LE(end + 20) === bytes.length) break;
  }
  if (end < Math.max(0, bytes.length - 65557) || bytes.readUInt32LE(end + 4) !== 0) invalid();
  // The workbook parser takes the last signature even inside a comment.
  if (bytes.indexOf(Buffer.from("504b0506", "hex"), end + 1) !== -1) invalid();
  const count = bytes.readUInt16LE(end + 10);
  const start = bytes.readUInt32LE(end + 16);
  if (count > 1024) throw new PreviewLimit();
  if (!count || count !== bytes.readUInt16LE(end + 8) || start + bytes.readUInt32LE(end + 12) !== end) invalid();
  let total = 0;
  let cursor = start;
  const ranges: { local: number; end: number; method: number; size: number; data: number; packed: number }[] = [];
  const names = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || bytes.readUInt32LE(cursor) !== 0x02014b50) invalid();
    const method = bytes.readUInt16LE(cursor + 10);
    const flags = bytes.readUInt16LE(cursor + 8);
    const packed = bytes.readUInt32LE(cursor + 20);
    const size = bytes.readUInt32LE(cursor + 24);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const local = bytes.readUInt32LE(cursor + 42);
    const extra = cursor + 46 + nameLength;
    const endExtra = extra + bytes.readUInt16LE(cursor + 30);
    const next = endExtra + bytes.readUInt16LE(cursor + 32);
    if (!nameLength || next > end || local + 30 > start || bytes.readUInt32LE(local) !== 0x04034b50 || bytes.readUInt16LE(cursor + 34) !== 0) invalid();
    checkExtra(bytes, extra, endExtra);
    const name = bytes.subarray(cursor + 46, extra);
    const key = name.toString("utf8").toLowerCase();
    if (names.has(key) || flags & 0x2041 || (method !== 0 && method !== 8)) invalid();
    names.add(key);
    const localFlags = bytes.readUInt16LE(local + 6);
    const localNameLength = bytes.readUInt16LE(local + 26);
    const localExtra = local + 30 + localNameLength;
    const data = localExtra + bytes.readUInt16LE(local + 28);
    if (data + packed > start || localFlags !== flags || bytes.readUInt16LE(local + 8) !== method || !name.equals(bytes.subarray(local + 30, local + 30 + localNameLength))) invalid();
    checkExtra(bytes, localExtra, data);
    const localPacked = bytes.readUInt32LE(local + 18);
    const localSize = bytes.readUInt32LE(local + 22);
    let extent = data + packed;
    if (flags & 8) {
      if ((localPacked !== 0 && localPacked !== packed) || (localSize !== 0 && localSize !== size) || extent + 12 > start) invalid();
      if (bytes.readUInt32LE(extent) === 0x08074b50) extent += 4;
      if (extent + 12 > start || bytes.readUInt32LE(extent + 4) !== packed || bytes.readUInt32LE(extent + 8) !== size) invalid();
      extent += 12;
    } else if (localPacked !== packed || localSize !== size) invalid();
    total += size;
    if (size > MAX_ENTRY_BYTES || total > MAX_EXPANDED_BYTES) throw new PreviewLimit();
    if (method === 0 && packed !== size) invalid();
    ranges.push({ local, end: extent, method, size, data, packed });
    cursor = next;
  }
  if (cursor !== end || !names.has("[content_types].xml")) invalid();
  ranges.sort((a, b) => a.local - b.local);
  for (let i = 1; i < ranges.length; i++) if (ranges[i - 1].end > ranges[i].local) invalid();
  for (const { method, data, size, packed } of ranges) {
    if (method === 0) continue;
    try {
      const result = inflateRawSync(bytes.subarray(data, data + packed), { maxOutputLength: Math.max(1, size), info: true }) as unknown as {
        buffer: Buffer; engine: { bytesWritten: number };
      };
      if (result.buffer.length !== size || result.engine.bytesWritten !== packed) invalid();
    } catch { invalid(); }
  }
}
