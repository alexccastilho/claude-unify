import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { P, unifyDir } from './paths.mjs';
import { readJson, timestamp, writeJson } from './util.mjs';

export const SOURCE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LEGACY_HOOK = '.claude-unify/app/bin/unify.mjs';
export const TASK_NAME = 'ClaudeUnifySync';
export const appScript = () => path.join(P.app(), 'bin', 'unify.mjs');

const version = (dir) => readJson(path.join(dir, 'package.json'), {}).version;
export const appOutdated = () => path.resolve(P.app()) !== SOURCE_ROOT && version(P.app()) !== version(SOURCE_ROOT);

// The watcher and the scheduled task run from this copy, whose path does not change
// when the plugin is updated.
export function installApp() {
  const dest = P.app();
  if (path.resolve(dest) === SOURCE_ROOT) return;
  fs.rmSync(dest, { recursive: true, force: true });
  for (const part of ['bin', 'src', 'package.json']) fs.cpSync(path.join(SOURCE_ROOT, part), path.join(dest, part), { recursive: true });
}

// Version 1 wrote its hooks in settings.json; now they come with the plugin.
export function removeLegacyInstall() {
  const config = readJson(P.config(), null);
  if (config && config.version !== 2) fs.copyFileSync(P.config(), path.join(unifyDir(), `config-v1-${timestamp()}.json`));
  const settings = readJson(P.settings(), {});
  if (!settings.hooks) return;
  let changed = false;
  for (const [event, entries] of Object.entries(settings.hooks)) {
    if (!Array.isArray(entries)) continue;
    const kept = entries.filter((e) => !e?.hooks?.some((h) => h.command?.includes(LEGACY_HOOK)));
    if (kept.length === entries.length) continue;
    changed = true;
    if (kept.length) settings.hooks[event] = kept;
    else delete settings.hooks[event];
  }
  if (!changed) return;
  if (!Object.keys(settings.hooks).length) delete settings.hooks;
  writeJson(P.settings(), settings);
}

// Windows only. Elsewhere the watcher starts together with Claude Code.
export function installSchedule(minutes) {
  if (process.platform !== 'win32') return { ok: true, skipped: true };
  const run = `conhost.exe --headless "${process.execPath}" "${appScript()}" tick --quiet`;
  const r = spawnSync('schtasks', ['/Create', '/F', '/SC', 'MINUTE', '/MO', String(minutes), '/TN', TASK_NAME, '/TR', run], { encoding: 'utf8', windowsHide: true });
  if (r.status === 0) {
    // By default Windows does not run tasks on battery, which would stop the sync on a laptop.
    spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      `$t = Get-ScheduledTask -TaskName '${TASK_NAME}'; $t.Settings.DisallowStartIfOnBatteries = $false; $t.Settings.StopIfGoingOnBatteries = $false; Set-ScheduledTask -InputObject $t | Out-Null`,
    ], { windowsHide: true });
  }
  return { ok: r.status === 0, err: (r.stderr || r.stdout || '').trim() };
}

export function uninstallSchedule() {
  if (process.platform === 'win32') spawnSync('schtasks', ['/Delete', '/F', '/TN', TASK_NAME], { windowsHide: true });
}
