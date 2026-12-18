// Syncs configuration. Each machine publishes every item it holds with a version
// number; removals stay as markers. The highest version wins everywhere.
import fs from 'node:fs';
import path from 'node:path';
import { applyLocal, pruneBackups } from './apply.mjs';
import { newMachineId, openCloud, pruneCloudDir, readSealedJson, writeOwn, writtenByCopy } from './cloud.mjs';
import { setLang, t } from './i18n.mjs';
import { diff, filterMap, kindOf, makeExcluder, merge3, nameOf } from './merge.mjs';
import { writePack } from './pack.mjs';
import { P, claudeDir, fromPortable, setCloudRoot } from './paths.mjs';
import { isValidItem, maskSecrets, snapshotLocal } from './snapshot.mjs';
import { entryHash, equal, readJson, writeJson } from './util.mjs';

export function loadConfig() {
  const config = readJson(P.config(), null);
  if (config?.version !== 2) throw new Error(t('O claude-unify ainda não foi configurado nesta máquina. Rode /unify:setup.', 'claude-unify is not set up on this machine yet. Run /unify:setup.'));
  setLang(config.lang);
  setCloudRoot(config.cloudRoot);
  // The Claude folder chosen at setup is the one synced, whoever starts the program.
  if (config.claudeDir) process.env.CLAUDE_CONFIG_DIR = config.claudeDir;
  else if (config.claudeDir === null) delete process.env.CLAUDE_CONFIG_DIR;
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

export function clearError(area) {
  if (readJson(P.lastError(), null)?.area === area) fs.rmSync(P.lastError(), { force: true });
}

// Too much gone at once looks like an accident, not like a choice.
export const tooManyGone = (gone, total) => (gone >= 5 && gone > total / 2) || (gone >= 3 && gone === total);

// Another computer is using this id: this one takes a new one.
export function changeMachineId(config) {
  const machine = newMachineId(config.machine.replace(/-[0-9a-f]{4}$/, ''));
  log(`machine id ${config.machine} is used by a copy of this computer; now ${machine}`);
  writeJson(P.config(), { ...readJson(P.config(), {}), machine });
  return { ...config, machine };
}

const STALE_LOCK_MS = 2 * 60 * 60 * 1000;
const UNWRITTEN_LOCK_MS = 10 * 1000;
function isStale(file) {
  const age = Date.now() - fs.statSync(file).mtimeMs;
  const pid = Number(fs.readFileSync(file, 'utf8'));
  if (!pid) return age > UNWRITTEN_LOCK_MS;
  try {
    process.kill(pid, 0); // only checks that the process exists
  } catch (err) {
    if (err.code === 'ESRCH') return true;
  }
  return age > STALE_LOCK_MS;
}
export function acquireLock(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    if (isStale(file)) fs.rmSync(file, { force: true });
  } catch {
    // no lock
  }
  try {
    fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
    return () => {
      if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === String(process.pid)) fs.rmSync(file, { force: true });
    };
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
  } catch (err) {
    err.area = 'config';
    throw err;
  } finally {
    release();
  }
}

const fold = (s) => s.normalize('NFC').toLowerCase();
// Where names ignore letter case, `MySkill` and `myskill` are one folder. Follows the
// name the others use, so that removing one name never takes the other away.
function alignNames({ local, winners, base, dryRun }) {
  const mineByFold = new Map([...local.keys()].filter((id) => kindOf(id) === 'file').map((id) => [fold(id), id]));
  const duplicates = [];
  const at = (id) => path.join(claudeDir(), nameOf(id));
  for (const [id, w] of winners) {
    const mine = mineByFold.get(fold(id));
    if (w.deleted || local.has(id) || !mine || !fs.existsSync(at(id))) continue;
    if (base && equal(base.get(id), w.value)) continue; // renamed here
    const other = winners.get(mine);
    if (other && !other.deleted && mine < id) {
      duplicates.push(id);
      continue;
    }
    if (!dryRun) fs.renameSync(at(mine), at(id));
    local.set(id, local.get(mine));
    local.delete(mine);
  }
  return duplicates;
}

