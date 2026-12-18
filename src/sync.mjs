// Syncs configuration. Each machine publishes every item it holds with a version
// number; removals stay as markers. The highest version wins everywhere.
import fs from 'node:fs';
import path from 'node:path';
import { applyLocal, pruneBackups } from './apply.mjs';
import { openCloud, pruneCloudDir, readSealedJson, writeSealedJson } from './cloud.mjs';
import { setLang, t } from './i18n.mjs';
import { diff, filterMap, kindOf, makeExcluder, merge3, nameOf } from './merge.mjs';
import { writePack } from './pack.mjs';
import { P, claudeDir, setCloudRoot } from './paths.mjs';
import { isValidItem, maskSecrets, snapshotLocal } from './snapshot.mjs';
import { entryHash, equal, readJson, writeJson } from './util.mjs';

export function loadConfig() {
  const config = readJson(P.config(), null);
  if (config?.version !== 2) throw new Error(t('O claude-unify ainda não foi configurado nesta máquina. Rode /unify:setup.', 'claude-unify is not set up on this machine yet. Run /unify:setup.'));
  setLang(config.lang);
  setCloudRoot(config.cloudRoot);
  return { exclude: [], roots: {}, ...config };
}

export function log(message) {
  const file = P.log();
  try {
    if (fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, `${file}.1`);
  } catch {
    // no log yet
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `[${new Date().toISOString()}] ${message}\n`);
}

const STALE_LOCK_MS = 15 * 60 * 1000;
export function acquireLock(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    if (Date.now() - fs.statSync(file).mtimeMs > STALE_LOCK_MS) fs.rmSync(file, { force: true });
  } catch {
    // no lock
  }
  try {
    fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
    return () => fs.rmSync(file, { force: true });
  } catch {
    return null;
  }
}

export const describeOp = (o) => `${{ add: '+', update: '~', remove: '-' }[o.op]} ${o.id}`;

const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// Total order, so every machine picks the same winner.
export const newer = (a, b) => !b || (a.rev - b.rev || order(a.at, b.at) || order(a.by, b.by)) > 0;

const validVersion = (v) =>
  v && Number.isSafeInteger(v.rev) && v.rev > 0 && typeof v.at === 'string' && typeof v.by === 'string' && (v.deleted === true || v.value !== undefined);

export function sync({ dryRun = false, confirmRemovals = false, config = loadConfig() } = {}) {
  if (dryRun) return syncOnce({ dryRun, confirmRemovals, config });
  const release = acquireLock(P.lock());
  if (!release) return { skipped: t('Outra sincronização já está em andamento.', 'Another sync is already running.') };
  try {
    return syncOnce({ dryRun, confirmRemovals, config });
  } finally {
    release();
  }
}

