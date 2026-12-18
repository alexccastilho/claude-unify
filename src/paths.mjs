import os from 'node:os';
import path from 'node:path';

// Every function reads the environment on each call, so tests can use fake homes.
export const homeDir = () => process.env.CLAUDE_UNIFY_HOME || os.homedir();
export const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(homeDir(), '.claude');
export const claudeJsonPath = () => path.join(process.env.CLAUDE_CONFIG_DIR || homeDir(), '.claude.json');
export const unifyDir = () => process.env.CLAUDE_UNIFY_DIR || path.join(homeDir(), '.claude-unify');

const own = (name) => () => path.join(unifyDir(), name);
const claude = (...parts) => () => path.join(claudeDir(), ...parts);
export const P = {
  config: own('config.json'),
  base: own('sync-base.json'),
  app: own('app'),
  log: own('sync.log'),
  lastRun: own('last-run.json'),
  lastError: own('last-error.json'),
  lock: own('sync.lock'),
  backups: own('backups'),
  sessionsIndex: own('sessions-state.json'),
  sessionsLast: own('sessions-last.json'),
  sessionsLock: own('sessions.lock'),
  // Marks of what this computer last wrote in the cloud.
  configMark: own('mark-config.json'),
  sessionsMark: own('mark-sessions.json'),
  watchPid: own('watch.pid'),
  tip: own('tip-shown'),
  projects: claude('projects'),
  history: claude('history.jsonl'),
  settings: claude('settings.json'),
  installedPlugins: claude('plugins', 'installed_plugins.json'),
  knownMarketplaces: claude('plugins', 'known_marketplaces.json'),
};

const isWin = process.platform === 'win32';
let cloudRoot = null;
export const setCloudRoot = (dir) => {
  cloudRoot = dir || null;
};

// Spellings of a folder that are swapped for placeholders, so the same value
// works with other user names, drive letters and cloud folder locations.
function variants(name, dir) {
  if (!dir) return [];
  if (!isWin) return [[`{{${name}_POSIX}}`, dir], [`{{${name}}}`, dir], [`{{${name}_MSYS}}`, dir]];
  const posix = dir.replace(/\\/g, '/');
  const out = [[`{{${name}}}`, posix.replace(/\//g, '\\')], [`{{${name}_POSIX}}`, posix]];
  const m = /^([A-Za-z]):\//.exec(posix);
  out.push([`{{${name}_MSYS}}`, m ? `/${m[1].toLowerCase()}${posix.slice(2)}` : posix]);
  return out;
}
const allVariants = (home, cloud) => [...variants('CLOUD', cloud), ...variants('HOME', home)];
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function toPortableString(str, home = homeDir(), cloud = cloudRoot) {
  const seen = new Set();
  const list = allVariants(home, cloud)
    .filter(([, real]) => (seen.has(real) ? false : seen.add(real)))
    .sort((a, b) => b[1].length - a[1].length);
  let out = str;
  for (const [placeholder, real] of list) {
    out = out.replace(new RegExp(`${escapeRe(real)}(?=$|[\\\\/"'\\s])`, isWin ? 'gi' : 'g'), () => placeholder);
  }
  return out;
}

export function fromPortableString(str, home = homeDir(), cloud = cloudRoot) {
  let out = str;
  if (!isWin) out = out.replace(/(\{\{(?:HOME|CLOUD)\}\})(\\[^"'\s]*)/g, (_, p, rest) => p + rest.replace(/\\/g, '/'));
  for (const [placeholder, real] of allVariants(home, cloud)) out = out.split(placeholder).join(real);
  return out;
}

function deepMapStrings(value, fn) {
  if (typeof value === 'string') return fn(value);
  if (Array.isArray(value)) return value.map((v) => deepMapStrings(v, fn));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deepMapStrings(v, fn)]));
  }
  return value;
}
export const toPortable = (value) => deepMapStrings(value, (s) => toPortableString(s));
export const fromPortable = (value) => deepMapStrings(value, (s) => fromPortableString(s));
