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

// For files in the cloud folder: a planted link must not be written through.
export function dropLink(file) {
  if (isSymlink(file)) fs.unlinkSync(file);
}

// A linked settings file (dotfiles) is written where it really is.
export function realFile(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
}

export function writeJson(target, data) {
  const file = realFile(target);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  // Owner only: these files can hold keys and MCP passwords.
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  try {
    fs.renameSync(tmp, file);
  } catch {
    // On Windows the rename fails while another process has the file open.
    fs.writeFileSync(file, fs.readFileSync(tmp));
    fs.rmSync(tmp, { force: true });
  }
}

const IGNORED = new Set(['node_modules', '.git', '__pycache__', '.DS_Store', 'Thumbs.db']);
export const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
export const MAX_ENTRY_FILES = 10000;

function lstat(p) {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}
const isSymlink = (p) => lstat(p)?.isSymbolicLink() === true;
const within = (dir, p) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

// Files of a folder, as relative paths. A link is followed only while it stays inside
// the folder: a downloaded skill must not be able to carry files from elsewhere.
export function listFiles(root) {
  const realRoot = fs.realpathSync(root);
  const out = [];
  const walk = (rel, real, parents) => {
    for (const name of fs.readdirSync(real).sort()) {
      if (IGNORED.has(name)) continue;
      const relPath = rel ? `${rel}/${name}` : name;
      let target = path.join(real, name);
      if (isSymlink(target)) {
        try {
          target = fs.realpathSync(target);
        } catch {
          continue; // broken link
        }
        if (!within(realRoot, target) || path.relative(realRoot, target).split(path.sep).some((s) => IGNORED.has(s))) continue;
      }
      const st = fs.statSync(target);
      if (st.isDirectory()) {
        if (!parents.includes(target)) walk(relPath, target, [...parents, target]);
      } else if (st.isFile()) out.push(relPath);
    }
  };
  walk('', realRoot, [realRoot]);
  return out;
}

export function isTooLarge(p) {
  let st;
  try {
    st = fs.statSync(p);
  } catch {
    return false;
  }
  if (!st.isDirectory()) return st.size > MAX_ENTRY_BYTES;
  const files = listFiles(p);
  let total = 0;
  for (const rel of files) total += fs.statSync(path.join(p, rel)).size;
  return files.length > MAX_ENTRY_FILES || total > MAX_ENTRY_BYTES;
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

// Windows has no executable bit, so a script that had it here keeps it.
function copyFile(src, dst) {
  const wasExec = ((lstat(dst)?.mode || 0) & 0o111) !== 0 && process.platform !== 'win32';
  fs.copyFileSync(src, dst);
  if (wasExec) fs.chmodSync(dst, fs.statSync(dst).mode | 0o111);
}

function copyFiles(src, dst) {
  for (const rel of listFiles(src)) {
    const parts = rel.split('/');
    // Whatever is in the way is replaced, and a link is never written through.
    parts.forEach((_, i) => {
      const p = path.join(dst, ...parts.slice(0, i + 1));
      const st = lstat(p);
      const isLeaf = i === parts.length - 1;
      if (st && (st.isSymbolicLink() || st.isDirectory() === isLeaf)) removeEntry(p);
    });
    const target = path.join(dst, ...parts);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    copyFile(path.join(src, rel), target);
  }
}

// Makes dst equal to src. In a folder only the synced files change: a repository or
// anything else that is not synced stays. A linked folder (skills from `npx skills`,
// for instance) is updated where it really is, and the link is kept.
export function copyEntry(src, dst) {
  if (!fs.statSync(src).isDirectory()) {
    const target = realFile(dst);
    if (lstat(target) && !lstat(target).isFile()) removeEntry(target);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    copyFile(src, target);
    return;
  }
  let real = null;
  try {
    real = fs.realpathSync(dst);
  } catch {
    // new, or a broken link
  }
  if (!real || !fs.statSync(real).isDirectory()) {
    if (lstat(dst)) removeEntry(dst);
    fs.mkdirSync(dst, { recursive: true });
    real = dst;
  }
  const wanted = new Set(listFiles(src));
  for (const rel of listFiles(real)) {
    if (wanted.has(rel)) continue;
    fs.rmSync(path.join(real, rel), { force: true });
    for (let dir = path.dirname(rel); dir !== '.'; dir = path.dirname(dir)) {
      try {
        fs.rmdirSync(path.join(real, dir));
      } catch {
        break; // still has something
      }
    }
  }
  copyFiles(src, real);
}

// Takes an entry away, keeping all of it in the backup, synced or not.
export function moveEntry(src, backup) {
  if (isSymlink(src)) {
    copyEntry(src, backup);
    removeEntry(src);
    return;
  }
  fs.mkdirSync(path.dirname(backup), { recursive: true });
  try {
    fs.renameSync(src, backup);
  } catch (err) {
    // With a file in use nothing is touched: half a folder would look like an edit.
    if (err.code !== 'EXDEV') throw err;
    const aside = path.join(path.dirname(src), `.${path.basename(src)}.unify-old`);
    fs.renameSync(src, aside);
    fs.cpSync(aside, backup, { recursive: true, verbatimSymlinks: true });
    removeEntry(aside);
  }
}

export function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}
