// A skill, agent folder or file travels as one compressed file, so a half-downloaded
// folder can never be applied.
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { openBuffer, sealBuffer } from './crypto.mjs';
import { MAX_ENTRY_BYTES, MAX_ENTRY_FILES, dropLink, entryHash, listFiles } from './util.mjs';

export const MAX_PACKED = 2 * MAX_ENTRY_BYTES; // base64 and names included
// Names accepted by every system.
const SEGMENT_OK = /^(?!(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$))[^\\/:*?"<>|\x00-\x1f]*[^\\/:*?"<>|\x00-\x1f. ]$/i;
export const safeRelative = (rel) =>
  typeof rel === 'string' && rel.split('/').every((s) => SEGMENT_OK.test(s));

function readOne(p) {
  const data = fs.readFileSync(p);
  const exec = process.platform === 'win32' ? data.subarray(0, 2).toString() === '#!' : (fs.statSync(p).mode & 0o100) !== 0;
  return { data: data.toString('base64'), exec };
}

export function writePack(key, src, dst) {
  const isDir = fs.statSync(src).isDirectory();
  const files = isDir ? Object.fromEntries(listFiles(src).map((rel) => [rel, readOne(path.join(src, rel))])) : { '': readOne(src) };
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  dropLink(dst);
  fs.writeFileSync(dst, sealBuffer(key, gzipSync(JSON.stringify({ type: isDir ? 'dir' : 'file', files }))));
}

// Unpacks to `dst` (must not exist) and checks the content against `expected`.
export function readPack(key, src, dst, expected) {
  if (fs.statSync(src).size > MAX_PACKED) throw new Error('package too large');
  const pack = JSON.parse(gunzipSync(openBuffer(key, fs.readFileSync(src)), { maxOutputLength: MAX_PACKED }).toString('utf8'));
  const entries = Object.entries(pack.files);
  if (entries.length > MAX_ENTRY_FILES) throw new Error('package too large');
  for (const [rel, f] of entries) {
    if (pack.type === 'dir' ? !safeRelative(rel) : rel !== '') throw new Error('unsafe path in package');
    const target = pack.type === 'dir' ? path.join(dst, ...rel.split('/')) : dst;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.from(f.data, 'base64'), { mode: f.exec ? 0o755 : 0o644 });
  }
  const got = entryHash(dst);
  if (got?.type !== expected.type || got.hash !== expected.hash) throw new Error('package content does not match');
}
