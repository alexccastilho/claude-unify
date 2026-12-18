// One test per way of losing data that a review found.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { slugify } from '../src/sessions.mjs';
import { allText, read, world, write } from './helpers.mjs';

const ignoresCase = fs.existsSync(import.meta.filename.toUpperCase());
const isWin = process.platform === 'win32';

function pair(seed = () => {}) {
  const w = world();
  const a = w.machine('anna');
  const b = w.machine('ben');
  write(a.c('skills', 's1', 'SKILL.md'), 'v1\n');
  seed(a, b);
  a.setup('--first');
  b.setup();
  a.run('sync');
  return { ...w, a, b, round: (n = 2) => { for (let i = 0; i < n; i++) for (const m of [a, b]) m.run('sync'); } };
}
const settings = (m) => read(m.c('settings.json'), {});
const project = (m, name, ...rest) => m.c('projects', slugify(path.join(m.home, name)), ...rest);
const old = (f, minutes = 10) => fs.utimesSync(f, new Date(Date.now() - minutes * 60000), new Date(Date.now() - minutes * 60000));

test('adding the first key to an empty settings object keeps it', () => {
  const { a, b, round } = pair((x, y) => {
    write(x.c('settings.json'), { env: {}, hooks: {}, model: 'm' });
    write(y.c('settings.json'), { env: { BAR: '1' } });
  });
  assert.equal(settings(b).env.BAR, '1');
  write(a.c('settings.json'), { ...settings(a), env: { BAR: '1', FOO: '2' }, hooks: { Stop: [] } });
  round();
  for (const m of [a, b]) {
    assert.deepEqual(settings(m).env, { BAR: '1', FOO: '2' });
    assert.deepEqual(settings(m).hooks, { Stop: [] });
  }
});

test('a setting that turns from a value into an object arrives whole', () => {
  const { a, b, round } = pair((x) => write(x.c('settings.json'), { thing: 1 }));
  write(a.c('settings.json'), { thing: { x: 1 } });
  round();
  for (const m of [a, b]) assert.deepEqual(settings(m).thing, { x: 1 });
});

test('renaming a skill only by letter case keeps it', () => {
  const { a, b, round } = pair((x) => write(x.c('skills', 'MySkill', 'SKILL.md'), 'mine\n'));
  fs.renameSync(a.c('skills', 'MySkill'), a.c('skills', 'myskill'));
  round(3);
  for (const m of [a, b]) {
    assert.ok(fs.readdirSync(m.c('skills')).includes('myskill'), m.name);
    assert.ok(!fs.readdirSync(m.c('skills')).includes('MySkill'), m.name);
  }
});

test('the same skill under names that differ by letter case survives the first sync', { skip: !ignoresCase }, () => {
  const { a, b, round } = pair((x, y) => {
    write(x.c('skills', 'MySkill', 'SKILL.md'), 'mine\n');
    write(y.c('skills', 'myskill', 'SKILL.md'), 'mine\n');
  });
  round(3);
  for (const m of [a, b]) assert.equal(fs.readFileSync(m.c('skills', 'MySkill', 'SKILL.md'), 'utf8'), 'mine\n');
  assert.match(a.run('status'), /Configuration: everything in sync/);
});

test('a change of marketplace source keeps its version and its plugins', () => {
  const { a, b, round } = pair((x) => {
    write(x.c('plugins', 'known_marketplaces.json'), { mk: { source: { source: 'github', repo: 'org/mk', ref: 'v1' } } });
    write(x.c('plugins', 'installed_plugins.json'), { version: 2, plugins: { 'p@mk': [{ scope: 'user' }] } });
    write(x.c('settings.json'), { enabledPlugins: { 'p@mk': true } });
  });
  const source = (m) => read(m.c('plugins', 'known_marketplaces.json')).mk.source;
  assert.equal(source(b).ref, 'v1');
  write(a.c('plugins', 'known_marketplaces.json'), { mk: { source: { source: 'github', repo: 'other/mk', ref: 'v2' } } });
  round();
  for (const m of [a, b]) {
    assert.deepEqual(source(m), { source: 'github', repo: 'other/mk', ref: 'v2' });
    assert.ok(read(m.c('plugins', 'installed_plugins.json')).plugins['p@mk'], m.name);
  }
});

