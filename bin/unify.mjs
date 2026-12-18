#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { CloudUnavailable, cloudDir, detectCloudFolders, newMachineId, publishedState, readOptions, writeOptions } from '../src/cloud.mjs';
import { deriveKey, keyCheck, keyMatches, newSalt } from '../src/crypto.mjs';
import { currentLang, setLang, t } from '../src/i18n.mjs';
import { appOutdated, appScript, installApp, installSchedule, removeLegacyInstall, uninstallSchedule } from '../src/install.mjs';
import { P, setCloudRoot, unifyDir } from '../src/paths.mjs';
import { missingPrograms } from '../src/programs.mjs';
import { keepDays, realRoot, syncSessions } from '../src/sessions.mjs';
import { describeOp, loadConfig, log, sync } from '../src/sync.mjs';
import { readJson, writeJson } from '../src/util.mjs';
import { ensureWatcher, recordError, runWatcher, stopWatcher, watcherPid } from '../src/watch.mjs';

const CATEGORIES = {
  plugins: ['plugin:*', 'marketplace:*'],
  mcp: ['mcp:*'],
  settings: ['settings.*'],
  files: ['file:*'],
  sessions: [],
};
const FLAGS = new Set(['first', 'preview', 'password', 'quiet', 'dry-run', 'confirm-removals', 'no-secrets', 'no-schedule', 'no-watch', 'help']);
const VALUES = new Set(['folder', 'without', 'root', 'keep-days', 'lang', 'schedule', 'name']);

const help = () => t(`claude-unify: o mesmo Claude Code em todos os seus computadores, pela sua pasta de nuvem.

  unify detect                 procura as pastas de nuvem deste computador
  unify setup --folder <pasta> [opções]
      --preview                só mostra o que seria feito
      --first                  confirma que este é o primeiro computador
      --without <lista>        deixa de fora: plugins,mcp,settings,files,sessions
      --no-secrets             (1º computador) não envia senhas de MCP nem settings.env
      --password               (terminal) protege os dados com uma senha extra
      --root <nome>=<pasta>    pasta de projetos que muda de caminho entre computadores
      --keep-days <n>          por quantos dias o Claude Code guarda as conversas
      --name <nome>  --lang pt|en  --schedule <min>
  unify status                 o que mudaria, máquinas, vigia e programas que faltam
  unify sync                   sincroniza agora (--confirm-removals aceita remoção em massa)
  unify pause | resume         para ou retoma a sincronização neste computador
  unify exclude | include <padrão>   ex.: "mcp:meu-mcp", "settings.model", "file:skills/x"
  unify log [n]                últimas linhas do registro
  unify uninstall              desliga neste computador, sem apagar dados`,
`claude-unify: the same Claude Code on all your computers, through your cloud folder.

  unify detect                 looks for cloud folders on this computer
  unify setup --folder <folder> [options]
      --preview                only shows what would be done
      --first                  confirms this is the first computer
      --without <list>         leaves out: plugins,mcp,settings,files,sessions
      --no-secrets             (1st computer) does not send MCP passwords or settings.env
      --password               (terminal) protects the data with an extra password
      --root <name>=<folder>   project folder whose path differs between computers
      --keep-days <n>          how many days Claude Code keeps conversations
      --name <name>  --lang pt|en  --schedule <min>
  unify status                 what would change, machines, watcher and missing programs
  unify sync                   syncs now (--confirm-removals accepts a mass removal)
  unify pause | resume         stops or resumes syncing on this computer
  unify exclude | include <pattern>   e.g. "mcp:my-mcp", "settings.model", "file:skills/x"
  unify log [n]                last log lines
  unify uninstall              turns it off on this computer, keeping the data`);

function parseArgs(argv) {
  const args = { _: [], root: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      args._.push(a);
      continue;
    }
    const name = a.slice(2);
    if (FLAGS.has(name)) args[name] = true;
    else if (VALUES.has(name) && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) {
      const value = argv[++i];
      if (name === 'root') args.root.push(value);
      else args[name] = value;
    } else throw new Error(t(`Opção inválida: ${a}`, `Invalid option: ${a}`));
  }
  return args;
}

