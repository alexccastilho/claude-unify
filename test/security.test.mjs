import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { openFile, sealBuffer, sealFile } from '../src/crypto.mjs';
import { readPack } from '../src/pack.mjs';
import { allText, read, world, write } from './helpers.mjs';

const PASS = { CLAUDE_UNIFY_PASSWORD: 'correct horse battery' };
const args = (w, m, ...x) => ['setup', '--folder', w.cloud, '--name', m.name, '--no-schedule', '--no-watch', ...x];
const optionsFile = (w) => path.join(w.cloud, 'ClaudeUnify', 'options.json');
const mcp = (token) => ({ mcpServers: { srv: { command: 'node', env: { TOKEN: token } } } });
// Junctions need no special permission on Windows; file links do.
const linkDir = (target, at) => fs.symlinkSync(target, at, 'junction');

function pair(setupArgs = []) {
  const w = world();
  const a = w.machine('anna');
  const b = w.machine('ben');
  write(a.c('skills', 's1', 'SKILL.md'), 'v1\n');
  write(a.json, mcp('tok-anna'));
  a.setup('--first', ...setupArgs);
  b.setup();
  return { ...w, a, b };
}

test('a folder that was encrypted is never joined in plain form', () => {
  const w = world();
  const a = w.machine('anna');
  const b = w.machine('ben');
  write(a.json, mcp('tok-anna'));
  write(b.json, mcp('tok-ben'));
  assert.equal(a.spawn(args(w, a, '--first', '--password'), PASS).status, 0);
  const { password, ...plain } = read(optionsFile(w));
  assert.ok(password);
  write(optionsFile(w), plain);
  for (const m of [a, b]) assert.equal(m.spawn(args(w, m), PASS).status, 1);
  fs.rmSync(optionsFile(w));
  assert.equal(b.spawn(args(w, b, '--first')).status, 1);
  assert.doesNotMatch(allText(w.cloud), /tok-/);
});

test('a machine set up without secrets does not start sending them because the cloud says so', () => {
  const { a, b, cloud, ...w } = pair(['--no-secrets']);
  const file = optionsFile({ ...w, cloud });
  write(file, { ...read(file), secrets: true });
  write(a.c('settings.json'), { env: { API: 'tok-env' }, theme: 'dark' });
  for (const m of [a, b, a]) m.run('sync');
  assert.doesNotMatch(allText(cloud), /tok-/);
  assert.equal(read(a.json).mcpServers.srv.env.TOKEN, 'tok-anna');
});

test('a link inside a skill does not carry files from outside it', () => {
  const { tmp, a, b } = pair();
  write(path.join(tmp, 'private', 'id.txt'), 'private-key');
  linkDir(path.join(tmp, 'private'), a.c('skills', 's1', 'notes'));
  write(a.c('skills', 's1', 'real', 'x.md'), 'inside\n');
  linkDir(a.c('skills', 's1', 'real'), a.c('skills', 's1', 'alias'));
  linkDir(a.c('skills', 's1'), a.c('skills', 's1', 'real', 'loop'));
  a.run('sync');
  b.run('sync');
  assert.ok(!fs.existsSync(b.c('skills', 's1', 'notes')));
  assert.equal(fs.readFileSync(b.c('skills', 's1', 'alias', 'x.md'), 'utf8'), 'inside\n');
  write(b.c('skills', 's1', 'SKILL.md'), 'v2\n');
  b.run('sync');
  a.run('sync');
  assert.equal(fs.readFileSync(a.c('skills', 's1', 'SKILL.md'), 'utf8'), 'v2\n');
  assert.equal(fs.readFileSync(path.join(tmp, 'private', 'id.txt'), 'utf8'), 'private-key');
});

test('links planted in the cloud folder of a machine are refused', () => {
  for (const sub of ['files', 'blobs', '']) {
    const { tmp, a } = pair();
    const outside = path.join(tmp, 'outside');
    write(path.join(outside, 'keep.txt'), 'keep');
    const dir = path.join(a.ownCloud(), sub);
    fs.rmSync(dir, { recursive: true });
    linkDir(outside, dir);
    write(a.c('agents', 'x.md'), 'x\n');
    assert.equal(a.spawn(['sync']).status, 1, sub);
    assert.deepEqual(fs.readdirSync(outside), ['keep.txt']);
  }
});

test('a linked file in the cloud folder is replaced, not followed', (t) => {
  const { tmp, a } = pair();
  const outside = path.join(tmp, 'outside.txt');
  write(outside, 'keep');
  const file = path.join(a.ownCloud(), 'config.bin');
  fs.rmSync(file);
  try {
    fs.symlinkSync(outside, file, 'file');
  } catch {
    return t.skip('file links not allowed here');
  }
  write(a.c('agents', 'x.md'), 'x\n');
  a.run('sync');
  assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');
  assert.ok(!fs.lstatSync(file).isSymbolicLink());
});