function syncOnce({ dryRun, confirmRemovals, config }) {
  const cloud = openCloud(config);
  const { secrets } = cloud.options;
  const excluded = makeExcluder(config.exclude);
  // An item over the limit is left alone everywhere: it is not a removal.
  const large = [];
  const snapshot = snapshotLocal({ secrets, onLarge: (id) => large.push(id) });
  const keep = (id) => !excluded(id) && !large.includes(id) && (secrets || !id.startsWith('settings.env.'));
  const saved = readJson(P.base(), null);
  const ownVersions = filterMap(new Map(Object.entries(saved?.versions || {})), keep);
  const base = saved ? filterMap(new Map(Object.entries(saved.values)), keep) : null;
  const local = filterMap(snapshot, keep);

  if (base && !confirmRemovals) {
    const gone = [...base.keys()].filter((id) => !local.has(id)).length;
    if (gone >= 10 && gone > base.size / 2) {
      throw new Error(t(`${gone} de ${base.size} itens sumiram desta máquina. Por segurança, nada foi sincronizado. Se a remoção foi de propósito, rode \`unify sync --confirm-removals\`.`,
        `${gone} of ${base.size} items disappeared from this machine. Nothing was synced, to be safe. If you removed them on purpose, run \`unify sync --confirm-removals\`.`));
    }
  }

  const winners = new Map(ownVersions);
  for (const other of cloud.others) {
    const items = readSealedJson(cloud.key, path.join(other.dir, 'config.bin'))?.items || {};
    for (const [id, v] of Object.entries(items)) {
      if (!validVersion(v) || !keep(id) || !isValidItem(id, v.deleted ? undefined : v.value)) continue;
      const value = !v.deleted && !secrets && kindOf(id) === 'mcp' ? maskSecrets(v.value) : v.value;
      if (newer(v, winners.get(id))) winners.set(id, { ...v, value });
    }
  }
  const remote = new Map([...winners].filter(([, v]) => !v.deleted).map(([id, v]) => [id, v.value]));
  const { merged, conflicts } = merge3({ base, local, remote });
  const localOps = diff(local, merged);
  const published = new Map([...ownVersions].filter(([, v]) => !v.deleted).map(([id, v]) => [id, v.value]));
  const sendOps = diff(published, merged).filter((o) => equal(o.to, local.get(o.id)));
  if (dryRun) return { dryRun: true, localOps, sendOps, conflicts, firstSync: !base, others: cloud.others.length, large };

  const { done, failed } = applyLocal(localOps, cloud);
  const failedIds = new Set(failed.map((f) => f.id));

  // A failed item keeps the local value as base, so the next run tries it again.
  const values = new Map(merged);
  const versions = {};
  const at = new Date().toISOString();
  for (const id of [...new Set([...winners.keys(), ...merged.keys()])].sort()) {
    if (failedIds.has(id)) {
      if (local.has(id)) values.set(id, local.get(id));
      else values.delete(id);
      if (ownVersions.has(id)) versions[id] = ownVersions.get(id);
      continue;
    }
    const w = winners.get(id);
    const value = merged.get(id);
    if (w && (w.deleted ? value === undefined : equal(w.value, value))) versions[id] = w;
    else versions[id] = { rev: (w?.rev || 0) + 1, at, by: config.machine, ...(value === undefined ? { deleted: true } : { value }) };
  }

  publish(cloud, config, versions, at);
  writeJson(P.base(), { values: Object.fromEntries(values), versions });
  fs.rmSync(P.lastError(), { force: true });
  pruneBackups();
  return { ...report({ config, at, done, failed, conflicts, sendOps }), large };
}

// Contents go first, the list goes last: a listed file is already on its way.
function publish(cloud, config, versions, at) {
  const filesDir = path.join(cloud.ownDir, 'files');
  fs.mkdirSync(filesDir, { recursive: true });
  const wanted = new Set();
  for (const [id, v] of Object.entries(versions)) {
    if (v.deleted || kindOf(id) !== 'file') continue;
    const name = `${v.value.hash}.pack`;
    wanted.add(name);
    const src = path.join(claudeDir(), nameOf(id));
    if (!fs.existsSync(path.join(filesDir, name)) && equal(entryHash(src), v.value)) writePack(cloud.key, src, path.join(filesDir, name));
  }
  const file = path.join(cloud.ownDir, 'config.bin');
  if (!equal(readSealedJson(cloud.key, file)?.items, versions)) {
    writeSealedJson(cloud.key, file, { v: 1, machine: config.machine, at, items: versions });
  }
  pruneCloudDir(filesDir, wanted);
}

function report({ config, at, done, failed, conflicts, sendOps }) {
  const real = failed.filter((f) => !f.pending);
  const summary = {
    at,
    machine: config.machine,
    applied: done.map(describeOp),
    sent: sendOps.map(describeOp),
    failed: real.map((f) => ({ op: describeOp(f), error: f.error })),
    pending: failed.length - real.length,
    conflicts,
    seen: false,
  };
  if (summary.applied.length || summary.sent.length || real.length) {
    const prev = readJson(P.lastRun(), null);
    // An unseen notice accumulates until the user opens a session.
    writeJson(P.lastRun(), prev && !prev.seen ? { ...summary, applied: [...prev.applied, ...summary.applied] } : summary);
    log(`config: ${done.length} applied, ${sendOps.length} sent, ${real.length} failed, ${summary.pending} pending, ${conflicts.length} conflicts` +
      real.map((f) => `\n  ${describeOp(f)}: ${f.error}`).join(''));
  }
  return summary;
}
