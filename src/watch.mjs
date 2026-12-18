// Background watcher: reacts in seconds to changes here and to what the other
// machines publish in the cloud folder.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { CloudUnavailable } from './cloud.mjs';
import { P, claudeDir, claudeJsonPath } from './paths.mjs';
import { remoteStamps, syncSessions } from './sessions.mjs';
import { ENTRY_DIRS, ROOT_FILES, snapshotLocal } from './snapshot.mjs';
import { loadConfig, log, sync } from './sync.mjs';
import { readJson, sha, stableStringify, writeJson } from './util.mjs';

const DELAY = 15 * 1000; // joins the writes of a conversation in progress
const POLL_INTERVAL = 10 * 1000;
const SESSIONS_FALLBACK = 5 * 60 * 1000;
const CONFIG_FALLBACK = 30 * 60 * 1000;
const RETRY_DELAY = 20 * 1000;
const HEARTBEAT_MAX_AGE = 60 * 1000;

export function recordError(err) {
  log(`error: ${err.message}`);
  const prev = readJson(P.lastError(), null);
  writeJson(P.lastError(), { since: prev?.since || new Date().toISOString(), message: err.message, area: err.area || 'config' });
}

export function watcherPid() {
  try {
    if (Date.now() - fs.statSync(P.watchPid()).mtimeMs > HEARTBEAT_MAX_AGE) return null;
    const pid = Number(fs.readFileSync(P.watchPid(), 'utf8').trim());
    if (!pid) return null;
    process.kill(pid, 0); // only checks that the process exists
    return pid;
  } catch {
    return null;
  }
}

export function stopWatcher() {
  const pid = watcherPid();
  if (pid && pid !== process.pid) {
    try {
      process.kill(pid);
    } catch {
      // already gone
    }
  }
  fs.rmSync(P.watchPid(), { force: true });
}

export function ensureWatcher(script) {
  if (process.env.CLAUDE_UNIFY_NO_WATCH || watcherPid()) return false;
  spawn(process.execPath, [script, 'watch'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  return true;
}

export function runWatcher() {
  if (watcherPid()) return;
  if (loadConfig().paused) return;
  fs.writeFileSync(P.watchPid(), String(process.pid));
  const owned = () => {
    try {
      return Number(fs.readFileSync(P.watchPid(), 'utf8')) === process.pid;
    } catch {
      return false;
    }
  };
  process.on('exit', () => {
    if (owned()) fs.rmSync(P.watchPid(), { force: true });
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));

  const guarded = (fn) => () => {
    try {
      fn();
    } catch (err) {
      if (!(err instanceof CloudUnavailable)) recordError(err);
    }
  };
  const hash = () => sha(stableStringify([...snapshotLocal()]));
  let lastConfig = null;
  let retryConfig = null;
  let retrySessions = null;
  const runSessions = guarded(() => {
    clearTimeout(retrySessions);
    const r = syncSessions();
    if (r.pending || r.skipped) retrySessions = setTimeout(runSessions, RETRY_DELAY);
  });
  const runConfig = guarded(() => {
    clearTimeout(retryConfig);
    const r = sync();
    if (r.pending || r.skipped) retryConfig = setTimeout(runConfig, RETRY_DELAY);
    lastConfig = hash();
  });
  const runConfigIfChanged = guarded(() => {
    if (hash() !== lastConfig) runConfig();
  });
  // Runs `fn` once, `DELAY` after the first event of a burst.
  const throttle = (fn) => {
    let timer = null;
    return () => {
      timer ||= setTimeout(() => {
        timer = null;
        fn();
      }, DELAY);
    };
  };
  const sessionsSoon = throttle(runSessions);
  const configSoon = throttle(runConfigIfChanged);
  const watch = (target, options, onChange) => {
    try {
      fs.watch(target, options, onChange).on('error', () => {});
    } catch {
      // folder does not exist here; the periodic pass covers it
    }
  };
  fs.mkdirSync(P.projects(), { recursive: true });
  watch(P.projects(), { recursive: true }, (_e, name) => {
    if (!name || !String(name).endsWith('.unify-tmp')) sessionsSoon();
  });
  watch(claudeDir(), {}, (_e, name) => {
    if (name === 'settings.json' || ROOT_FILES.includes(name)) configSoon();
    if (name === 'history.jsonl') sessionsSoon();
  });
  for (const dir of ENTRY_DIRS) watch(path.join(claudeDir(), dir), { recursive: true }, configSoon);
  watch(path.join(claudeDir(), 'plugins'), {}, (_e, name) => {
    if (name === 'installed_plugins.json' || name === 'known_marketplaces.json') configSoon();
  });
  fs.watchFile(claudeJsonPath(), { interval: POLL_INTERVAL }, configSoon);

  let stamps = { sessions: '', config: '' };
  const poll = guarded(() => {
    const config = loadConfig();
    // Paused, uninstalled, or replaced by a newer watcher.
    if (!owned() || config.paused) process.exit(0);
    fs.writeFileSync(P.watchPid(), String(process.pid)); // heartbeat
    const now = remoteStamps(config);
    const before = stamps;
    stamps = now;
    if (now.config !== before.config) runConfig();
    if (now.sessions !== before.sessions) runSessions();
  });
  runConfig();
  runSessions();
  poll();
  setInterval(poll, POLL_INTERVAL);
  setInterval(runSessions, SESSIONS_FALLBACK);
  setInterval(runConfig, CONFIG_FALLBACK);
}
