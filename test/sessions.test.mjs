import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readSealedJson, writeOptions, writeSealedJson } from '../src/cloud.mjs';
import { setCloudRoot } from '../src/paths.mjs';
import { projectKey, slugify, syncSessions } from '../src/sessions.mjs';

const DAY = 24 * 60 * 60 * 1000;

function world() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'unify-sess-')));
  const real = path.join(tmp, 'cloud-real');
  fs.mkdirSync(real);
  writeOptions(real, { secrets: true });
  const machine = (name) => {
    const home = path.join(tmp, name);
    // Each machine sees the same cloud folder under a different path.
    const cloudRoot = path.join(tmp, `cloud-of-${name}`);
    fs.symlinkSync(real, cloudRoot, 'junction');
    const config = { version: 2, machine: name, cloudRoot, roots: { work: path.join(tmp, `code-${name}`) } };
    const file = (rel, project = 'Project', root = cloudRoot) => path.join(home, '.claude', 'projects', slugify(path.join(root, project)), rel);
    const put = (rel, content, { project, root, at } = {}) => {
      const f = file(rel, project, root);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, content);
      if (at) fs.utimesSync(f, new Date(at), new Date(at));
      return f;
    };
    const run = (options = {}) => {
      process.env.CLAUDE_UNIFY_HOME = home;
      delete process.env.CLAUDE_CONFIG_DIR;
      delete process.env.CLAUDE_UNIFY_DIR;
      setCloudRoot(cloudRoot);
      return syncSessions({ cooldownMs: 0, config, ...options });
    };
    const backups = () => {
      const d = path.join(home, '.claude-unify', 'backups');
      return fs.existsSync(d) ? fs.readdirSync(d, { recursive: true }).map(String).filter((f) => /\.(jsonl|md)$/.test(f)) : [];
    };
    return { name, home, config, cloudRoot, file, put, run, backups, read: (...a) => fs.readFileSync(file(...a), 'utf8'), has: (...a) => fs.existsSync(file(...a)) };
  };
  return { tmp, machine, own: (name) => path.join(real, 'ClaudeUnify', 'machines', name) };
}
function two() {
  const w = world();
  return { ...w, a: w.machine('anna'), b: w.machine('ben') };
}

test('a conversation and its attachments show up on the other machine, under its own path', () => {
  const { a, b, own } = two();
  a.put('s1.jsonl', '{"n":1}\n{"n":2}\n');
  a.put('s1/tool-results/out.txt', 'result');
  a.run();
  assert.equal(b.run().imported.length, 2);
  assert.equal(b.read('s1.jsonl'), '{"n":1}\n{"n":2}\n');
  assert.equal(b.read('s1/tool-results/out.txt'), 'result');
  a.run();
  assert.equal(fs.readdirSync(path.join(own('anna'), 'blobs')).length, 0, 'delivered files leave the cloud');
});

test('projects in the home folder, in a named root and elsewhere are all synced', () => {
  const { a, b } = two();
  a.put('h.jsonl', '{"n":1}\n', { root: a.home });
  a.put('r.jsonl', '{"n":1}\n', { root: a.config.roots.work });
  const elsewhere = path.join('.claude', 'projects', 'Z--elsewhere-app', 'e.jsonl');
  fs.mkdirSync(path.dirname(path.join(a.home, elsewhere)), { recursive: true });
  fs.writeFileSync(path.join(a.home, elsewhere), '{"n":1}\n');
  a.run();
  b.run();
  assert.ok(b.has('h.jsonl', 'Project', b.home));
  assert.ok(b.has('r.jsonl', 'Project', b.config.roots.work));
  assert.ok(fs.existsSync(path.join(b.home, elsewhere)));
});

test('a similar folder name is not mistaken for a root', () => {
  const roots = [{ label: 'HOME', slug: 'C--Users-ann' }];
  assert.equal(projectKey('C--Users-ann-app', roots), 'HOME~-app');
  assert.equal(projectKey('C--Users-anna-app', roots), 'ABS~C--Users-anna-app');
});

test('a continuation moves the other machine forward; half a line does not travel', () => {
  const { a, b } = two();
  a.put('s.jsonl', '{"n":1}\n');
  a.run();
  b.run();
  fs.appendFileSync(b.file('s.jsonl'), '{"n":2}\n{"half');
  b.run();
  a.run();
  assert.equal(a.read('s.jsonl'), '{"n":1}\n{"n":2}\n');
  assert.equal(b.run().imported.length, 0);
  assert.ok(b.read('s.jsonl').endsWith('{"half'));
});