function section(title, list, max = 40) {
  if (!list.length) return;
  console.log(title);
  for (const x of list.slice(0, max)) console.log(`  ${x}`);
  if (list.length > max) console.log(t(`  ... e mais ${list.length - max}`, `  ... and ${list.length - max} more`));
}

function printConfig(r) {
  if (r.skipped) return console.log(r.skipped);
  printHeld(r);
  const inSync = () => console.log(t('Configuração: tudo sincronizado.', 'Configuration: everything in sync.'));
  if (r.dryRun) {
    section(t('Mudaria nesta máquina:', 'Would change on this machine:'), r.localOps.map(describeOp));
    section(t('Enviaria à nuvem:', 'Would send to the cloud:'), r.sendOps.map(describeOp));
    if (!r.localOps.length && !r.sendOps.length) inSync();
  } else {
    section(t('Aplicado nesta máquina:', 'Applied on this machine:'), r.applied);
    section(t('Enviado à nuvem:', 'Sent to the cloud:'), r.sent);
    section(t('Falhas (serão tentadas de novo):', 'Failures (will be tried again):'), r.failed.map((f) => `${f.op}: ${f.error}`));
    if (r.pending) console.log(t(`${r.pending} item(ns) ainda chegando pela nuvem.`, `${r.pending} item(s) still arriving from the cloud.`));
    if (!r.applied.length && !r.sent.length && !r.failed.length && !r.pending) inSync();
    if (r.applied.length) console.log(t('Reinicie o Claude Code para carregar as mudanças.', 'Restart Claude Code to load the changes.'));
  }
  section(t('Conflitos (mudou nos dois lados):', 'Conflicts (changed on both sides):'),
    r.conflicts.map((c) => `${c.id}: ${c.winner === 'local' ? t('fica o desta máquina', 'this machine wins') : t('fica o da nuvem', 'the cloud wins')}`));
}

function printHeld(r) {
  const why = {
    large: t('grande demais (limite de 64 MB ou 10 mil arquivos)', 'too large (limit of 64 MB or 10 thousand files)'),
    name: t('tem arquivo com nome que nem todo sistema aceita', 'has a file name that not every system accepts'),
    unreadable: t('não foi possível ler agora', 'could not be read now'),
  };
  section(t('Fora da sincronização por enquanto:', 'Not synced for now:'), (r.held || []).map(([id, reason]) => `${id}: ${why[reason]}`));
}

function printSessions(r) {
  if (r.disabled) return console.log(t('Conversas: desligado nesta máquina.', 'Conversations: turned off on this machine.'));
  if (r.unavailable) return console.log(r.message);
  if (r.skipped) return console.log(t('Conversas: outra cópia já está em andamento.', 'Conversations: another copy is already running.'));
  console.log(r.dryRun
    ? t(`Conversas e memória: receberia ${r.imported.length} arquivo(s), enviaria ${r.exported.length}, apagaria ${r.removed.length}, pendentes ${r.pending}. Histórico: ${r.history} linha(s) nova(s).`,
      `Conversations and memory: would receive ${r.imported.length} file(s), send ${r.exported.length}, delete ${r.removed.length}, pending ${r.pending}. History: ${r.history} new line(s).`)
    : t(`Conversas e memória: ${r.imported.length} arquivo(s) recebido(s), ${r.exported.length} enviado(s), ${r.removed.length} apagado(s), pendentes ${r.pending}. Histórico: ${r.history} linha(s) nova(s).`,
      `Conversations and memory: ${r.imported.length} file(s) received, ${r.exported.length} sent, ${r.removed.length} deleted, pending ${r.pending}. History: ${r.history} new line(s).`));
  section(t('Conversas continuadas em dois lugares (a versão menor vai para o backup):', 'Conversations continued in two places (the shorter version goes to the backup):'), r.conflicts.map((c) => `${c.rel} -> ${c.winner}`));
  section(t('Outras máquinas:', 'Other machines:'), r.others.map((o) => `${o.machine}: ${new Date(o.at).toLocaleString(currentLang() === 'pt' ? 'pt-BR' : 'en-US')}`));
  if (!r.others.length) console.log(t('Nenhuma outra máquina publicou ainda.', 'No other machine has published yet.'));
}