test('an MCP server that cannot be updated stays as it was', () => {
  const { a, b, round } = pair((x) => write(x.json, { mcpServers: { srv: { command: 'one' } } }));
  write(a.json, { mcpServers: { srv: { command: 'simulated-broken' } } });
  round();
  assert.equal(read(a.json).mcpServers.srv.command, 'simulated-broken');
  assert.equal(read(b.json).mcpServers.srv.command, 'one');
});

test('losing the whole Claude folder does not empty the other machines', () => {
  const { a, b } = pair((x) => {
    for (let i = 0; i < 6; i++) {
      write(x.c('skills', `k${i}`, 'SKILL.md'), `${i}`);
      write(project(x, 'app', 'memory', `n${i}.md`), `${i}`);
    }
  });
  fs.rmSync(a.c(), { recursive: true });
  assert.match(a.spawn(['sync']).stderr, /--confirm-removals/);
  b.run('sync');
  assert.ok(fs.existsSync(b.c('skills', 'k3')));
  assert.equal(fs.readdirSync(project(b, 'app', 'memory')).length, 6);
});

test('many memory files gone at once need confirmation', () => {
  const { a, b } = pair((x) => {
    for (let i = 0; i < 6; i++) write(project(x, 'app', 'memory', `n${i}.md`), `${i}`);
  });
  fs.rmSync(project(a, 'app', 'memory'), { recursive: true });
  assert.match(a.spawn(['sync']).stderr, /--confirm-removals/);
  b.run('sync');
  assert.equal(fs.readdirSync(project(b, 'app', 'memory')).length, 6);
  a.run('sync', '--confirm-removals');
  b.run('sync');
  assert.deepEqual(fs.readdirSync(project(b, 'app', 'memory')), []);
});

test('another Claude Code profile on the same computer is left alone', () => {
  const { tmp, b, a } = pair((x) => write(x.c('CLAUDE.md'), 'rules\n'));
  const other = path.join(tmp, 'other-profile');
  write(path.join(other, 'settings.json'), { model: 'other' });
  const env = { CLAUDE_CONFIG_DIR: other };
  for (const args of [['hook', 'start'], ['tick', '--quiet'], ['sync']]) assert.equal(a.spawn(args, env).status, 0);
  b.run('sync');
  assert.equal(fs.readFileSync(b.c('CLAUDE.md'), 'utf8'), 'rules\n');
  assert.notEqual(settings(b).model, 'other');
  assert.deepEqual(read(path.join(other, 'settings.json')), { model: 'other' });
  assert.ok(!fs.existsSync(path.join(other, 'CLAUDE.md')));
});

test('a lock left by a program that died does not stop the sync', () => {
  const { a, b } = pair();
  write(a.c('agents', 'x.md'), 'x\n');
  for (const f of ['sync.lock', 'sessions.lock']) write(a.unify(f), '99999999');
  a.run('sync');
  b.run('sync');
  assert.ok(fs.existsSync(b.c('agents', 'x.md')));
});

test('a package cut short in the cloud is written again', () => {
  const { a, b } = pair();
  write(a.c('agents', 'x.md'), 'x\n');
  a.run('sync');
  const dir = path.join(a.ownCloud(), 'files');
  for (const n of fs.readdirSync(dir)) fs.truncateSync(path.join(dir, n), 10);
  a.run('sync');
  b.run('sync');
  assert.ok(fs.existsSync(b.c('agents', 'x.md')));
});

