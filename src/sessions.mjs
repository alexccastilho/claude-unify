// Syncs Claude Code conversations, their attachments and the memory of each project.
// Each machine publishes an inventory plus the files the others do not have yet.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CloudUnavailable, openCloud, pruneCloudDir, readSealedJson, writeOwn, writtenByCopy } from './cloud.mjs';
import { openFile, sealFile } from './crypto.mjs';
import { t } from './i18n.mjs';
import { syncHistory } from './history.mjs';
import { safeRelative } from './pack.mjs';
import { P, homeDir } from './paths.mjs';
import { acquireLock, changeMachineId, clearError, loadConfig, log, tooManyGone } from './sync.mjs';
import { equal, readJson, realFile, sha, timestamp, writeJson } from './util.mjs';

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

// Outside Windows, programs see a folder by its real path, without links.
export const realRoot = (dir) => (process.platform === 'win32' ? path.resolve(dir) : realFile(path.resolve(dir)));

// Folders whose path changes between machines, longest first. Projects elsewhere
// (label ABS) travel under the same absolute path.
export function rootsOf(config) {
  return [['CLOUD', config.cloudRoot], ['HOME', realRoot(homeDir())], ...Object.entries(config.roots || {}).map(([n, p]) => [`R_${n}`, p])]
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
// A conversation itself, not its attachments.
const isMain = (rel) => /^[^/]+\/[^/]+\.jsonl$/.test(rel);
const mainOf = (rel) => `${rel.split('/').slice(0, 2).join('/').replace(/\.jsonl$/, '')}.jsonl`;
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

export function syncSessions({ dryRun = false, confirmRemovals = false, cooldownMs = 2 * 60 * 1000, config = loadConfig() } = {}) {
  if (config.sessions === false) return { disabled: true };
  if (dryRun) return pass(openCloud(config), config, { dryRun, confirmRemovals, cooldownMs });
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
    if (writtenByCopy(cloud.key, path.join(cloud.ownDir, 'sessions.bin'), P.sessionsMark())) {
      config = changeMachineId(config);
      cloud = openCloud(config);
    }
    const result = pass(cloud, config, { dryRun, confirmRemovals, cooldownMs });
    clearError('sessions');
    return result;
  } catch (err) {
    err.area = 'sessions';
    throw err;
  } finally {
    release();
  }
}

// What was here in the last pass and is gone was deleted by the user. The absolute path
// avoids mistaking a change of settings for a deletion.
function findDeleted(known, local, { now, windowMs, confirmRemovals }) {
  if (!lstat(P.projects())) return []; // the whole folder is missing: nothing can be said
  const gone = Object.entries(known).filter(([rel, k]) => !local.has(rel) && !lstat(k.abs));
  // Claude Code cleans conversations by age, always the oldest ones. So a missing one
  // was deleted by the user only if an older one is still here, or if it is recent.
  const oldest = Math.min(...[...local].filter(([rel]) => isMain(rel)).map(([, l]) => l.mtimeMs));
  const deleted = gone.filter(([rel, k]) => isMemory(rel) || (now - k.mtimeMs < windowMs - DAY && (oldest < k.mtimeMs || now - k.mtimeMs < DAY)));
  for (const kind of [isMemory, isMain]) {
    const n = deleted.filter(([rel]) => kind(rel)).length;
    const total = Object.keys(known).filter(kind).length;
    if (!confirmRemovals && tooManyGone(n, total)) {
      throw new Error(t(`${n} de ${total} arquivos de memória ou conversas sumiram desta máquina. Por segurança, eles não foram sincronizados. Se a remoção foi de propósito, rode \`unify sync --confirm-removals\`.`,
        `${n} of ${total} memory or conversation files disappeared from this machine. They were not synced, to be safe. If you removed them on purpose, run \`unify sync --confirm-removals\`.`));
    }
  }
  return deleted;
}

const untouched = (l) => {
  const st = lstat(l.abs);
  return Boolean(st?.isFile()) && st.size === l.size && st.mtimeMs === l.mtimeMs;
};