function printMissing() {
  section(t('Programas usados pela configuração que não estão instalados aqui:', 'Programs used by the configuration that are not installed here:'),
    missingPrograms().map((m) => `${m.program} (${m.usedBy.join(', ')})`));
}

// The password is typed in a terminal, so it never goes through a conversation.
function askPassword(question) {
  if (!process.stdin.isTTY) {
    throw new Error(t('Esta pasta usa senha extra. Rode este comando em um terminal seu, não pela conversa com o Claude.',
      'An extra password is needed. Run this command in a terminal of your own, not through the conversation with Claude.'));
  }
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      console.log();
      resolve(answer);
    });
    rl._writeToOutput = () => {};
  });
}

async function passwordFor(options, wantNew) {
  if (!options?.password && !wantNew) return {};
  const given = process.env.CLAUDE_UNIFY_PASSWORD;
  const password = given ?? await askPassword(t('Senha (não aparece ao digitar): ', 'Password (not shown while typing): '));
  if (options?.password) {
    const key = deriveKey(password, options.password.salt);
    if (!keyMatches(key, options.password.check)) throw new Error(t('Senha incorreta.', 'Wrong password.'));
    return { key };
  }
  if (password.length < 10) throw new Error(t('Use uma senha com 10 caracteres ou mais.', 'Use a password with 10 characters or more.'));
  if (given === undefined && password !== await askPassword(t('Repita a senha: ', 'Repeat the password: '))) {
    throw new Error(t('As senhas não são iguais.', 'The passwords do not match.'));
  }
  const salt = newSalt();
  return { key: deriveKey(password, salt), salt };
}

function integerArg(args, name, min) {
  if (args[name] === undefined) return null;
  const n = Number(args[name]);
  if (!Number.isInteger(n) || n < min) throw new Error(t(`Valor inválido em --${name}.`, `Invalid value in --${name}.`));
  return n;
}

// The first sync has to happen: waits for another one that is ending.
function whenFree(fn) {
  for (let i = 0; i < 60; i++) {
    const r = fn();
    if (!r.skipped) return r;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  }
  throw new Error(t('Outra sincronização está demorando. Tente de novo em alguns minutos.', 'Another sync is taking long. Try again in a few minutes.'));
}