test('a conversation continued on both sides: the longer stays, the other goes to the backup once', () => {
  const { a, b } = two();
  a.put('s.jsonl', '{"n":1}\n');
  a.run();
  b.run();
  fs.appendFileSync(a.file('s.jsonl'), '{"anna":"a much longer answer"}\n');
  fs.appendFileSync(b.file('s.jsonl'), '{"ben":1}\n');
  a.run();
  assert.equal(b.run().conflicts[0].winner, 'anna');
  for (const m of [a, b, a, b]) m.run();
  assert.equal(a.read('s.jsonl'), b.read('s.jsonl'));
  assert.match(a.read('s.jsonl'), /anna/);
  assert.equal(b.backups().length, 1);
  assert.equal(a.backups().length, 0);
});

test('memory deleted on one machine is deleted on the other and does not come back', () => {
  const { a, b } = two();
  a.put('memory/note.md', 'old note\n');
  for (const m of [a, b, a]) m.run();
  fs.rmSync(a.file('memory/note.md'));
  a.run();
  assert.ok(!a.has('memory/note.md'));
  assert.equal(b.run().removed.length, 1);
  assert.ok(!b.has('memory/note.md'));
  assert.equal(b.backups().length, 1);
  for (const m of [a, b, a]) m.run();
  assert.ok(!a.has('memory/note.md') && !b.has('memory/note.md'));
  b.put('memory/note.md', 'written again\n');
  b.run();
  a.run();
  assert.equal(a.read('memory/note.md'), 'written again\n');
});

test('memory edited there after being deleted here stays', () => {
  const { a, b } = two();
  a.put('memory/note.md', 'v1\n');
  a.run();
  b.run();
  fs.rmSync(a.file('memory/note.md'));
  b.put('memory/note.md', 'v2 edited\n', { at: Date.now() + 60000 });
  for (const m of [a, b, a]) m.run();
  assert.equal(b.read('memory/note.md'), 'v2 edited\n');
  assert.equal(a.read('memory/note.md'), 'v2 edited\n');
});

test('removing a root from the settings is not a deletion', () => {
  const { a, b } = two();
  a.put('memory/note.md', 'keep\n', { root: a.config.roots.work });
  a.run();
  b.run();
  delete a.config.roots.work;
  a.run();
  assert.equal(b.run().removed.length, 0);
  assert.ok(b.has('memory/note.md', 'Project', b.config.roots.work));
});

test('memory index: a line removed on one side goes away; edits on both sides are joined', () => {
  const { a, b } = two();
  a.put('memory/MEMORY.md', '- one\n- two\n', { at: Date.now() - 60000 });
  a.run();
  b.run();
  a.put('memory/MEMORY.md', '- one\n', { at: Date.now() - 30000 });
  a.run();
  b.run();
  assert.equal(b.read('memory/MEMORY.md'), '- one\n');
  a.run();
  a.put('memory/MEMORY.md', '- one\n- from anna\n');
  b.put('memory/MEMORY.md', '- one\n- from ben\n');
  for (const m of [a, b, a, b, a]) m.run();
  for (const m of [a, b]) {
    for (const line of ['- one', '- from anna', '- from ben']) assert.ok(m.read('memory/MEMORY.md').includes(line), `${m.name}: ${line}`);
  }
});

