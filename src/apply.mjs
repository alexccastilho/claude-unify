import fs from 'node:fs';
import path from 'node:path';
import { marketplaceSourceArgs, runClaude } from './claude-cli.mjs';
import { t } from './i18n.mjs';
import { kindOf, nameOf } from './merge.mjs';
import { readPack } from './pack.mjs';
import { P, claudeDir, claudeJsonPath, fromPortable, unifyDir } from './paths.mjs';
import { fillSecrets } from './snapshot.mjs';
import { copyEntry, isPlainObject, moveEntry, readJson, removeEntry, timestamp, writeJson } from './util.mjs';

// The cloud app has not finished bringing the content: try again later, not a failure.
export class Pending extends Error {}

// Marketplaces before plugins when installing; the reverse when removing. Files are
// removed before others arrive, because two names can be the same file on this disk.
const RANK = { marketplace: 0, plugin: 1, mcp: 2, settings: 3, file: 4 };
const order = (o) => (o.op !== 'remove' ? RANK[kindOf(o.id)] : kindOf(o.id) === 'file' ? 3.5 : 20 - RANK[kindOf(o.id)]);

function claude(args) {
  const r = runClaude(args);
  if (!r.ok) throw new Error(r.err || `claude ${args.slice(0, 2).join(' ')}`);
}

function applyMarketplace(o) {
  const name = nameOf(o.id);
  if (o.op === 'remove') return claude(['plugin', 'marketplace', 'remove', name]);
  const args = marketplaceSourceArgs(fromPortable(o.to.source));
  if (!args) throw new Error(t('tipo de fonte não suportado', 'unsupported source type'));
  // Also right for an update: adding a known name changes its source and keeps its
  // plugins, while removing it first would uninstall them. Claude Code refuses it while
  // settings.json still declares the old source.
  const declare = (source) => {
    const settings = readJson(P.settings(), {});
    const entry = settings.extraKnownMarketplaces?.[name];
    if (!isPlainObject(entry)) return undefined;
    const before = entry.source;
    entry.source = source;
    writeJson(P.settings(), settings);
    return before;
  };
  const before = declare(fromPortable(o.to.source));
  try {
    claude(['plugin', 'marketplace', 'add', ...args]);
  } catch (err) {
    if (before) declare(before);
    throw err;
  }
}

function applyPlugin(o) {
  const id = nameOf(o.id);
  if (o.op === 'remove') return claude(['plugin', 'uninstall', id, '--scope', 'user']);
  if (o.op === 'add') claude(['plugin', 'install', id, '--scope', 'user']);
  const wasEnabled = o.op === 'add' ? true : o.from.enabled;
  if (o.to.enabled !== wasEnabled) claude(['plugin', o.to.enabled ? 'enable' : 'disable', id, '--scope', 'user']);
}

function applyMcp(o) {
  const name = nameOf(o.id);
  const current = readJson(claudeJsonPath(), {}).mcpServers?.[name];
  if (o.op !== 'add') claude(['mcp', 'remove', name, '-s', 'user']);
  if (o.op === 'remove') return;
  const add = (cfg) => claude(['mcp', 'add-json', name, JSON.stringify(cfg), '-s', 'user']);
  try {
    add(fillSecrets(fromPortable(o.to), current));
  } catch (err) {
    if (current) add(current); // without this, the next sync would read it as removed here
    throw err;
  }
}

function setPath(obj, parts, value) {
  let cur = obj;
  for (const k of parts.slice(0, -1)) {
    if (!isPlainObject(cur[k])) cur[k] = {};
    cur = cur[k];
  }
  cur[parts.at(-1)] = value;
}

function deletePath(obj, parts) {
  const chain = [obj];
  for (const k of parts.slice(0, -1)) {
    if (!isPlainObject(chain.at(-1)[k])) return;
    chain.push(chain.at(-1)[k]);
  }
  delete chain.at(-1)[parts.at(-1)];
  for (let i = chain.length - 1; i > 0 && Object.keys(chain[i]).length === 0; i--) delete chain[i - 1][parts[i - 1]];
}

function applySettings(ops) {
  // Read again: the `claude plugin` commands above also change settings.json.
  const settings = readJson(P.settings(), {});
  // Removals first: a value can give place to an object with the same name.
  for (const o of ops) if (o.op === 'remove') deletePath(settings, o.from.path);
  for (const o of ops) if (o.op !== 'remove') setPath(settings, o.to.path, fromPortable(o.to.value));
  writeJson(P.settings(), settings);
}

function applyFile(o, { key, others }, backupDir) {
  const rel = nameOf(o.id);
  const local = path.join(claudeDir(), rel);
  const tmp = path.join(unifyDir(), 'tmp', `${process.pid}`);
  try {
    if (o.op !== 'remove') {
      const ready = others.some((other) => {
        fs.rmSync(tmp, { recursive: true, force: true });
        try {
          readPack(key, path.join(other.dir, 'files', `${o.to.hash}.pack`), tmp, o.to);
          return true;
        } catch {
          return false;
        }
      });
      if (!ready) throw new Pending(t('conteúdo ainda chegando pela nuvem', 'content still arriving from the cloud'));
    }
    const backup = path.join(backupDir, rel);
    if (o.op === 'remove') return moveEntry(local, backup);
    const existed = fs.existsSync(local);
    if (existed) copyEntry(local, backup);
    try {
      copyEntry(tmp, local);
    } catch (err) {
      // Half an update would be sent to the others as an edit made here.
      try {
        if (existed) copyEntry(backup, local);
        else removeEntry(local);
      } catch {
        // the same file is still in use
      }
      throw err;
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function backupConfig(backupDir) {
  for (const file of [P.settings(), claudeJsonPath(), P.installedPlugins(), P.knownMarketplaces()]) {
    if (!fs.existsSync(file)) continue;
    fs.mkdirSync(path.join(backupDir, 'config'), { recursive: true });
    fs.copyFileSync(file, path.join(backupDir, 'config', path.basename(file)));
  }
}

// Failures do not stop the other items.
export function applyLocal(ops, cloud) {
  const done = [];
  const failed = [];
  const backupDir = path.join(P.backups(), timestamp());
  const sorted = [...ops].sort((a, b) => order(a) - order(b));
  if (sorted.some((o) => kindOf(o.id) !== 'file')) backupConfig(backupDir);
  const settingsOps = sorted.filter((o) => kindOf(o.id) === 'settings');
  const run = { marketplace: applyMarketplace, plugin: applyPlugin, mcp: applyMcp, file: (o) => applyFile(o, cloud, backupDir), settings: () => applySettings(settingsOps) };
  for (const o of sorted) {
    const kind = kindOf(o.id);
    if (kind === 'settings' && o !== settingsOps[0]) continue;
    const group = kind === 'settings' ? settingsOps : [o];
    try {
      run[kind](o);
      done.push(...group);
    } catch (err) {
      failed.push(...group.map((g) => ({ ...g, error: err.message, pending: err instanceof Pending })));
    }
  }
  return { done, failed };
}

export function pruneBackups(maxAgeDays = 30) {
  const limit = Date.now() - maxAgeDays * 86400000;
  let names = [];
  try {
    names = fs.readdirSync(P.backups());
  } catch {
    return;
  }
  for (const name of names) {
    const p = path.join(P.backups(), name);
    if (fs.statSync(p).mtimeMs < limit) fs.rmSync(p, { recursive: true, force: true });
  }
}
