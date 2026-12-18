// Syncs Claude Code conversations, their attachments and the memory of each project.
// Each machine publishes an inventory plus the files the others do not have yet.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CloudUnavailable, openCloud, readSealedJson, writeSealedJson } from './cloud.mjs';
import { openFile, sealFile } from './crypto.mjs';
import { syncHistory } from './history.mjs';
import { safeRelative } from './pack.mjs';
import { P, homeDir } from './paths.mjs';
import { acquireLock, loadConfig, log } from './sync.mjs';
import { equal, readJson, sha, timestamp, writeJson } from './util.mjs';

const DAY = 24 * 60 * 60 * 1000;
const TMP_SUFFIX = '.unify-tmp';
const KEY_OK = /^[A-Za-z0-9_]+~[A-Za-z0-9-]*$/;

// Same rule Claude Code uses to name a project folder from its path.
export const slugify = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
const isCloudCopy = (name) => / \(\d+\)(\.[^.]+)?$/.test(name) || name.endsWith('.tmp') || name.endsWith(TMP_SUFFIX);

function lstat(p) {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

// Folders whose path changes between machines, longest first. Projects elsewhere
// (label ABS) travel under the same absolute path.
export function rootsOf(config) {
  return [['CLOUD', config.cloudRoot], ['HOME', homeDir()], ...Object.entries(config.roots || {}).map(([n, p]) => [`R_${n}`, p])]
    .map(([label, dir]) => ({ label, slug: slugify(path.resolve(dir)) }))
    .sort((a, b) => b.slug.length - a.slug.length);
}

export function projectKey(name, roots) {
  const lower = name.toLowerCase();
  for (const { label, slug } of roots) {
    const s = slug.toLowerCase();
    if (lower === s || lower.startsWith(s.endsWith('-') ? s : `${s}-`)) return `${label}~${name.slice(slug.length)}`;
  }
  return `ABS~${name}`;
}

function projectFolder(key, roots) {
  if (!KEY_OK.test(key)) return null;
  const i = key.indexOf('~');
  const label = key.slice(0, i);
  if (label === 'ABS') return key.slice(i + 1) || null;
  const root = roots.find((r) => r.label === label);
  return root ? root.slug + key.slice(i + 1) : null; // a root this machine does not have
}

export function hashFile(file, length) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    for (let pos = 0; pos < length;) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, length - pos), pos);
      if (n <= 0) return null;
      h.update(buf.subarray(0, n));
      pos += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

// Size up to the last complete line: half a line, still being written, must not travel.
function completeLength(file, size) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(64 * 1024);
    for (let end = size; end > 0;) {
      const start = Math.max(0, end - buf.length);
      const n = fs.readSync(fd, buf, 0, end - start, start);
      const i = buf.subarray(0, n).lastIndexOf(0x0a);
      if (i >= 0) return start + i + 1;
      end = start;
    }
    return 0;
  } finally {
    fs.closeSync(fd);
  }
}

export function keepDays() {
  const days = Number(readJson(P.settings(), {}).cleanupPeriodDays);
  return Number.isFinite(days) && days >= 1 ? days : 30;
}

function addTree(out, relBase, absBase) {
  if (!lstat(absBase)?.isDirectory()) return;
  for (const name of fs.readdirSync(absBase)) {
    if (isCloudCopy(name)) continue;
    const abs = path.join(absBase, name);
    const st = lstat(abs);
    if (!st || st.isSymbolicLink()) continue;
    const rel = `${relBase}/${name}`;
    if (st.isDirectory()) addTree(out, rel, abs);
    else if (st.isFile() && !out.has(rel)) out.set(rel, { abs, st });
  }
}

function scanLocal(roots, windowMs, now) {
  const out = new Map();
  let names = [];
  try {
    names = fs.readdirSync(P.projects());
  } catch {
    return out;
  }
  for (const name of names) {
    const dir = path.join(P.projects(), name);
    if (!lstat(dir)?.isDirectory()) continue;
    const key = projectKey(name, roots);
    for (const entry of fs.readdirSync(dir)) {
      if (entry === 'memory') addTree(out, `${key}/memory`, path.join(dir, entry));
      if (!entry.endsWith('.jsonl') || isCloudCopy(entry)) continue;
      const abs = path.join(dir, entry);
      const st = lstat(abs);
      if (!st?.isFile() || now - st.mtimeMs > windowMs) continue;
      if (!out.has(`${key}/${entry}`)) out.set(`${key}/${entry}`, { abs, st });
      addTree(out, `${key}/${entry.slice(0, -6)}`, path.join(dir, entry.slice(0, -6)));
    }
  }
  return out;
}