test('a linked package or conversation in the cloud folder is replaced, not followed', (t) => {
  const { tmp, a } = pair();
  const chat = a.c('projects', 'Z--app', 's.jsonl');
  write(chat, '{"n":1}\n');
  a.run('sync');
  const outside = path.join(tmp, 'outside.txt');
  write(outside, 'keep');
  const planted = ['files', 'blobs'].map((d) => path.join(a.ownCloud(), d, fs.readdirSync(path.join(a.ownCloud(), d))[0]));
  try {
    for (const f of planted) {
      fs.rmSync(f);
      fs.symlinkSync(outside, f, 'file');
    }
  } catch {
    return t.skip('file links not allowed here');
  }
  write(chat, '{"n":1}\n{"n":2}\n');
  a.run('sync');
  assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');
  for (const f of planted) assert.ok(fs.lstatSync(f).isFile(), f);
});

test('updating or removing a skill keeps its repository and what is not synced', () => {
  for (const linked of [true, false]) {
    const { tmp, a, b } = pair();
    const entry = b.c('skills', 's1');
    const repo = linked ? path.join(tmp, 'repo') : entry;
    if (linked) {
      fs.cpSync(entry, repo, { recursive: true });
      fs.rmSync(entry, { recursive: true });
      linkDir(repo, entry);
    }
    write(path.join(repo, '.git', 'HEAD'), 'ref');
    write(a.c('skills', 's1', 'SKILL.md'), 'v2\n');
    write(a.c('skills', 's1', 'new', 'n.md'), 'n\n');
    a.run('sync');
    b.run('sync');
    assert.equal(fs.readFileSync(path.join(repo, 'SKILL.md'), 'utf8'), 'v2\n');
    assert.equal(fs.readFileSync(path.join(repo, '.git', 'HEAD'), 'utf8'), 'ref');
    fs.rmSync(a.c('skills', 's1', 'new'), { recursive: true });
    a.run('sync');
    b.run('sync');
    assert.ok(!fs.existsSync(path.join(repo, 'new')));
    fs.rmSync(a.c('skills', 's1'), { recursive: true });
    a.run('sync');
    b.run('sync');
    assert.ok(!fs.existsSync(entry));
    if (linked) assert.ok(fs.existsSync(path.join(repo, '.git', 'HEAD')));
    else assert.ok(fs.readdirSync(b.unify('backups'), { recursive: true }).some((f) => String(f).endsWith(path.join('.git', 'HEAD'))));
  }
});

test('oversized data is refused before it is unpacked or copied', () => {
  const { tmp } = world();
  const f = (n) => path.join(tmp, n);
  const expected = { type: 'dir', hash: '0'.repeat(64) };
  const bomb = { type: 'dir', files: { 'a.txt': { data: 'A'.repeat(200 * 1024 * 1024), exec: false } } };
  write(f('x'), '');
  fs.writeFileSync(f('bomb.pack'), sealBuffer(null, gzipSync(JSON.stringify(bomb))));
  assert.throws(() => readPack(null, f('bomb.pack'), f('out'), expected));
  const many = { type: 'dir', files: Object.fromEntries(Array.from({ length: 20000 }, (_, i) => [`f${i}`, { data: '', exec: false }])) };
  fs.writeFileSync(f('many.pack'), sealBuffer(null, gzipSync(JSON.stringify(many))));
  assert.throws(() => readPack(null, f('many.pack'), f('out'), expected));
  assert.ok(!fs.existsSync(f('out')));
  write(f('src'), 'x'.repeat(1000));
  sealFile(null, f('src'), 1000, f('sealed'));
  assert.throws(() => openFile(null, f('sealed'), f('copy'), 10));
  openFile(null, f('sealed'), f('copy'), 1000);
  if (process.platform !== 'win32') assert.equal(fs.statSync(f('copy')).mode & 0o777, 0o600);
});

test('a skill over the limit stays out, with a notice, and is not removed elsewhere', () => {
  const { a, b } = pair();
  fs.writeFileSync(a.c('skills', 's1', 'big.bin'), Buffer.alloc(65 * 1024 * 1024));
  write(a.c('agents', 'x.md'), 'x\n');
  assert.match(a.run('sync'), /Not synced for now[^]*skills\/s1: too large/);
  b.run('sync');
  assert.ok(fs.existsSync(b.c('skills', 's1', 'SKILL.md')));
  assert.ok(fs.existsSync(b.c('agents', 'x.md')));
});
