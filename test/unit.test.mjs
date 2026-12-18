import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { marketplaceSourceArgs } from '../src/claude-cli.mjs';
import { detectCloudFolders } from '../src/cloud.mjs';
import { deriveKey, newSalt, openBuffer, openFile, sealBuffer, sealFile } from '../src/crypto.mjs';
import { diff, makeExcluder, merge3 } from '../src/merge.mjs';
import { readPack, writePack } from '../src/pack.mjs';
import { fromPortableString, toPortableString } from '../src/paths.mjs';
import { flattenSettings } from '../src/snapshot.mjs';
import { newer } from '../src/sync.mjs';
import { entryHash } from '../src/util.mjs';

const m = (obj) => new Map(Object.entries(obj));
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'unify-unit-'));

test('first sync joins both sides and prefers the remote in a conflict', () => {
  const { merged, conflicts } = merge3({ base: null, local: m({ a: 1, x: 'local' }), remote: m({ b: 2, x: 'remote' }) });
  assert.deepEqual(Object.fromEntries(merged), { a: 1, b: 2, x: 'remote' });
  assert.deepEqual(conflicts, [{ id: 'x', winner: 'remote' }]);
});

test('with a base: removal spreads, a change beats a removal, a real conflict stays local', () => {
  const base = m({ a: 1, b: 2 });
  assert.deepEqual(Object.fromEntries(merge3({ base, local: m({ a: 1 }), remote: m({ a: 1, b: 2 }) }).merged), { a: 1 });
  assert.deepEqual(Object.fromEntries(merge3({ base, local: m({ b: 2 }), remote: m({ a: 5, b: 2 }) }).merged), { a: 5, b: 2 });
  assert.equal(merge3({ base, local: m({ a: 2, b: 2 }), remote: m({ a: 3, b: 2 }) }).merged.get('a'), 2);
});

test('diff, exclusions and settings leaves', () => {
  assert.deepEqual(diff(m({ a: 1, b: 2 }), m({ b: 3, c: 4 })).map((o) => `${o.op}:${o.id}`).sort(), ['add:c', 'remove:a', 'update:b']);
  const ex = makeExcluder(['mcp:secret', 'settings.autoMode*']);
  assert.ok(ex('mcp:secret') && ex('settings.autoMode.environment') && !ex('mcp:other'));
  assert.deepEqual(flattenSettings({ theme: 'dark', enabledPlugins: { x: true }, permissions: { allow: ['a'] }, empty: {} }),
    [[['theme'], 'dark'], [['permissions', 'allow'], ['a']]]);
});

test('a marketplace source keeps its version, and what cannot be expressed is refused', () => {
  assert.deepEqual(marketplaceSourceArgs({ source: 'github', repo: 'o/r', ref: 'v1' }), ['o/r#v1']);
  assert.deepEqual(marketplaceSourceArgs({ source: 'git', url: 'https://x/y.git', sparsePaths: ['a', 'b'] }), ['https://x/y.git', '--sparse', 'a', 'b']);
  for (const bad of [{ source: 'github', repo: 'o/r', path: 'other.json' }, { source: 'github', repo: '--x' }, { source: 'git', url: 'u', sparsePaths: ['--x'] }, { source: 'npm' }, null]) {
    assert.equal(marketplaceSourceArgs(bad), null);
  }
});

test('version order is total', () => {
  const v = (rev, at, by) => ({ rev, at, by });
  assert.ok(newer(v(2, 'a', 'a'), v(1, 'z', 'z')));
  assert.ok(newer(v(1, 'b', 'a'), v(1, 'a', 'z')));
  assert.ok(newer(v(1, 'a', 'b'), v(1, 'a', 'a')) && !newer(v(1, 'a', 'a'), v(1, 'a', 'a')));
});

test('home and cloud paths become placeholders and come back on another computer', () => {
  if (process.platform === 'win32') {
    const s = 'node "C:/Users/Ann/x.mjs" C:\\Users\\Ann\\y /c/Users/Ann/z H:\\My Drive\\p';
    const portable = toPortableString(s, 'C:\\Users\\Ann', 'H:\\My Drive');
    assert.equal(portable, 'node "{{HOME_POSIX}}/x.mjs" {{HOME}}\\y {{HOME_MSYS}}/z {{CLOUD}}\\p');
    assert.equal(fromPortableString(portable, 'D:\\Users\\Bob', 'G:\\Meu Drive'), 'node "D:/Users/Bob/x.mjs" D:\\Users\\Bob\\y /d/Users/Bob/z G:\\Meu Drive\\p');
    assert.equal(toPortableString('C:\\Users\\Anna', 'C:\\Users\\Ann'), 'C:\\Users\\Anna');
  } else {
    const portable = toPortableString('node /home/ann/x /home/ann/Drive/p', '/home/ann', '/home/ann/Drive');
    assert.equal(portable, 'node {{HOME_POSIX}}/x {{CLOUD_POSIX}}/p');
    assert.equal(fromPortableString(portable, '/Users/bob', '/Volumes/D'), 'node /Users/bob/x /Volumes/D/p');
    assert.equal(fromPortableString('{{HOME}}\\a\\b', '/Users/bob'), '/Users/bob/a/b', 'a Windows path is readable here');
  }
});