function measure(abs, st, cache) {
  const c = cache[abs];
  if (c && c.size === st.size && c.mtimeMs === st.mtimeMs) return c;
  const len = abs.endsWith('.jsonl') ? completeLength(abs, st.size) : st.size;
  const hash = hashFile(abs, len);
  return hash === null ? null : { size: st.size, mtimeMs: st.mtimeMs, len, sha: hash };
}

// Where a file from another machine lands here. null if the name could write
// outside the projects folder.
function localTarget(rel, roots) {
  const parts = rel.split('/');
  if (parts.length < 2 || !safeRelative(parts.slice(1).join('/')) || parts.some(isCloudCopy)) return null;
  const folder = projectFolder(parts[0], roots);
  if (!folder) return null;
  const base = path.resolve(P.projects());
  const target = path.resolve(base, folder, ...parts.slice(1));
  return target.startsWith(base + path.sep) ? target : null;
}

const blobName = (rel) => `${sha(rel).slice(0, 40)}.bin`;
const isMemory = (rel) => rel.split('/')[1] === 'memory';
const isIndexFile = (rel) => /^[^/]+\/memory\/MEMORY\.md$/.test(rel);

// Text that changes whenever another machine publishes something.
export function remoteStamps(config) {
  const { others } = openCloud(config);
  const stamp = (name) => others.map((o) => `${o.machine}:${lstat(path.join(o.dir, name))?.mtimeMs || 0}`).join('|');
  return { config: stamp('config.bin'), sessions: `${stamp('sessions.bin')}|${stamp('history.bin')}` };
}

const remoteWins = (r, l) => (r.len !== l.len ? r.len > l.len : r.mtimeMs !== l.mtimeMs ? r.mtimeMs > l.mtimeMs : r.sha > l.sha);

function backupLocal(abs, rel, backupDir) {
  const dst = path.join(backupDir, ...rel.replace('~', '_').split('/'));
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(abs, dst);
}

function replaceFile(tmp, target, mtimeMs) {
  try {
    fs.renameSync(tmp, target);
  } catch {
    fs.copyFileSync(tmp, target);
    fs.rmSync(tmp, { force: true });
  }
  const when = new Date(mtimeMs);
  fs.utimesSync(target, when, when);
}

// Adds to `localFile` the lines it does not have yet. False when there was nothing to add.
function mergeLines(localFile, incoming, beforeChange) {
  const mine = fs.readFileSync(localFile, 'utf8');
  const have = new Set(mine.split(/\r?\n/).map((x) => x.trim()));
  const extra = fs.readFileSync(incoming, 'utf8').split(/\r?\n/).filter((x) => x.trim() && !have.has(x.trim()));
  fs.rmSync(incoming, { force: true });
  if (!extra.length) return false;
  beforeChange();
  fs.writeFileSync(localFile, `${mine.replace(/\s*$/, '')}\n${extra.join('\n')}\n`);
  return true;
}

export function syncSessions({ dryRun = false, cooldownMs = 2 * 60 * 1000, config = loadConfig() } = {}) {
  if (config.sessions === false) return { disabled: true };
  if (dryRun) return pass(openCloud(config), config, { dryRun, cooldownMs });
  let cloud;
  try {
    cloud = openCloud(config);
  } catch (err) {
    if (!(err instanceof CloudUnavailable)) throw err;
    const prev = readJson(P.sessionsLast(), null);
    const status = { unavailable: true, since: prev?.unavailable ? prev.since : new Date().toISOString(), message: err.message };
    writeJson(P.sessionsLast(), status);
    return status;
  }
  const release = acquireLock(P.sessionsLock());
  if (!release) return { skipped: true };
  try {
    return pass(cloud, config, { dryRun, cooldownMs });
  } finally {
    release();
  }
}

