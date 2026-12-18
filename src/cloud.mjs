// The cloud folder is the only transport. Layout:
//   <cloud>/ClaudeUnify/options.json            choices shared by all machines, written at the first setup
//   <cloud>/ClaudeUnify/machines/<id>/...       written only by machine <id>, read by the others
// One writer per file means the cloud app never sees two edits of the same file.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { keyCheck, keyMatches, openBuffer, sealBuffer } from './crypto.mjs';
import { t } from './i18n.mjs';
import { homeDir } from './paths.mjs';
import { readJson, writeJson } from './util.mjs';

export const FOLDER = 'ClaudeUnify';
const MY_DRIVE = ['My Drive', 'Meu Drive', 'Mi unidad', 'Mon Drive', 'Meine Ablage', 'Il mio Drive', 'O meu disco'];

const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const list = (p) => {
  try {
    return fs.readdirSync(p);
  } catch {
    return [];
  }
};

export function detectCloudFolders({ home = homeDir(), platform = process.platform, env = process.env, drives } = {}) {
  const found = [];
  const add = (service, dir) => {
    if (dir && isDir(dir) && !found.some((f) => path.resolve(f.path) === path.resolve(dir))) {
      found.push({ service, path: path.resolve(dir), inUse: isDir(path.join(dir, FOLDER)) });
    }
  };
  if (platform === 'win32') {
    const letters = drives ?? [...'DEFGHIJKLMNOPQRSTUVWXYZ'].map((l) => `${l}:\\`);
    for (const d of letters) for (const n of MY_DRIVE) add('Google Drive', path.join(d, n));
    for (const k of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) add('OneDrive', env[k]);
    for (const base of [env.LOCALAPPDATA, env.APPDATA]) {
      if (!base) continue;
      try {
        for (const v of Object.values(readJson(path.join(base, 'Dropbox', 'info.json'), {}))) add('Dropbox', v?.path);
      } catch {
        // unreadable Dropbox file: the folder can still be given by hand
      }
    }
    add('iCloud', path.join(home, 'iCloudDrive'));
  }
  if (platform === 'darwin') {
    const base = path.join(home, 'Library', 'CloudStorage');
    for (const n of list(base)) {
      if (n.startsWith('GoogleDrive-')) for (const d of MY_DRIVE) add('Google Drive', path.join(base, n, d));
      else if (n.startsWith('OneDrive')) add('OneDrive', path.join(base, n));
      else if (n.startsWith('Dropbox')) add('Dropbox', path.join(base, n));
    }
    add('iCloud', path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs'));
  }
  for (const n of list(home)) {
    if (MY_DRIVE.some((d) => n === d || n.startsWith(`${d} (`))) add('Google Drive', path.join(home, n));
    else if (/^OneDrive( -|$)/.test(n)) add('OneDrive', path.join(home, n));
    else if (/^Dropbox( \(|$)/.test(n)) add('Dropbox', path.join(home, n));
  }
  return found;
}

export const cloudDir = (root) => path.join(root, FOLDER);
export const readOptions = (root) => readJson(path.join(cloudDir(root), 'options.json'), null);

export function writeOptions(root, { secrets, key, salt }) {
  const options = { v: 1, secrets, ...(key ? { password: { salt, check: keyCheck(key) } } : {}) };
  fs.mkdirSync(cloudDir(root), { recursive: true });
  fs.writeFileSync(path.join(cloudDir(root), 'options.json'), `${JSON.stringify(options, null, 2)}\n`, { flag: 'wx' });
  return options;
}

// What the machines already published, whatever options.json says.
export function publishedState(root) {
  const machines = path.join(cloudDir(root), 'machines');
  const magics = list(machines).flatMap((m) => ['config.bin', 'sessions.bin', 'history.bin'].map((f) => magicOf(path.join(machines, m, f)))).filter(Boolean);
  return { any: magics.length > 0, encrypted: magics.some((m) => m.startsWith('CUE')) };
}

function magicOf(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(4);
    return fs.readSync(fd, head, 0, 4, 0) === 4 ? head.toString('latin1') : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

const isLink = (p) => {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

export class CloudUnavailable extends Error {}

export function openCloud(config) {
  const options = config.previewOptions || readOptions(config.cloudRoot);
  if (!options) {
    throw new CloudUnavailable(t(`A pasta de nuvem não está acessível (${cloudDir(config.cloudRoot)}).`,
      `The cloud folder is not reachable (${cloudDir(config.cloudRoot)}).`));
  }
  if (options.v !== 1) throw new Error(t('Outra máquina usa uma versão mais nova do claude-unify. Atualize o plugin aqui.', 'Another machine uses a newer claude-unify. Update the plugin here.'));
  if (Boolean(options.password) !== Boolean(config.key) || (options.password && !config.previewOptions && !keyMatches(config.key, options.password.check))) {
    throw new Error(t('A senha desta máquina não confere com a da pasta de nuvem. Rode o setup de novo.', 'The password on this machine does not match the cloud folder. Run setup again.'));
  }
  const machinesDir = path.join(cloudDir(config.cloudRoot), 'machines');
  const others = list(machinesDir)
    .filter((n) => n !== config.machine && /^[\w.-]+$/.test(n) && !/^\.+$/.test(n) && isDir(path.join(machinesDir, n)))
    .map((n) => ({ machine: n, dir: path.join(machinesDir, n) }));
  const ownDir = path.join(machinesDir, config.machine);
  // Writing or cleaning through a planted link would reach files outside the cloud folder.
  const link = [machinesDir, ownDir, path.join(ownDir, 'files'), path.join(ownDir, 'blobs')].find(isLink);
  if (link) throw new Error(t(`Por segurança, nada foi sincronizado: ${link} é um atalho para outra pasta. Apague esse atalho.`, `Nothing was synced, to be safe: ${link} is a link to another folder. Delete that link.`));
  // A machine set up without secrets never sends them, even if options.json changes.
  return { options: { ...options, secrets: options.secrets === true && config.secrets !== false }, key: config.key || null, ownDir, others };
}

const MAX_SEALED_JSON = 256 * 1024 * 1024;
// null when missing, still being uploaded, or written with another password.
export function readSealedJson(key, file) {
  try {
    if (fs.statSync(file).size > MAX_SEALED_JSON) return null;
    return JSON.parse(openBuffer(key, fs.readFileSync(file)).toString('utf8'));
  } catch {
    return null;
  }
}

export function writeSealedJson(key, file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (isLink(file)) fs.unlinkSync(file);
  fs.writeFileSync(file, sealBuffer(key, Buffer.from(JSON.stringify(data))));
}

// A computer copied from another (cloned disk, migration) starts with the same machine
// id. Each list carries a mark; one this computer did not write gives the copy away.
export function writeOwn(key, file, data, markFile) {
  const previous = readSealedJson(key, file)?.mark;
  const mark = crypto.randomUUID();
  writeJson(markFile, { marks: [previous, mark].filter(Boolean) });
  writeSealedJson(key, file, { ...data, mark });
}

export function writtenByCopy(key, file, markFile) {
  const mark = readSealedJson(key, file)?.mark;
  const known = readJson(markFile, null)?.marks;
  return Boolean(mark && known && !known.includes(mark));
}

export const newMachineId = (label) => `${label}-${crypto.randomBytes(2).toString('hex')}`;

export function pruneCloudDir(dir, wanted) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!wanted.has(e.name) && !e.isDirectory()) fs.rmSync(path.join(dir, e.name), { force: true });
  }
}
