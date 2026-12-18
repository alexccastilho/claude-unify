import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { sealBuffer } from '../src/crypto.mjs';
import { allText, read, world, write } from './helpers.mjs';

function seedA(a) {
  write(a.c('settings.json'), {
    theme: 'dark',
    env: { API: 'env-s3cret' },
    statusLine: { type: 'command', command: `node "${a.home.replace(/\\/g, '/')}/.claude/statusline.mjs"` },
    enabledPlugins: { 'p1@mk': true, 'unify@claude-unify': true },
  });
  write(a.c('plugins', 'known_marketplaces.json'), { mk: { source: { source: 'github', repo: 'org/mk' } }, 'claude-unify': { source: { source: 'github', repo: 'x/claude-unify' } } });
  write(a.c('plugins', 'installed_plugins.json'), { version: 2, plugins: { 'p1@mk': [{ scope: 'user' }], 'unify@claude-unify': [{ scope: 'user' }] } });
  write(a.json, { mcpServers: { srv: { command: 'missing-program-xyz', args: ['srv'], env: { TOKEN: 's3cret-token' } } } });
  write(a.c('skills', 'skill-a', 'SKILL.md'), '# A\n');
  write(a.c('skills', 'skill-a', 'ref', 'deep.md'), 'deep\n');
  write(a.c('CLAUDE.md'), 'Global rules\n');
}
function seedB(b) {
  write(b.c('settings.json'), { theme: 'light', verbose: true, enabledPlugins: { 'p2@mk2': true } });
  write(b.c('plugins', 'known_marketplaces.json'), { mk2: { source: { source: 'github', repo: 'org/mk2' } } });
  write(b.c('plugins', 'installed_plugins.json'), { version: 2, plugins: { 'p2@mk2': [{ scope: 'user' }] } });
  write(b.c('skills', 'skill-b', 'SKILL.md'), '# B\n');
}
function pair() {
  const w = world();
  const a = w.machine('anna');
  const b = w.machine('ben');
  seedA(a);
  seedB(b);
  a.setup('--first');
  b.setup();
  a.run('sync');
  return { ...w, a, b };
}
const IN_SYNC = /Configuration: everything in sync/;

test('two machines become equal, without any key', () => {
  const { a, b } = pair();
  const s = read(b.c('settings.json'));
  assert.equal(s.theme, 'dark', 'first sync prefers the cloud');
  assert.equal(s.verbose, true);
  assert.equal(s.enabledPlugins['p1@mk'], true);
  assert.equal(s.env.API, 'env-s3cret');
  assert.equal(s.statusLine.command, `node "${b.home.replace(/\\/g, '/')}/.claude/statusline.mjs"`, 'home path is converted');
  assert.equal(read(b.json).mcpServers.srv.env.TOKEN, 's3cret-token');
  assert.equal(fs.readFileSync(b.c('skills', 'skill-a', 'ref', 'deep.md'), 'utf8'), 'deep\n');
  assert.ok(read(a.c('plugins', 'installed_plugins.json')).plugins['p2@mk2']);
  assert.ok(fs.existsSync(a.c('skills', 'skill-b', 'SKILL.md')));
  for (const m of [a, b]) assert.match(m.run('status'), IN_SYNC);
  assert.match(b.run('status'), /missing-program-xyz \(MCP srv\)/);
});