function syncOnce({ dryRun, confirmRemovals, config: given }) {
  let config = given;
  let cloud = openCloud(config);
  if (!dryRun && writtenByCopy(cloud.key, path.join(cloud.ownDir, 'config.bin'), P.configMark())) {
    config = changeMachineId(config);
    cloud = openCloud(config);
  }
  const { secrets } = cloud.options;
  const excluded = makeExcluder(config.exclude);
  // An item that cannot be synced now is left alone everywhere: it is not a removal.
  const held = new Map();
  const snapshot = snapshotLocal({ secrets, onSkip: (id, reason) => !excluded(id) && held.set(id, reason) });
  const keep = (id) => !excluded(id) && !held.has(id) && (secrets || !id.startsWith('settings.env.'));
  const saved = readJson(P.base(), null);
  const ownVersions = filterMap(new Map(Object.entries(saved?.versions || {})), keep);
  const base = saved ? filterMap(new Map(Object.entries(saved.values)), keep) : null;
  const local = filterMap(snapshot, keep);

  if (base && !confirmRemovals) {
    const gone = [...base.keys()].filter((id) => !local.has(id)).length;
    if (tooManyGone(gone, base.size)) {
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
  const duplicates = alignNames({ local, winners, base, dryRun });
  // The same path can be written in two ways (Windows and the others): not a change.
  for (const [id, w] of winners) {
    const mine = local.get(id);
    if (mine && !w.deleted && !equal(mine, w.value) && equal(fromPortable(mine), fromPortable(w.value))) local.set(id, w.value);
  }
  const remote = new Map([...winners].filter(([, v]) => !v.deleted).map(([id, v]) => [id, v.value]));
  const { merged, conflicts } = merge3({ base, local, remote });
  for (const id of duplicates) merged.delete(id);
  const localOps = diff(local, merged);
  const published = new Map([...ownVersions].filter(([, v]) => !v.deleted).map(([id, v]) => [id, v.value]));
  const sendOps = diff(published, merged).filter((o) => equal(o.to, local.get(o.id)));
  if (dryRun) return { dryRun: true, localOps, sendOps, conflicts, firstSync: !base, others: cloud.others.length, held: [...held] };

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

  for (const id of held.keys()) {
    if (saved?.versions?.[id]) versions[id] = saved.versions[id];
    if (saved?.values?.[id]) values.set(id, saved.values[id]);
  }

  const packs = publish(cloud, config, versions, at, saved?.packs || {});
  writeJson(P.base(), { values: Object.fromEntries(values), versions, packs });
  clearError('config');
  pruneBackups();
  return { ...report({ config, at, done, failed, conflicts, sendOps }), held: [...held] };
}

// Contents go first, the list goes last: a listed file is already on its way. `known`
// has the size of each package written whole; another size means it was cut short.
function publish(cloud, config, versions, at, known) {
  const packs = {};
  const filesDir = path.join(cloud.ownDir, 'files');
  fs.mkdirSync(filesDir, { recursive: true });
  const wanted = new Set();
  for (const [id, v] of Object.entries(versions)) {
    if (v.deleted || kindOf(id) !== 'file') continue;
    const name = `${v.value.hash}.pack`;
    wanted.add(name);
    const src = path.join(claudeDir(), nameOf(id));
    const dst = path.join(filesDir, name);
    const size = () => (fs.existsSync(dst) ? fs.statSync(dst).size : -1);
    if (size() !== known[name]) {
      if (!equal(entryHash(src), v.value)) continue;
      writePack(cloud.key, src, dst);
    }
    packs[name] = size();
  }
  const file = path.join(cloud.ownDir, 'config.bin');
  if (!equal(readSealedJson(cloud.key, file)?.items, versions)) {
    writeOwn(cloud.key, file, { v: 1, machine: config.machine, at, items: versions }, P.configMark());
  }
  pruneCloudDir(filesDir, wanted);
  return packs;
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