function pass(cloud, config, { dryRun, confirmRemovals, cooldownMs }) {
  const now = Date.now();
  const windowMs = keepDays() * DAY;
  const roots = rootsOf(config);
  const state = readJson(P.sessionsIndex(), {});
  const resolved = state.resolved || {}; // versions already looked at and not wanted
  const shared = state.shared || {}; // last content known to be equal here and elsewhere
  const removed = state.removed || {}; // memory files and conversations deleted, here or elsewhere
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

  const others = cloud.others
    .map((o) => ({ ...o, manifest: readSealedJson(cloud.key, path.join(o.dir, 'sessions.bin')) }))
    .filter((o) => o.manifest?.files);

  // Where names ignore letter case, another machine's name can lead to a file already
  // here under a different spelling. Both names then share one entry.
  const real = (p) => fs.realpathSync.native(p);
  let byPath = null;
  for (const rel of new Set(others.flatMap((o) => [...Object.keys(o.manifest.files), ...Object.keys(o.manifest.removed || {})]))) {
    const target = local.has(rel) ? null : localTarget(rel, roots);
    const st = target && lstat(target);
    if (!st?.isFile()) continue;
    byPath ||= new Map([...local.values()].map((l) => [real(l.abs), l]));
    const found = byPath.get(real(target)) || { abs: target, ...measure(target, st, state.files || {}) };
    if (!found.sha) continue;
    byPath.set(real(target), found);
    local.set(rel, found);
  }
  const update = (rel, entry) => {
    const l = local.get(rel);
    if (l) Object.assign(l, { imported: false }, entry);
    else local.set(rel, entry);
  };
  const drop = (l) => {
    backupLocal(l.abs, [...local].find(([, v]) => v === l)[0], backupDir);
    fs.rmSync(l.abs, { force: true });
    delete cache[l.abs];
    for (const [rel, v] of local) if (v === l) local.delete(rel);
  };

  // Put back here after a deletion: counts as new, whatever date it has.
  for (const [rel, l] of local) {
    if (!removed[rel]) continue;
    if (!dryRun) {
      const when = new Date(Math.max(now, removed[rel].at + 1000));
      fs.utimesSync(l.abs, when, when);
      l.mtimeMs = lstat(l.abs).mtimeMs;
      if (cache[l.abs]) cache[l.abs].mtimeMs = l.mtimeMs;
    }
    delete removed[rel];
  }
  for (const [rel, k] of findDeleted(state.known || {}, local, { now, windowMs, confirmRemovals })) {
    removed[rel] = { sha: k.sha, at: Math.max(now, k.mtimeMs) }; // the clocks of two machines can differ
  }

  // 1) Deletions made elsewhere. A file edited here after that stays.
  for (const other of others) {
    for (const [rel, d] of Object.entries(other.manifest.removed || {})) {
      const l = local.get(rel);
      if (!(isMemory(rel) || isMain(rel)) || !l || !d || l.mtimeMs > d.at) continue;
      if (l.sha !== d.sha && shared[rel] !== l.sha) continue; // has something the others never saw
      if (isMain(rel) && now - l.mtimeMs < cooldownMs) continue; // in use here
      if (!dryRun && !untouched(l)) continue;
      result.removed.push(rel);
      if (dryRun) continue;
      try {
        drop(l);
      } catch {
        result.pending++; // file in use
        continue;
      }
      removed[rel] = d;
      const attachments = `${rel.slice(0, -'.jsonl'.length)}/`;
      for (const [name, a] of isMain(rel) ? [...local] : []) {
        if (!name.startsWith(attachments) || !local.has(name)) continue;
        try {
          drop(a);
        } catch {
          // in use: without its conversation it is no longer sent or shown
        }
      }
    }
  }

  // 2) Brings what the others have that is newer.
  for (const other of others) {
    const { files } = other.manifest;
    for (const [rel, r] of Object.entries(files)) {
      const l = local.get(rel);
      if (l && r && l.sha === r.sha) {
        shared[rel] = r.sha;
        continue;
      }
      if (!r?.blob || resolved[rel]?.includes(r.sha)) continue;
      const gate = isMemory(rel) ? rel : mainOf(rel);
      if (removed[gate] && files[gate] && files[gate].mtimeMs <= removed[gate].at) continue;
      const target = l ? l.abs : localTarget(rel, roots);
      if (!target) continue;
      const isJsonl = rel.endsWith('.jsonl') && !isMemory(rel);
      const isIndex = isIndexFile(rel);
      if (!isMemory(rel)) {
        // Claude Code would delete again a conversation older than its own limit.
        const session = files[gate];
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
        openFile(cloud.key, path.join(other.dir, 'blobs', blobName(rel)), tmp, r.len);
        if (hashFile(tmp, r.len) !== r.sha) throw new Error('incomplete');
      } catch {
        fs.rmSync(tmp, { force: true });
        result.pending++; // the cloud app has not finished bringing it
        continue;
      }
      if (l ? !untouched(l) : lstat(target)) {
        fs.rmSync(tmp, { force: true });
        result.pending++; // changed here while this pass was running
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
          update(rel, { abs: l.abs, ...m });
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
      update(rel, { abs: target, ...m });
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

  pruneCloudDir(blobsDir, wanted);
  if (!equal(previous?.files, files) || !equal(previous?.removed, removed)) {
    writeOwn(cloud.key, ownFile, { v: 1, machine: config.machine, at: new Date().toISOString(), files, removed }, P.sessionsMark());
  }
  const known = Object.fromEntries([...local].filter(([rel]) => isMemory(rel) || isMain(rel)).map(([rel, l]) => [rel, { abs: l.abs, sha: l.sha, mtimeMs: l.mtimeMs }]));
  writeJson(P.sessionsIndex(), { files: cache, resolved, shared, removed, known });

  const prev = readJson(P.sessionsLast(), null);
  const unseen = prev && !prev.seen && prev.conflicts?.length ? prev.conflicts : [];
  const conflicts = [...unseen, ...result.conflicts];
  writeJson(P.sessionsLast(), { at: new Date().toISOString(), pending: result.pending, conflicts, seen: conflicts.length === 0 });
  if (result.imported.length || result.exported.length || result.removed.length || result.conflicts.length) {
    log(`sessions: ${result.imported.length} received, ${result.exported.length} sent, ${result.removed.length} removed, ${result.conflicts.length} diverged, ${result.pending} pending`);
  }
  return { ...result, others: others.map((o) => ({ machine: o.machine, at: o.manifest.at })) };
}