test('a linked settings file or CLAUDE.md is updated where it really is', (t) => {
  const { tmp, a, b } = pair();
  const dot = (n) => path.join(tmp, 'dotfiles', n);
  write(dot('settings.json'), {});
  write(dot('CLAUDE.md'), 'old\n');
  try {
    for (const n of ['settings.json', 'CLAUDE.md']) {
      fs.rmSync(b.c(n), { force: true });
      fs.symlinkSync(dot(n), b.c(n), 'file');
    }
  } catch {
    return t.skip('file links not allowed here');
  }
  b.run('sync');
  write(a.c('settings.json'), { theme: 'dark' });
  write(a.c('CLAUDE.md'), 'new\n');
  a.run('sync');
  b.run('sync');
  assert.equal(read(dot('settings.json')).theme, 'dark');
  assert.equal(fs.readFileSync(dot('CLAUDE.md'), 'utf8'), 'new\n');
  assert.ok(fs.lstatSync(b.c('CLAUDE.md')).isSymbolicLink());
});

test('a computer copied from another gets its own place in the cloud', () => {
  const { tmp, a, machine } = pair();
  const clone = machine('clone');
  fs.cpSync(a.home, clone.home, { recursive: true });
  assert.ok(tmp);
  write(a.c('agents', 'x.md'), 'x\n');
  a.run('sync');
  clone.run('sync');
  assert.notEqual(read(clone.unify('config.json')).machine, read(a.unify('config.json')).machine);
  assert.ok(fs.existsSync(clone.c('agents', 'x.md')));
  write(clone.c('agents', 'y.md'), 'y\n');
  clone.run('sync');
  a.run('sync');
  assert.ok(fs.existsSync(a.c('agents', 'y.md')));
});

test('a name that only some systems accept stays out, with a notice', { skip: isWin }, () => {
  const { a, b } = pair();
  write(a.c('skills', 'odd', 'a:b.md'), 'x\n');
  write(a.c('agents', 'x.md'), 'x\n');
  assert.match(a.run('sync'), /skills\/odd/);
  b.run('sync');
  assert.ok(fs.existsSync(b.c('agents', 'x.md')));
  assert.ok(!fs.existsSync(b.c('skills', 'odd')));
});

test('a conversation in use is not replaced through a name in another letter case', { skip: !ignoresCase }, () => {
  const { a, b } = pair();
  write(project(a, 'App', 's.jsonl'), '{"n":1}\n');
  old(project(a, 'App', 's.jsonl'));
  a.run('sync');
  b.run('sync');
  const long = Array.from({ length: 9 }, (_, i) => `{"n":${i + 1}}\n`).join('');
  // b opens the same folder spelled another way
  fs.rmSync(project(b, 'App'), { recursive: true });
  write(project(b, 'app', 's.jsonl'), long);
  write(project(a, 'App', 's.jsonl'), '{"n":1}\n{"n":2}\n');
  a.run('sync');
  b.run('sync');
  assert.equal(fs.readFileSync(project(b, 'app', 's.jsonl'), 'utf8'), long);
  old(project(a, 'App', 's.jsonl'));
  a.run('sync');
  assert.equal(fs.readFileSync(project(a, 'App', 's.jsonl'), 'utf8'), long);
});

test('a deleted conversation is deleted everywhere, with a backup; one cleaned by age is not', () => {
  const { a, b, round } = pair((x) => {
    for (const [n, days] of [['oldest', 20], ['middle', 10], ['newest', 2]]) {
      write(project(x, 'app', `${n}.jsonl`), `{"n":"${n}"}\n`);
      old(project(x, 'app', `${n}.jsonl`), days * 24 * 60);
    }
    write(project(x, 'app', 'middle', 'out.txt'), 'attachment');
  });
  const has = (m, n) => fs.existsSync(project(m, 'app', n));
  assert.ok(has(b, 'middle/out.txt'));
  fs.rmSync(project(a, 'app', 'middle.jsonl'));
  fs.rmSync(project(a, 'app', 'middle'), { recursive: true });
  round(3);
  for (const m of [a, b]) {
    assert.ok(!has(m, 'middle.jsonl') && !has(m, 'middle/out.txt'), m.name);
    assert.ok(has(m, 'newest.jsonl'));
  }
  assert.match(allText(b.unify('backups')), /middle/);
  // Claude Code cleans the oldest ones first, so this can be its own cleaning.
  fs.rmSync(project(a, 'app', 'oldest.jsonl'));
  round(2);
  assert.ok(has(b, 'oldest.jsonl'));
});