test('a Windows path and its spelling on the other systems mean the same here', () => {
  const win = '{{HOME}}\\tools\\x.js';
  const posix = '{{HOME_POSIX}}/tools/x.js';
  const same = fromPortableString(win, '/home/ann') === fromPortableString(posix, '/home/ann');
  assert.equal(same, process.platform !== 'win32');
});

test('password layer: round trip, wrong key, plain data refused when there is a password', () => {
  const key = deriveKey('a long password', newSalt());
  const other = deriveKey('another password', newSalt());
  const data = Buffer.from('secret');
  assert.deepEqual(openBuffer(key, sealBuffer(key, data)), data);
  assert.throws(() => openBuffer(other, sealBuffer(key, data)));
  assert.throws(() => openBuffer(key, sealBuffer(null, data)));
  const d = tmpDir();
  const f = (n) => path.join(d, n);
  fs.writeFileSync(f('src'), 'x'.repeat(3 * 1024 * 1024));
  for (const k of [null, key]) {
    sealFile(k, f('src'), 2500000, f('sealed'));
    openFile(k, f('sealed'), f('out'), 2500000);
    assert.equal(fs.statSync(f('out')).size, 2500000);
  }
  fs.writeFileSync(f('sealed'), fs.readFileSync(f('sealed')).subarray(0, 100000));
  assert.throws(() => openFile(key, f('sealed'), f('bad'), 2500000));
  assert.ok(!fs.existsSync(f('bad')));
});

test('package: content checked, unsafe path refused', () => {
  const d = tmpDir();
  const src = path.join(d, 'skill');
  fs.mkdirSync(path.join(src, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(src, 'SKILL.md'), 'a');
  fs.writeFileSync(path.join(src, 'sub', 'run.sh'), 'b', { mode: 0o755 });
  const pack = path.join(d, 'x.pack');
  writePack(null, src, pack);
  readPack(null, pack, path.join(d, 'out'), entryHash(src));
  assert.deepEqual(entryHash(path.join(d, 'out')), entryHash(src));
  if (process.platform !== 'win32') assert.ok(fs.statSync(path.join(d, 'out', 'sub', 'run.sh')).mode & 0o100);
  assert.throws(() => readPack(null, pack, path.join(d, 'out2'), { type: 'dir', hash: '0'.repeat(64) }), /does not match/);
  const evil = gzipSync(JSON.stringify({ type: 'dir', files: { '../../escaped.txt': { data: '', exec: false } } }));
  fs.writeFileSync(pack, sealBuffer(null, evil));
  assert.throws(() => readPack(null, pack, path.join(d, 'a', 'b', 'out3'), entryHash(src)), /unsafe path/);
  assert.ok(!fs.existsSync(path.join(d, 'a', 'escaped.txt')));
});

test('cloud folders are found on each system', () => {
  const home = tmpDir();
  const mk = (...p) => fs.mkdirSync(path.join(home, ...p), { recursive: true });
  mk('drive', 'Meu Drive', 'ClaudeUnify');
  mk('OneDrive - Company');
  mk('iCloudDrive');
  const win = detectCloudFolders({ home, platform: 'win32', env: {}, drives: [path.join(home, 'drive')] });
  assert.deepEqual(win.map((f) => [f.service, f.inUse]), [['Google Drive', true], ['iCloud', false], ['OneDrive', false]]);
  mk('Library', 'CloudStorage', 'GoogleDrive-a@b.c', 'My Drive');
  mk('Library', 'CloudStorage', 'Dropbox');
  mk('Library', 'Mobile Documents', 'com~apple~CloudDocs');
  const mac = detectCloudFolders({ home, platform: 'darwin', env: {} }).map((f) => f.service);
  for (const s of ['Google Drive', 'Dropbox', 'iCloud']) assert.ok(mac.includes(s), s);
});