async function cmdSetup(args) {
  const prev = readJson(P.config(), null);
  const old = prev?.version === 2 ? prev : {};
  setLang(args.lang || old.lang);
  const folder = args.folder || old.cloudRoot;
  if (!folder) throw new Error(t('Informe a pasta de nuvem com --folder. Rode `unify detect` para ver as opções.', 'Give the cloud folder with --folder. Run `unify detect` to see the options.'));
  if (!fs.existsSync(folder)) throw new Error(t(`A pasta não existe: ${folder}`, `The folder does not exist: ${folder}`));
  const cloudRoot = realRoot(folder);

  const without = args.without === undefined ? null : args.without.split(',').map((s) => s.trim()).filter(Boolean);
  for (const c of without || []) if (!Object.hasOwn(CATEGORIES, c)) throw new Error(t(`Categoria desconhecida: ${c}`, `Unknown category: ${c}`));
  const roots = { ...old.roots };
  for (const r of args.root) {
    const m = /^([A-Za-z0-9_]+)=(.+)$/.exec(r);
    if (!m) throw new Error(t('Use --root nome=pasta.', 'Use --root name=folder.'));
    roots[m[1]] = realRoot(m[2]);
  }
  const days = integerArg(args, 'keep-days', 1);
  const minutes = integerArg(args, 'schedule', 1) || 5;

  let options = readOptions(cloudRoot);
  const first = !options;
  if (first && !args.first) {
    throw new Error(t(`Não encontrei dados do claude-unify em ${cloudRoot}. Se você já configurou outro computador, espere o aplicativo da nuvem terminar de baixar ou confira a pasta. Se este é o primeiro, repita com --first.`,
      `No claude-unify data found in ${cloudRoot}. If you already set up another computer, wait for the cloud app to finish downloading or check the folder. If this is the first one, repeat with --first.`));
  }
  if (!first && args['no-secrets'] && options.secrets) throw new Error(t('A escolha sobre senhas foi feita no primeiro computador e vale para todos.', 'The choice about passwords was made on the first computer and applies to all.'));
  const published = publishedState(cloudRoot);
  if (first && published.any) {
    throw new Error(t(`Já existem dados de outros computadores em ${cloudDir(cloudRoot)}, mas falta o arquivo options.json. Espere a nuvem terminar de baixar. Para começar do zero, apague antes a pasta ClaudeUnify.`,
      `There is data from other computers in ${cloudDir(cloudRoot)}, but options.json is missing. Wait for the cloud app to finish downloading. To start over, delete the ClaudeUnify folder first.`));
  }
  if (!first && !options.password && (published.encrypted || args.password || (old.key && old.cloudRoot === cloudRoot))) {
    throw new Error(t('Esta pasta deveria ter senha extra, mas o options.json diz que não. Alguém pode ter alterado a pasta. Nada foi enviado. Para começar do zero, apague a pasta ClaudeUnify e configure de novo.',
      'This folder should have an extra password, but options.json says it does not. Someone may have changed the folder. Nothing was sent. To start over, delete the ClaudeUnify folder and set up again.'));
  }
  const { key, salt } = await passwordFor(options, args.password && first);

  const label = (args.name || os.hostname()).replace(/[^\w-]/g, '-').slice(0, 40) || 'machine';
  const claudeDir = process.env.CLAUDE_CONFIG_DIR ? path.resolve(process.env.CLAUDE_CONFIG_DIR) : null;
  const sameGroup = old.cloudRoot === cloudRoot && (old.claudeDir ?? null) === claudeDir && !first;
  // The suffix keeps two computers with the same name apart.
  const machine = sameGroup && !args.name ? old.machine : newMachineId(label);
  const all = Object.values(CATEGORIES).flat();
  const config = {
    version: 2,
    machine,
    cloudRoot,
    claudeDir,
    lang: currentLang(),
    secrets: first ? !args['no-secrets'] : options.secrets === true && !(sameGroup && old.secrets === false),
    roots,
    sessions: without ? !without.includes('sessions') : old.sessions !== false,
    exclude: without ? [...(old.exclude || []).filter((p) => !all.includes(p)), ...without.flatMap((c) => CATEGORIES[c])] : old.exclude || [],
    paused: false,
    ...(key ? { key } : {}),
  };
  setCloudRoot(cloudRoot);

  if (args.preview) {
    if (first) options = { v: 1, secrets: !args['no-secrets'], ...(key ? { password: { salt, check: keyCheck(key) } } : {}) };
    const preview = { ...config, previewOptions: options };
    console.log(t(`Prévia. Nada foi alterado. Pasta: ${cloudDir(cloudRoot)}`, `Preview. Nothing was changed. Folder: ${cloudDir(cloudRoot)}`));
    console.log(first ? t('Este será o primeiro computador.', 'This will be the first computer.')
      : t('Já existem dados de outro computador: os dois lados serão unidos e, em conflito, fica o que está na nuvem.', 'There is data from another computer: both sides will be joined and, in a conflict, the cloud wins.'));
    console.log(options.secrets ? t('Senhas de MCP e settings.env: serão sincronizadas.', 'MCP passwords and settings.env: will be synced.')
      : t('Senhas de MCP e settings.env: ficam só em cada máquina.', 'MCP passwords and settings.env: stay on each machine.'));
    console.log(t(`O Claude Code guarda conversas por ${days || keepDays()} dias.`, `Claude Code keeps conversations for ${days || keepDays()} days.`));
    printConfig(sync({ dryRun: true, config: preview }));
    printSessions(syncSessions({ dryRun: true, config: preview }));
    return;
  }

  stopWatcher(); // an old watcher runs old code
  fs.mkdirSync(unifyDir(), { recursive: true });
  fs.chmodSync(unifyDir(), 0o700); // backups and logs stay private too
  if (first) writeOptions(cloudRoot, { secrets: !args['no-secrets'], key, salt });
  removeLegacyInstall();
  if (machine !== old.machine) {
    // A new member of the group starts from zero, joining both sides.
    for (const f of [P.base(), P.sessionsIndex(), P.sessionsLast(), P.lastError(), P.configMark(), P.sessionsMark()]) fs.rmSync(f, { force: true });
  }
  writeJson(P.config(), config);
  installApp();
  printConfig(whenFree(() => sync()));
  if (days) {
    writeJson(P.settings(), { ...readJson(P.settings(), {}), cleanupPeriodDays: days });
    whenFree(() => sync());
  }
  printSessions(whenFree(() => syncSessions()));
  if (!args['no-schedule']) {
    const r = installSchedule(minutes);
    if (!r.ok) console.log(t(`A tarefa agendada não foi criada: ${r.err}`, `The scheduled task was not created: ${r.err}`));
  }
  if (!args['no-watch']) ensureWatcher(appScript());
  printMissing();
  console.log(t('Pronto. A sincronização agora é automática.', 'Done. Syncing is now automatic.'));
}

