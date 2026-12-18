// A skill, agent folder or file travels as one compressed file, so a half-downloaded
// folder can never be applied.
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { openBuffer, sealBuffer } from './crypto.mjs';
import { entryHash, listFiles } from './util.mjs';

const MAX_UNPACKED = 512 * 1024 * 1024;
const SEGMENT_OK = /^[^\\/:*?"<>|\x00-\x1f]+$/;
export const safeRelative = (rel) =>
  typeof rel === 'string' && rel.split('/').every((s) => SEGMENT_OK.test(s) && s !== '.' && s !== '..');

const readOne = (p) => ({ data: fs.readFileSync(p).toString('base64'), exec: (fs.statSync(p).mode & 0o100) !== 0 });

export function writePack(key, src, dst) {
  const isDir = fs.statSync(src).isDirectory();
  const files = isDir ? Object.fromEntries(listFiles(src).map((rel) => [rel, readOne(path.join(src, rel))])) : { '': readOne(src) };
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, sealBuffer(key, gzipSync(JSON.stringify({ type: isDir ? 'dir' : 'file', files }))));
}

// Unpacks to `dst` (must not exist) and checks the content against `expected`.
export function readPack(key, src, dst, expected) {
  const pack = JSON.parse(gunzipSync(openBuffer(key, fs.readFileSync(src)), { maxOutputLength: MAX_UNPACKED }).toString('utf8'));
  for (const [rel, f] of Object.entries(pack.files)) {
    if (pack.type === 'dir' ? !safeRelative(rel) : rel !== '') throw new Error('unsafe path in package');
    const target = pack.type === 'dir' ? path.join(dst, ...rel.split('/')) : dst;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.from(f.data, 'base64'), { mode: f.exec ? 0o755 : 0o644 });
  }
  const got = entryHash(dst);
  if (got?.type !== expected.type || got.hash !== expected.hash) throw new Error('package content does not match');
}
