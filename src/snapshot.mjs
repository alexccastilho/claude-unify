import fs from 'node:fs';
import path from 'node:path';
import { safeRelative } from './pack.mjs';
import { P, claudeDir, claudeJsonPath, toPortable } from './paths.mjs';
import { entryHash, isPlainObject, isTooLarge, listFiles, readJson } from './util.mjs';

// settings.json keys handled by the plugin: and marketplace: items.
const MANAGED_SETTINGS = new Set(['enabledPlugins', 'extraKnownMarketplaces']);
export const ENTRY_DIRS = ['skills', 'agents', 'commands', 'output-styles', 'rules', 'hooks', 'scripts'];
// `skills/synced` is managed by the claude.ai account itself.
const SKIP_ENTRIES = { skills: new Set(['synced']) };
export const ROOT_FILES = ['CLAUDE.md', 'keybindings.json', 'statusline.sh', 'statusline.ps1', 'statusline.js', 'statusline.mjs', 'statusline.py'];
// This plugin is installed by hand on each machine: removing it here must not remove it there.
const SELF = new Set(['plugin:unify@claude-unify', 'marketplace:claude-unify']);
export const MASK = '{{SECRET}}';

export function flattenSettings(obj, prefix = []) {
  const out = [];
  for (const [k, v] of Object.entries(obj || {})) {
    if (prefix.length === 0 && MANAGED_SETTINGS.has(k)) continue;
    const p = [...prefix, k];
    // An empty object says nothing, and as an item it would clash with its first key.
    if (isPlainObject(v)) out.push(...flattenSettings(v, p));
    else out.push([p, v]);
  }
  return out;
}

export const settingId = (parts) => `settings.${parts.join('.')}`;

// With secrets off, MCP passwords and tokens never leave the machine, only their names.
export function maskSecrets(cfg) {
  const out = { ...cfg };
  for (const field of ['env', 'headers']) {
    if (isPlainObject(out[field])) out[field] = Object.fromEntries(Object.keys(out[field]).map((k) => [k, MASK]));
  }
  return out;
}

export function fillSecrets(cfg, current) {
  const out = { ...cfg };
  for (const field of ['env', 'headers']) {
    if (!isPlainObject(out[field])) continue;
    out[field] = Object.fromEntries(Object.entries(out[field]).map(([k, v]) => [k, v === MASK ? current?.[field]?.[k] ?? '' : v]));
  }
  return out;
}

const NAME_OK = /^[^\s-][^\x00-\x1f]*$/;
// Ids come from other machines, so each one is checked before it can touch a path or a command.
export function isValidItem(id, value) {
  if (SELF.has(id)) return false;
  if (id.startsWith('settings.')) {
    if (value === undefined) return true;
    return Array.isArray(value?.path) && value.path.length > 0 && value.path.every((p) => typeof p === 'string') &&
      !value.path.some((p) => ['__proto__', 'constructor', 'prototype'].includes(p)) &&
      !MANAGED_SETTINGS.has(value.path[0]) && settingId(value.path) === id && value.value !== undefined && !isPlainObject(value.value);
  }
  const i = id.indexOf(':');
  const kind = id.slice(0, i);
  const name = id.slice(i + 1);
  if (kind === 'file') {
    if (value !== undefined && !(/^[0-9a-f]{64}$/.test(value?.hash) && ['file', 'dir'].includes(value.type))) return false;
    if (ROOT_FILES.includes(name)) return true;
    const parts = name.split('/');
    return parts.length === 2 && ENTRY_DIRS.includes(parts[0]) && safeRelative(name) &&
      !parts[1].startsWith('.') && !SKIP_ENTRIES[parts[0]]?.has(parts[1]);
  }
  return ['plugin', 'marketplace', 'mcp'].includes(kind) && NAME_OK.test(name);
}

// `onSkip` is told about files and folders that cannot be synced now, and why.
export function snapshotLocal({ secrets = true, onSkip = () => {} } = {}) {
  const items = new Map();
  const settings = readJson(P.settings(), {});
  for (const [name, mk] of Object.entries(readJson(P.knownMarketplaces(), {}))) {
    if (mk?.source) items.set(`marketplace:${name}`, { source: toPortable(mk.source) });
  }
  for (const [id, entries] of Object.entries(readJson(P.installedPlugins(), {}).plugins || {})) {
    const list = Array.isArray(entries) ? entries : [entries];
    if (list.some((e) => (e.scope || 'user') === 'user')) items.set(`plugin:${id}`, { enabled: settings.enabledPlugins?.[id] === true });
  }
  for (const [name, cfg] of Object.entries(readJson(claudeJsonPath(), {}).mcpServers || {})) {
    items.set(`mcp:${name}`, toPortable(secrets ? cfg : maskSecrets(cfg)));
  }
  for (const [parts, value] of flattenSettings(settings)) {
    if (!secrets && parts[0] === 'env') continue;
    items.set(settingId(parts), { path: parts, value: toPortable(value) });
  }
  const root = claudeDir();
  const addFile = (rel) => {
    const p = path.join(root, rel);
    const id = `file:${rel}`;
    try {
      if (isTooLarge(p)) return onSkip(id, 'large');
      if (fs.existsSync(p) && fs.statSync(p).isDirectory() && !listFiles(p).every(safeRelative)) return onSkip(id, 'name');
      const h = entryHash(p);
      if (h) items.set(id, h);
    } catch {
      onSkip(id, 'unreadable'); // in use or changing right now
    }
  };
  ROOT_FILES.forEach(addFile);
  for (const dir of ENTRY_DIRS) {
    let names = [];
    try {
      names = fs.readdirSync(path.join(root, dir));
    } catch {
      // folder does not exist on this machine
    }
    for (const name of names) addFile(`${dir}/${name}`);
  }
  for (const [id, value] of items) if (!isValidItem(id, value)) items.delete(id);
  return items;
}
