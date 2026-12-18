import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { t } from './i18n.mjs';

export const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export const equal = (a, b) => stableStringify(a) === stableStringify(b);

export const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw new Error(t(`Não foi possível ler ${file}: ${err.message}`, `Could not read ${file}: ${err.message}`));
  }
}

export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  try {
    fs.renameSync(tmp, file);
  } catch {
    // On Windows the rename fails while another process has the file open.
    fs.writeFileSync(file, fs.readFileSync(tmp));
    fs.rmSync(tmp, { force: true });
  }
}

const IGNORED = new Set(['node_modules', '.git', '__pycache__', '.DS_Store', 'Thumbs.db']);
const notIgnored = (p) => !IGNORED.has(path.basename(p));

export function listFiles(root, rel = '') {
  const out = [];
  for (const name of fs.readdirSync(path.join(root, rel)).sort()) {
    if (IGNORED.has(name)) continue;
    const relPath = rel ? `${rel}/${name}` : name;
    const st = fs.statSync(path.join(root, relPath));
    if (st.isDirectory()) out.push(...listFiles(root, relPath));
    else if (st.isFile()) out.push(relPath);
  }
  return out;
}

// Hash of a file or folder (following symbolic links). null if it does not exist
// or is a folder without files.
export function entryHash(p) {
  let st;
  try {
    st = fs.statSync(p);
  } catch {
    return null;
  }
  if (st.isFile()) return { type: 'file', hash: sha(fs.readFileSync(p)) };
  if (!st.isDirectory()) return null;
  const files = listFiles(p);
  if (files.length === 0) return null;
  const h = crypto.createHash('sha256');
  for (const rel of files) {
    h.update(`${rel}\0${sha(fs.readFileSync(path.join(p, rel)))}\n`);
  }
  return { type: 'dir', hash: h.digest('hex') };
}

function isSymlink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

export function removeEntry(p) {
  if (isSymlink(p)) {
    try {
      fs.unlinkSync(p);
    } catch {
      fs.rmdirSync(p);
    }
    return;
  }
  fs.rmSync(p, { recursive: true, force: true });
}

// Copies src to dst. If dst is a link to a folder (skills from `npx skills`, for
// instance), updates the link target instead of breaking the link.
export function copyEntry(src, dst) {
  const srcIsDir = fs.statSync(src).isDirectory();
  if (srcIsDir && isSymlink(dst)) {
    let target;
    try {
      target = fs.realpathSync(dst);
    } catch {
      target = null;
    }
    if (target && fs.statSync(target).isDirectory()) {
      for (const child of fs.readdirSync(target)) fs.rmSync(path.join(target, child), { recursive: true, force: true });
      fs.cpSync(src, target, { recursive: true, dereference: true, filter: notIgnored });
      return;
    }
  }
  removeEntry(dst);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  if (srcIsDir) fs.cpSync(src, dst, { recursive: true, dereference: true, filter: notIgnored });
  else fs.copyFileSync(src, dst);
}

export function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}