function pass(cloud, config, { dryRun, cooldownMs }) {
  const now = Date.now();
  const windowMs = keepDays() * DAY;
  const roots = rootsOf(config);
  const state = readJson(P.sessionsIndex(), {});
  const resolved = state.resolved || {}; // versions already looked at and not wanted
  const shared = state.shared || {}; // last content known to be equal here and elsewhere
  const removed = state.removed || {}; // memory files deleted, here or elsewhere
  const cache = {};
  const local = new Map();
  for (const [rel, { abs, st }] of scanLocal(roots, windowMs, now)) {
    const m = measure(abs, st, state.files || {});
    if (!m || (rel.endsWith('.jsonl') && m.len === 0)) continue;
    cache[abs] = m;
    local.set(rel, { abs, ...m });
  }

  const result = { imported: [], exported: [], removed: [], conflicts: [], pending: 0 };
  const backupDir = path.join(P.backups(), `sessions-${timestamp()}`);
  const refuse = (rel, hash) => {
    resolved[rel] = [...(resolved[rel] || []), hash].slice(-20);
  };

  // A memory file that was here in the last pass and is gone was deleted by the user.
  // Comparing the absolute path avoids mistaking a change of settings for a deletion.
  for (const [rel, known] of Object.entries(state.memory || {})) {
    if (!local.has(rel) && !lstat(known.abs)) removed[rel] = { sha: known.sha, at: now };
  }
  for (const rel of local.keys()) delete removed[rel];

  const others = cloud.others
    .map((o) => ({ ...o, manifest: readSealedJson(cloud.key, path.join(o.dir, 'sessions.bin')) }))
    .filter((o) => o.manifest?.files);

  // 1) Deletions made elsewhere. A file edited here after that stays.
  for (const other of others) {
    for (const [rel, d] of Object.entries(other.manifest.removed || {})) {
      const l = local.get(rel);
      if (!isMemory(rel) || !l || l.sha !== d.sha || l.mtimeMs > d.at) continue;
      result.removed.push(rel);
      if (dryRun) continue;
      backupLocal(l.abs, rel, backupDir);
      fs.rmSync(l.abs, { force: true });
      local.delete(rel);
      delete cache[l.abs];
      removed[rel] = d;
    }
  }

  // 2) Brings what the others have that is newer.
  for (const other of others) {
    const { files } = other.manifest;
    for (const [rel, r] of Object.entries(files)) {
      const l = local.get(rel);
      if (l && l.sha === r.sha) {
        shared[rel] = r.sha;
        continue;
      }
      if (!r.blob || resolved[rel]?.includes(r.sha)) continue;
      if (removed[rel] && (removed[rel].sha === r.sha || r.mtimeMs <= removed[rel].at)) continue;
      const target = l ? l.abs : localTarget(rel, roots);
      if (!target) continue;
      const isJsonl = rel.endsWith('.jsonl') && !isMemory(rel);
      const isIndex = isIndexFile(rel);
      if (!isMemory(rel)) {
        // Claude Code would delete again a conversation older than its own limit.
        const parts = rel.split('/');
        const session = files[`${parts[0]}/${parts[1].replace(/\.jsonl$/, '')}.jsonl`];
        if (!session || now - session.mtimeMs > windowMs - DAY) continue;
      }
      if (l && isJsonl && r.len <= l.len && hashFile(l.abs, r.len) === r.sha) continue; // we are ahead
      const editedHere = l && shared[rel] !== l.sha;
      if (l && !isJsonl && r.mtimeMs <= l.mtimeMs && !(isIndex && editedHere && shared[rel] !== r.sha)) continue;
      if (l && !l.imported && !isIndex && now - l.mtimeMs < cooldownMs) {
        result.pending++; // in use here
        continue;
      }
      if (dryRun) {
        result.imported.push(rel);
        continue;
      }
      const tmp = `${target}${TMP_SUFFIX}`;
      try {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        openFile(cloud.key, path.join(other.dir, 'blobs', blobName(rel)), tmp);
        if (fs.statSync(tmp).size !== r.len || hashFile(tmp, r.len) !== r.sha) throw new Error('incomplete');
      } catch {
        fs.rmSync(tmp, { force: true });
        result.pending++; // the cloud app has not finished bringing it
        continue;
      }
      if (l && isJsonl && !(r.len > l.len && hashFile(tmp, l.len) === l.sha)) {
        // The same conversation went on in both machines: the longer one stays.
        const winner = remoteWins(r, l) ? other.machine : config.machine;
        result.conflicts.push({ rel, winner });
        if (winner === config.machine) {
          fs.rmSync(tmp, { force: true });
          refuse(rel, r.sha);
          continue;
        }
        backupLocal(l.abs, rel, backupDir);
      } else if (l && isIndex && editedHere) {
        if (mergeLines(l.abs, tmp, () => backupLocal(l.abs, rel, backupDir))) {
          const m = measure(l.abs, fs.statSync(l.abs), {});
          cache[l.abs] = m;
          local.set(rel, { abs: l.abs, ...m });
          result.imported.push(rel);
        }
        refuse(rel, r.sha);
        continue;
      } else if (l && isMemory(rel)) {
        backupLocal(l.abs, rel, backupDir);
      }
      replaceFile(tmp, target, r.mtimeMs);
      const st = fs.statSync(target);
      const m = { size: st.size, mtimeMs: st.mtimeMs, len: r.len, sha: r.sha, imported: true };
      cache[target] = m;
      local.set(rel, { abs: target, ...m });
      shared[rel] = r.sha;
      delete removed[rel];
      result.imported.push(rel);
    }
  }

  // 3) Publishes this machine's inventory and the files someone still lacks.
  const blobsDir = path.join(cloud.ownDir, 'blobs');
  const ownFile = path.join(cloud.ownDir, 'sessions.bin');
  const previous = readSealedJson(cloud.key, ownFile);
  const files = {};
  const wanted = new Set();
  if (!dryRun) fs.mkdirSync(blobsDir, { recursive: true });
  for (const [rel, l] of [...local].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const entry = { len: l.len, sha: l.sha, mtimeMs: l.mtimeMs, blob: false };
    files[rel] = entry;
    if (others.length && others.length === cloud.others.length && others.every((o) => o.manifest.files[rel]?.sha === l.sha)) continue;
    entry.blob = true;
    const name = blobName(rel);
    const blob = path.join(blobsDir, name);
    wanted.add(name);
    const prev = previous?.files?.[rel];
    if (prev?.blob && prev.sha === l.sha && fs.existsSync(blob)) continue;
    if (dryRun) {
      result.exported.push(rel);
      continue;
    }
    try {
      sealFile(cloud.key, l.abs, l.len, blob);
      result.exported.push(rel);
    } catch {
      entry.blob = false; // changed or gone while copying: goes in the next pass
      wanted.delete(name);
      result.pending++;
    }
  }
  const history = syncHistory(cloud, { dryRun });
  result.history = history.added;
  if (dryRun) return { dryRun: true, ...result, others: others.map((o) => ({ machine: o.machine, at: o.manifest.at })) };

  for (const name of fs.readdirSync(blobsDir)) if (!wanted.has(name)) fs.rmSync(path.join(blobsDir, name), { force: true });
  if (!equal(previous?.files, files) || !equal(previous?.removed, removed)) {
    writeSealedJson(cloud.key, ownFile, { v: 1, machine: config.machine, at: new Date().toISOString(), files, removed });
  }
  const memory = Object.fromEntries([...local].filter(([rel]) => isMemory(rel)).map(([rel, l]) => [rel, { abs: l.abs, sha: l.sha }]));
  writeJson(P.sessionsIndex(), { files: cache, resolved, shared, removed, memory });

  const prev = readJson(P.sessionsLast(), null);
  const unseen = prev && !prev.seen && prev.conflicts?.length ? prev.conflicts : [];
  const conflicts = [...unseen, ...result.conflicts];
  writeJson(P.sessionsLast(), { at: new Date().toISOString(), pending: result.pending, conflicts, seen: conflicts.length === 0 });
  if (result.imported.length || result.exported.length || result.removed.length || result.conflicts.length) {
    log(`sessions: ${result.imported.length} received, ${result.exported.length} sent, ${result.removed.length} removed, ${result.conflicts.length} diverged, ${result.pending} pending`);
  }
  return { ...result, others: others.map((o) => ({ machine: o.machine, at: o.manifest.at })) };
}