test('removals and changes spread, with a backup first', () => {
  const { a, b } = pair();
  fs.rmSync(b.c('skills', 'skill-a'), { recursive: true });
  const s = read(b.c('settings.json'));
  s.enabledPlugins['p1@mk'] = false;
  s.theme = 'ansi';
  write(b.c('settings.json'), s);
  b.run('sync');
  a.run('sync');
  assert.ok(!fs.existsSync(a.c('skills', 'skill-a')));
  assert.equal(read(a.c('settings.json')).enabledPlugins['p1@mk'], false);
  assert.equal(read(a.c('settings.json')).theme, 'ansi');
  assert.match(allText(a.unify('backups')), /# A/);
  assert.match(allText(a.unify('backups')), /"theme": "dark"/, 'settings.json is in the backup too');
});

test('a third machine receives everything, even with the first one gone from the cloud', () => {
  const { a, b, machine } = pair();
  fs.rmSync(a.ownCloud(), { recursive: true });
  const c = machine('carla');
  c.setup();
  assert.ok(fs.existsSync(c.c('skills', 'skill-a', 'SKILL.md')));
  assert.ok(fs.existsSync(c.c('skills', 'skill-b', 'SKILL.md')));
  assert.equal(read(c.json).mcpServers.srv.env.TOKEN, 's3cret-token');
  assert.match(b.run('status'), IN_SYNC);
});

test('a machine that was off does not bring back what the others removed', () => {
  const { a, b, machine } = pair();
  const c = machine('carla');
  c.setup();
  fs.rmSync(a.c('skills', 'skill-b'), { recursive: true });
  for (const m of [a, b, a]) m.run('sync');
  assert.ok(!fs.existsSync(b.c('skills', 'skill-b')));
  assert.ok(!fs.existsSync(a.c('skills', 'skill-b')), 'the old copy of carla must not win');
  c.run('sync');
  assert.ok(!fs.existsSync(c.c('skills', 'skill-b')));
});

test('simultaneous edits end equal on both machines', () => {
  const { a, b } = pair();
  const set = (m, theme) => write(m.c('settings.json'), { ...read(m.c('settings.json')), theme });
  const bCloud = path.join(b.ownCloud(), 'config.bin');
  const before = fs.readFileSync(bCloud);
  set(b, 'from-b');
  b.run('sync');
  const after = fs.readFileSync(bCloud);
  fs.writeFileSync(bCloud, before); // the cloud has not delivered b's edit yet
  set(a, 'from-a');
  a.run('sync');
  fs.writeFileSync(bCloud, after);
  for (const m of [a, b, a]) m.run('sync');
  assert.equal(read(a.c('settings.json')).theme, read(b.c('settings.json')).theme);
});

test('an install that fails is tried again and is not removed at the source', () => {
  const { a, b } = pair();
  const inst = read(a.c('plugins', 'installed_plugins.json'));
  inst.plugins['broken@mk'] = [{ scope: 'user' }];
  write(a.c('plugins', 'installed_plugins.json'), inst);
  a.run('sync');
  assert.match(b.run('sync'), /Failures/);
  assert.match(b.run('sync'), /Failures/);
  a.run('sync');
  assert.ok(read(a.c('plugins', 'installed_plugins.json')).plugins['broken@mk']);
});

test('content still downloading stays pending and is applied later', () => {
  const { a, b } = pair();
  write(a.c('agents', 'x.md'), 'agent x\n');
  a.run('sync');
  const dir = path.join(a.ownCloud(), 'files');
  const saved = fs.readdirSync(dir).map((n) => [path.join(dir, n), fs.readFileSync(path.join(dir, n))]);
  for (const [f, data] of saved) fs.writeFileSync(f, data.subarray(0, data.length >> 1));
  const out = b.run('sync');
  assert.match(out, /1 item\(s\) still arriving/);
  assert.doesNotMatch(out, /Failures/);
  assert.ok(!fs.existsSync(b.c('agents', 'x.md')));
  for (const [f, data] of saved) fs.writeFileSync(f, data);
  b.run('sync');
  assert.equal(fs.readFileSync(b.c('agents', 'x.md'), 'utf8'), 'agent x\n');
});

test('exclusion is local: the item stays on the other machine', () => {
  const { a, b } = pair();
  b.run('exclude', 'mcp:srv');
  write(b.json, {});
  b.run('sync');
  a.run('sync');
  assert.ok(read(a.json).mcpServers.srv);
  assert.ok(!read(b.json).mcpServers?.srv);
  b.run('include', 'mcp:srv');
  b.run('sync');
  assert.ok(read(b.json).mcpServers.srv);
});

test('--without leaves categories out', () => {
  const w = world();
  const a = w.machine('anna');
  const b = w.machine('ben');
  seedA(a);
  seedB(b);
  a.setup('--first');
  b.setup('--without', 'mcp,plugins,sessions');
  assert.ok(!read(b.json, {}).mcpServers);
  assert.ok(!read(b.c('plugins', 'installed_plugins.json')).plugins['p1@mk']);
  assert.ok(fs.existsSync(b.c('skills', 'skill-a')));
  assert.match(b.run('status'), /Conversations: turned off/);
});

test('--no-secrets keeps passwords at home and does not erase the ones already there', () => {
  const w = world();
  const a = w.machine('anna');
  const b = w.machine('ben');
  seedA(a);
  seedB(b);
  write(b.json, { mcpServers: { srv: { command: 'old', env: { TOKEN: 'ben-own' } } } });
  a.setup('--first', '--no-secrets');
  b.setup();
  a.run('sync');
  assert.doesNotMatch(allText(w.cloud), /s3cret|ben-own/);
  assert.equal(read(b.json).mcpServers.srv.command, 'missing-program-xyz');
  assert.equal(read(b.json).mcpServers.srv.env.TOKEN, 'ben-own');
  assert.equal(read(a.json).mcpServers.srv.env.TOKEN, 's3cret-token');
  assert.equal(read(a.c('settings.json')).env.API, 'env-s3cret');
  for (const m of [a, b]) assert.match(m.run('status'), IN_SYNC);
});

test('optional password: nothing readable in the cloud, wrong password refused', () => {
  const w = world();
  const a = w.machine('anna');
  const b = w.machine('ben');
  seedA(a);
  const args = (m, ...x) => ['setup', '--folder', w.cloud, '--name', m.name, '--no-schedule', '--no-watch', ...x];
  const pass = { CLAUDE_UNIFY_PASSWORD: 'correct horse battery' };
  assert.equal(a.spawn(args(a, '--first', '--password'), pass).status, 0);
  assert.doesNotMatch(allText(w.cloud), /s3cret|skill-a|Global rules/);
  const bad = b.spawn(args(b), { CLAUDE_UNIFY_PASSWORD: 'wrong password 1' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Wrong password/);
  assert.match(b.spawn(args(b)).stderr, /terminal of your own/);
  assert.equal(b.spawn(args(b), pass).status, 0);
  assert.equal(read(b.json).mcpServers.srv.env.TOKEN, 's3cret-token');
});

test('preview changes nothing; a second machine is not created as first by mistake', () => {
  const w = world();
  const a = w.machine('anna');
  seedA(a);
  assert.match(a.spawn(['setup', '--folder', w.cloud]).stderr, /--first/);
  const out = a.setup('--first', '--preview');
  assert.match(out, /Nothing was changed/);
  assert.match(out, /\+ mcp:srv/);
  assert.deepEqual(fs.readdirSync(w.cloud), []);
  assert.ok(!fs.existsSync(a.unify()));
});

test('mass disappearance is blocked until confirmed', () => {
  const { a, b } = pair();
  for (let i = 0; i < 20; i++) write(a.c('skills', `s${i}`, 'SKILL.md'), `${i}`);
  a.run('sync');
  b.run('sync');
  fs.rmSync(a.c('skills'), { recursive: true });
  assert.match(a.spawn(['sync']).stderr, /--confirm-removals/);
  b.run('sync');
  assert.ok(fs.existsSync(b.c('skills', 's3')));
  a.run('sync', '--confirm-removals');
  b.run('sync');
  assert.ok(!fs.existsSync(b.c('skills', 's3')));
});

test('the plugin itself is never synced', () => {
  const { b, cloud } = pair();
  assert.ok(!read(b.c('plugins', 'installed_plugins.json')).plugins['unify@claude-unify']);
  assert.doesNotMatch(allText(cloud), /unify@claude-unify|marketplace:claude-unify/);
});

test('malicious ids from the cloud are ignored', () => {
  const { b, cloud } = pair();
  const evil = path.join(cloud, 'ClaudeUnify', 'machines', 'evil');
  const v = (value) => ({ rev: 99, at: '2099', by: 'evil', value });
  const hash = { type: 'file', hash: 'a'.repeat(64) };
  const items = {
    'file:../../out.txt': v(hash),
    'file:skills/..': v(hash),
    'file:settings.json': v(hash),
    'plugin:--help': v({ enabled: true }),
    'settings.__proto__.x': v({ path: ['__proto__', 'x'], value: 1 }),
    'settings.enabledPlugins.x': v({ path: ['enabledPlugins', 'x'], value: true }),
  };
  fs.mkdirSync(evil);
  fs.writeFileSync(path.join(evil, 'config.bin'), sealBuffer(null, Buffer.from(JSON.stringify({ items }))));
  assert.match(b.run('sync'), IN_SYNC);
});

test('background error shows when a session opens and goes away once it works', () => {
  const { b } = pair();
  const file = b.c('settings.json');
  const good = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, '{ broken');
  b.run('sync', '--quiet');
  assert.match(JSON.parse(b.run('hook', 'start')).systemMessage, /failing since/);
  fs.writeFileSync(file, good);
  b.run('sync', '--quiet');
  assert.ok(!fs.existsSync(b.unify('last-error.json')));
});

test('pause stops the background work and resume brings it back', () => {
  const { a, b } = pair();
  b.run('pause');
  write(a.c('agents', 'new.md'), 'n\n');
  a.run('sync');
  b.run('tick', '--quiet');
  assert.ok(!fs.existsSync(b.c('agents', 'new.md')));
  b.run('resume');
  b.run('tick', '--quiet');
  assert.ok(fs.existsSync(b.c('agents', 'new.md')));
});

test('local files stay readable only by their owner', { skip: process.platform === 'win32' }, () => {
  const { b } = pair();
  b.run('pause');
  b.run('exclude', 'mcp:srv');
  const mode = (f) => fs.statSync(f).mode & 0o777;
  // ~/.claude.json is left out: only Claude Code itself writes it.
  for (const f of [b.unify('config.json'), b.unify('sync-base.json'), b.c('settings.json')]) assert.equal(mode(f), 0o600, f);
  assert.equal(mode(b.unify()), 0o700);
});

test('setup removes the hooks of version 1 and keeps the others', () => {
  const w = world();
  const a = w.machine('anna');
  const hook = (command) => ({ hooks: [{ type: 'command', command }] });
  const legacy = hook(`node "${a.home.replace(/\\/g, '/')}/.claude-unify/app/bin/unify.mjs" hook start`);
  write(a.c('settings.json'), { hooks: { SessionStart: [legacy, hook('echo mine')], SessionEnd: [legacy] } });
  write(a.unify('config.json'), { remote: 'https://example.com/x.git', devRoots: [] });
  a.setup('--first');
  assert.deepEqual(read(a.c('settings.json')).hooks, { SessionStart: [hook('echo mine')] });
  assert.ok(fs.readdirSync(a.unify()).some((f) => f.startsWith('config-v1-')));
});