function cmdStatus() {
  const config = loadConfig();
  console.log(t(`Máquina: ${config.machine}\nPasta: ${cloudDir(config.cloudRoot)}`, `Machine: ${config.machine}\nFolder: ${cloudDir(config.cloudRoot)}`));
  printConfig(sync({ dryRun: true }));
  printSessions(syncSessions({ dryRun: true }));
  if (config.exclude.length) console.log(`${t('Fora da sincronização aqui', 'Not synced here')}: ${config.exclude.join(', ')}`);
  printMissing();
  const error = readJson(P.lastError(), null);
  if (error) console.log(t(`Falhando desde ${error.since}: ${error.message}`, `Failing since ${error.since}: ${error.message}`));
  console.log(config.paused ? t('Sincronização pausada neste computador.', 'Syncing is paused on this computer.')
    : watcherPid() ? t('Vigia em segundo plano: rodando.', 'Background watcher: running.')
      : t('Vigia em segundo plano: parado. Ele volta quando o Claude Code for aberto.', 'Background watcher: stopped. It comes back when Claude Code is opened.'));
}

function setPaused(paused) {
  loadConfig();
  writeJson(P.config(), { ...readJson(P.config(), {}), paused });
  if (paused) stopWatcher();
  else ensureWatcher(appScript());
  console.log(paused ? t('Sincronização pausada neste computador.', 'Syncing paused on this computer.') : t('Sincronização retomada.', 'Syncing resumed.'));
}

function cmdExclude(pattern, add) {
  if (!pattern) throw new Error(t('Informe o padrão.', 'Give the pattern.'));
  const set = new Set(loadConfig().exclude);
  if (add) set.add(pattern);
  else set.delete(pattern);
  writeJson(P.config(), { ...readJson(P.config(), {}), exclude: [...set] });
  console.log(`${t('Fora da sincronização aqui', 'Not synced here')}: ${[...set].join(', ') || '-'}`);
}

function cmdTick() {
  if (loadConfig().paused) return;
  if (watcherPid()) return; // the watcher does the work
  ensureWatcher(appScript());
  sync();
  syncSessions();
}

function hookStart() {
  if (readJson(P.config(), null)?.version !== 2) {
    if (fs.existsSync(P.tip())) return;
    fs.mkdirSync(unifyDir(), { recursive: true });
    fs.writeFileSync(P.tip(), '');
    process.stdout.write(JSON.stringify({ systemMessage: t('claude-unify instalado. Rode /unify:setup para escolher a pasta de nuvem.', 'claude-unify installed. Run /unify:setup to choose the cloud folder.') }));
    return;
  }
  // A second Claude Code profile on this computer is not the one being synced.
  const { claudeDir } = readJson(P.config(), {});
  const current = process.env.CLAUDE_CONFIG_DIR ? path.resolve(process.env.CLAUDE_CONFIG_DIR) : null;
  if (claudeDir !== undefined && claudeDir !== current) return;
  if (loadConfig().paused) return;
  const messages = [];
  const last = readJson(P.lastRun(), null);
  if (last && !last.seen && last.applied?.length) {
    const n = last.applied.length;
    const some = last.applied.slice(0, 5).join(', ') + (n > 5 ? ', ...' : '');
    messages.push(t(`claude-unify: ${n} mudança(s) de outra máquina (${some}). Reinicie a sessão para carregar tudo.`,
      `claude-unify: ${n} change(s) from another machine (${some}). Restart the session to load everything.`));
    writeJson(P.lastRun(), { ...last, seen: true });
  }
  const error = readJson(P.lastError(), null);
  if (error) messages.push(t(`claude-unify: falhando desde ${error.since}: ${error.message}`, `claude-unify: failing since ${error.since}: ${error.message}`));
  const s = readJson(P.sessionsLast(), null);
  if (s?.unavailable) messages.push(`claude-unify: ${s.message}`);
  else if (s && !s.seen && s.conflicts?.length) {
    messages.push(t(`claude-unify: ${s.conflicts.length} conversa(s) continuada(s) em dois lugares. Ficou a maior; a outra está em ${P.backups()}.`,
      `claude-unify: ${s.conflicts.length} conversation(s) continued in two places. The longer one stayed; the other is in ${P.backups()}.`));
    writeJson(P.sessionsLast(), { ...s, seen: true });
  }
  if (messages.length) process.stdout.write(JSON.stringify({ systemMessage: messages.join('\n') }));
  if (appOutdated()) {
    stopWatcher();
    installApp();
  }
  tickInBackground();
}

