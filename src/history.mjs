// Joins the typed-prompt history (~/.claude/history.jsonl) of all machines.
import fs from 'node:fs';
import path from 'node:path';
import { readSealedJson, writeSealedJson } from './cloud.mjs';
import { P, fromPortableString, toPortableString } from './paths.mjs';
import { equal, realFile } from './util.mjs';

const PUBLISH_EVERY = 5 * 60 * 1000;

function parse(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    try {
      const e = JSON.parse(line);
      if (e && typeof e === 'object' && Number.isFinite(e.timestamp)) out.push(e);
    } catch {
      // half-written or foreign line: left alone in the file, not sent
    }
  }
  return out;
}
const idOf = (e) => JSON.stringify([e.timestamp, e.sessionId ?? null, e.display ?? null]);
const mapProject = (e, fn) => (typeof e.project === 'string' ? { ...e, project: fn(e.project) } : e);

export function syncHistory(cloud, { dryRun = false } = {}) {
  let text = '';
  try {
    text = fs.readFileSync(P.history(), 'utf8');
  } catch {
    // no history on this machine yet
  }
  const mine = parse(text);
  const have = new Set(mine.map(idOf));
  const extra = [];
  for (const o of cloud.others) {
    const entries = readSealedJson(cloud.key, path.join(o.dir, 'history.bin'))?.entries;
    for (const e of Array.isArray(entries) ? entries : []) {
      if (!e || !Number.isFinite(e.timestamp) || have.has(idOf(e))) continue;
      have.add(idOf(e));
      extra.push(mapProject(e, (p) => fromPortableString(p)));
    }
  }
  if (dryRun) return { added: extra.length };

  let all = mine;
  let added = 0;
  if (extra.length) {
    all = [...mine, ...extra].sort((a, b) => a.timestamp - b.timestamp);
    const file = realFile(P.history());
    const tmp = `${file}.unify-tmp`;
    fs.mkdirSync(path.dirname(tmp), { recursive: true });
    fs.writeFileSync(tmp, `${all.map((e) => JSON.stringify(e)).join('\n')}\n`, { mode: 0o600 });
    let current = '';
    try {
      current = fs.readFileSync(P.history(), 'utf8');
    } catch {
      // still no file
    }
    // Claude Code wrote meanwhile: give up now, the next pass joins everything.
    if (current === text) {
      try {
        fs.renameSync(tmp, file);
        added = extra.length;
      } catch {
        // file in use
      }
    }
    fs.rmSync(tmp, { force: true });
    if (!added) all = mine;
  }

  const file = path.join(cloud.ownDir, 'history.bin');
  let age = Infinity;
  try {
    age = Date.now() - fs.statSync(file).mtimeMs;
  } catch {
    // first time
  }
  if (all.length && age > PUBLISH_EVERY) {
    const entries = all.map((e) => mapProject(e, (p) => toPortableString(p)));
    if (!equal(readSealedJson(cloud.key, file)?.entries, entries)) writeSealedJson(cloud.key, file, { v: 1, entries });
  }
  return { added };
}
