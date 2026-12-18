import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'unify.mjs');
const FAKE = path.join(ROOT, 'test', 'fixtures', 'fake-claude.mjs');

export const read = (f, d) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : d);
export const write = (f, v) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v, null, 2));
};

// A cloud folder and machines whose homes are fake: the real ~/.claude is never touched.
export function world() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'unify-test-')));
  const cloud = path.join(tmp, 'cloud');
  fs.mkdirSync(cloud);
  const machine = (name) => {
    const home = path.join(tmp, 'Users', name);
    fs.mkdirSync(home, { recursive: true });
    const c = (...p) => path.join(home, '.claude', ...p);
    const spawn = (args, extra = {}) => {
      const env = { ...process.env, CLAUDE_UNIFY_HOME: home, CLAUDE_UNIFY_CLAUDE_BIN: FAKE, CLAUDE_UNIFY_NO_WATCH: '1', CLAUDE_UNIFY_LANG: 'en' };
      for (const k of ['CLAUDE_CONFIG_DIR', 'CLAUDE_UNIFY_DIR', 'CLAUDECODE']) delete env[k];
      Object.assign(env, extra);
      return spawnSync(process.execPath, [BIN, ...args], { env, encoding: 'utf8' });
    };
    const run = (...args) => {
      const r = spawn(args);
      assert.equal(r.status, 0, `unify ${args.join(' ')} failed:\n${r.stdout}\n${r.stderr}`);
      return r.stdout;
    };
    const setup = (...args) => run('setup', '--folder', cloud, '--name', name, '--no-schedule', '--no-watch', ...args);
    const unify = (...p) => path.join(home, '.claude-unify', ...p);
    const ownCloud = () => path.join(cloud, 'ClaudeUnify', 'machines', read(unify('config.json')).machine);
    return { name, home, c, spawn, run, setup, ownCloud, unify, json: path.join(home, '.claude.json') };
  };
  return { tmp, cloud, machine };
}

export function allText(dir) {
  return fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, String(f)))
    .filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f, 'latin1')).join('\n');
}