test('old conversations follow the retention set in Claude Code', () => {
  const { a, b } = two();
  a.put('old.jsonl', '{"n":1}\n', { at: Date.now() - 45 * DAY });
  a.run();
  b.run();
  assert.ok(!b.has('old.jsonl'));
  for (const m of [a, b]) {
    fs.mkdirSync(path.join(m.home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(m.home, '.claude', 'settings.json'), '{"cleanupPeriodDays":3650}');
  }
  a.run();
  b.run();
  assert.ok(b.has('old.jsonl'));
});

test('typed history is joined in order, with project paths converted', () => {
  const { a, b } = two();
  const line = (m, timestamp, display) => `${JSON.stringify({ display, timestamp, project: path.join(m.cloudRoot, 'Project'), sessionId: display })}\n`;
  const file = (m) => path.join(m.home, '.claude', 'history.jsonl');
  for (const m of [a, b]) fs.mkdirSync(path.dirname(file(m)), { recursive: true });
  fs.writeFileSync(file(a), line(a, 1, 'first') + line(a, 3, 'third'));
  fs.writeFileSync(file(b), line(b, 2, 'second'));
  for (const m of [a, b, a]) m.run();
  for (const m of [a, b]) {
    const got = fs.readFileSync(file(m), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(got.map((e) => e.display), ['first', 'second', 'third']);
    assert.ok(got.every((e) => e.project === path.join(m.cloudRoot, 'Project')));
  }
  assert.equal(b.run().history, 0);
});

test('malicious names in an inventory never write outside the projects folder', () => {
  const { a, own, tmp } = two();
  const f = { len: 1, sha: 'x', mtimeMs: Date.now(), blob: true };
  const files = { 'HOME~-p/../../../out.jsonl': f, '../out.jsonl': f, 'ABS~../out.jsonl': f, 'ABS~/memory/x.md': f, 'HOME~-p/memory/a:b.md': f };
  writeSealedJson(null, path.join(own('evil'), 'sessions.bin'), { files, removed: {} });
  const r = a.run();
  assert.equal(r.imported.length, 0);
  assert.equal(r.pending, 0);
  assert.ok(!fs.readdirSync(tmp).includes('out.jsonl'));
});

test('half-downloaded file stays pending; file in use is not replaced; cloud off does not fail', () => {
  const { a, b, own } = two();
  a.put('s.jsonl', '{"n":1}\n');
  a.run();
  const dir = path.join(own('anna'), 'blobs');
  const saved = fs.readdirSync(dir).map((n) => [path.join(dir, n), fs.readFileSync(path.join(dir, n))]);
  for (const [f, d] of saved) fs.writeFileSync(f, d.subarray(0, d.length >> 1));
  assert.equal(b.run().pending, 1);
  assert.ok(!b.has('s.jsonl'));
  for (const [f, d] of saved) fs.writeFileSync(f, d);
  b.run();
  fs.appendFileSync(b.file('s.jsonl'), '{"n":2}\n');
  b.run();
  fs.appendFileSync(a.file('s.jsonl'), '{"n":2}\n{"n":3}\n');
  a.run();
  assert.equal(b.run({ cooldownMs: 60000 }).pending, 1);
  assert.equal(b.read('s.jsonl'), '{"n":1}\n{"n":2}\n');
  assert.equal(b.run({ config: { ...b.config, cloudRoot: path.join(b.home, 'missing') } }).unavailable, true);
});

test('a new machine receives what had already been delivered to the others', () => {
  const { a, b, machine, own } = two();
  a.put('s.jsonl', '{"n":1}\n');
  for (const m of [a, b, a, b]) m.run();
  const c = machine('carla');
  for (const m of [c, a, c]) m.run();
  assert.ok(c.has('s.jsonl'));
  assert.ok(readSealedJson(null, path.join(own('carla'), 'sessions.bin')).files);
});

test('text typed here while a long pass is running is kept', () => {
  const { a, b, own } = two();
  a.put('s.jsonl', '{"n":1}\n');
  a.run();
  b.run();
  fs.appendFileSync(a.file('s.jsonl'), '{"n":2}\n');
  a.run();
  const real = fs.openSync;
  const blobs = path.join(own('anna'), 'blobs');
  // Simulates Claude Code writing at the moment the content is fetched.
  fs.openSync = (f, ...rest) => {
    if (String(f).includes('blobs') && fs.existsSync(blobs) && !b.typed) {
      b.typed = true;
      fs.appendFileSync(b.file('s.jsonl'), '{"mine":1}\n');
    }
    return real(f, ...rest);
  };
  try {
    assert.equal(b.run().pending, 1);
  } finally {
    fs.openSync = real;
  }
  assert.ok(b.typed);
  assert.match(b.read('s.jsonl'), /mine/);
});

test('a machine that was off accepts the deletion of a file that changed meanwhile', () => {
  const { a, b, machine } = two();
  const c = machine('carla');
  a.put('memory/note.md', 'v1\n', { at: Date.now() - 90000 });
  for (const m of [a, b, c, a]) m.run();
  a.put('memory/note.md', 'v2\n', { at: Date.now() - 60000 });
  for (const m of [a, b, a]) m.run();
  fs.rmSync(a.file('memory/note.md'));
  for (const m of [a, b, c, a, b]) m.run();
  for (const m of [a, b, c]) assert.ok(!m.has('memory/note.md'), m.name);
});

test('a memory file put back with its old date stays', () => {
  const { a, b } = two();
  const at = Date.now() - 60000;
  a.put('memory/note.md', 'v1\n', { at });
  for (const m of [a, b, a]) m.run();
  fs.rmSync(a.file('memory/note.md'));
  for (const m of [a, b, a]) m.run();
  a.put('memory/note.md', 'v1\n', { at });
  for (const m of [a, b, a, b]) m.run();
  for (const m of [a, b]) assert.equal(m.read('memory/note.md'), 'v1\n');
});