// The work goes to the background, so opening and closing Claude Code stays fast.
function tickInBackground() {
  if (process.env.CLAUDE_UNIFY_NO_WATCH || readJson(P.config(), null)?.version !== 2) return;
  spawn(process.execPath, [appScript(), 'tick', '--quiet'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const [cmd, sub] = args._;
  if (args.lang) {
    if (!['pt', 'en'].includes(args.lang)) throw new Error('--lang pt|en');
    setLang(args.lang);
  }
  if (args.help || !cmd || cmd === 'help') return console.log(help());
  switch (cmd) {
    case 'detect': {
      const found = detectCloudFolders();
      for (const f of found) console.log(`${f.service}: ${f.path}${f.inUse ? t('  (já usada pelo claude-unify)', '  (already used by claude-unify)') : ''}`);
      if (!found.length) console.log(t('Nenhuma pasta de nuvem encontrada. Instale o aplicativo da nuvem ou informe a pasta.', 'No cloud folder found. Install the cloud app or give the folder.'));
      return;
    }
    case 'setup':
      return cmdSetup(args);
    case 'status':
      return cmdStatus();
    case 'sync': {
      const dryRun = args['dry-run'] === true;
      const r = sync({ confirmRemovals: args['confirm-removals'] === true, dryRun });
      const s = syncSessions({ dryRun, confirmRemovals: args['confirm-removals'] === true });
      if (args.quiet) return;
      printConfig(r);
      return printSessions(s);
    }
    case 'pause':
      return setPaused(true);
    case 'resume':
      return setPaused(false);
    case 'exclude':
      return cmdExclude(sub, true);
    case 'include':
      return cmdExclude(sub, false);
    case 'watch':
      return runWatcher();
    case 'tick':
      return cmdTick();
    case 'log': {
      const lines = fs.existsSync(P.log()) ? fs.readFileSync(P.log(), 'utf8').trimEnd().split('\n') : [];
      return console.log(lines.slice(-Number(sub || 30)).join('\n') || t('(registro vazio)', '(empty log)'));
    }
    case 'hook':
      if (sub === 'start') return hookStart();
      if (sub === 'end') return tickInBackground();
      throw new Error('hook start|end');
    case 'uninstall':
      setPaused(true);
      uninstallSchedule();
      return console.log(t('Desligado neste computador. Seus dados continuam aqui e na nuvem. Para remover o plugin, use /plugin.',
        'Turned off on this computer. Your data stays here and in the cloud. To remove the plugin, use /plugin.'));
    default:
      throw new Error(`${t('Comando desconhecido', 'Unknown command')}: ${cmd}\n\n${help()}`);
  }
}

const background = process.argv.includes('--quiet') || ['hook', 'tick', 'watch'].includes(process.argv[2]);
try {
  await main();
} catch (err) {
  try {
    // The cloud app being closed for a moment is not an error to keep on record.
    if (background && err instanceof CloudUnavailable) log(err.message);
    else if (background) recordError(err);
  } catch {
    // nowhere to write it
  }
  if (!background) console.error(err.message);
  process.exitCode = background ? 0 : 1;
}
