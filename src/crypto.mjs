// Optional password layer. Without a password the key is null and data is stored
// as is: access to the cloud account is then the only protection.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { dropLink } from './util.mjs';

const CHECK = 'claude-unify';
const CHUNK = 1 << 20;

export const newSalt = () => crypto.randomBytes(16).toString('base64');
export const deriveKey = (password, salt) =>
  crypto.scryptSync(password.normalize('NFKC'), Buffer.from(salt, 'base64'), 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }).toString('base64');
const bytes = (key) => Buffer.from(key, 'base64');

export function sealBuffer(key, data) {
  if (!key) return Buffer.concat([Buffer.from('CUP1'), data]);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', bytes(key), iv);
  const ct = Buffer.concat([c.update(data), c.final()]);
  return Buffer.concat([Buffer.from('CUE1'), iv, c.getAuthTag(), ct]);
}

export function openBuffer(key, sealed) {
  const magic = sealed.subarray(0, 4).toString('latin1');
  // With a password set, plain data is refused: it was not written by the owner.
  if (!key && magic === 'CUP1') return sealed.subarray(4);
  if (key && magic === 'CUE1' && sealed.length >= 32) {
    const d = crypto.createDecipheriv('aes-256-gcm', bytes(key), sealed.subarray(4, 16));
    d.setAuthTag(sealed.subarray(16, 32));
    return Buffer.concat([d.update(sealed.subarray(32)), d.final()]);
  }
  throw new Error('unreadable data');
}

export const keyCheck = (key) => sealBuffer(key, Buffer.from(CHECK)).toString('base64');
export function keyMatches(key, check) {
  try {
    return openBuffer(key, Buffer.from(check, 'base64')).toString() === CHECK;
  } catch {
    return false;
  }
}

// Streams the first `length` bytes of `src`, so long transcripts do not fill the memory.
export function sealFile(key, src, length, dst) {
  const input = fs.openSync(src, 'r');
  let output;
  try {
    dropLink(dst);
    output = fs.openSync(dst, 'w');
    const iv = crypto.randomBytes(12);
    const c = key ? crypto.createCipheriv('aes-256-gcm', bytes(key), iv) : null;
    fs.writeSync(output, key ? Buffer.concat([Buffer.from('CUS1'), iv]) : Buffer.from('CUR1'));
    const buf = Buffer.allocUnsafe(CHUNK);
    for (let pos = 0; pos < length;) {
      const n = fs.readSync(input, buf, 0, Math.min(CHUNK, length - pos), pos);
      if (n <= 0) throw new Error('file shorter than expected');
      const part = buf.subarray(0, n);
      fs.writeSync(output, c ? c.update(part) : part);
      pos += n;
    }
    if (c) {
      fs.writeSync(output, c.final());
      fs.writeSync(output, c.getAuthTag());
    }
  } finally {
    fs.closeSync(input);
    if (output !== undefined) fs.closeSync(output);
  }
}

// Throws, and leaves no `dst`, if the content is incomplete, was changed or does not
// have `length` bytes.
export function openFile(key, src, dst, length) {
  const input = fs.openSync(src, 'r');
  let output;
  try {
    const { size } = fs.fstatSync(input);
    const head = Buffer.alloc(key ? 16 : 4);
    const tagSize = key ? 16 : 0;
    if (size !== head.length + tagSize + length) throw new Error('incomplete');
    fs.readSync(input, head, 0, head.length, 0);
    if (head.subarray(0, 4).toString('latin1') !== (key ? 'CUS1' : 'CUR1')) throw new Error('unknown format');
    let d = null;
    if (key) {
      const tag = Buffer.alloc(16);
      fs.readSync(input, tag, 0, 16, size - 16);
      d = crypto.createDecipheriv('aes-256-gcm', bytes(key), head.subarray(4, 16));
      d.setAuthTag(tag);
    }
    output = fs.openSync(dst, 'w', 0o600);
    const buf = Buffer.allocUnsafe(CHUNK);
    const end = size - tagSize;
    for (let pos = head.length; pos < end;) {
      const n = fs.readSync(input, buf, 0, Math.min(CHUNK, end - pos), pos);
      if (n <= 0) throw new Error('truncated');
      const part = buf.subarray(0, n);
      fs.writeSync(output, d ? d.update(part) : part);
      pos += n;
    }
    if (d) fs.writeSync(output, d.final());
    fs.closeSync(output);
    output = undefined;
  } catch (err) {
    if (output !== undefined) fs.closeSync(output);
    fs.rmSync(dst, { force: true });
    throw err;
  } finally {
    fs.closeSync(input);
  }
}
