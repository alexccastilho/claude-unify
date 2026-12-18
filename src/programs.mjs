// Lists programs that synced MCP servers, hooks and the status line call but that
// are not installed here. Nothing is installed automatically.
import fs from 'node:fs';
import { findOnPath } from './claude-cli.mjs';
import { P, claudeJsonPath } from './paths.mjs';
import { readJson } from './util.mjs';

const SHELL_WORDS = new Set(['if', 'for', 'while', 'case', 'cd', 'echo', 'export', 'set', 'test', 'true', 'exit', 'command', 'printf', '[', '[[', '{', '(', '!', ':', '.', 'source', 'eval', 'exec']);

function firstWord(command) {
  const m = /^\s*(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(command || '');
  return m ? m[1] || m[2] || m[3] : null;
}

export function missingPrograms() {
  const uses = new Map();
  const add = (program, user) => {
    // Variables and shell syntax cannot be judged without running them.
    if (!program || /[$%`(){}=;|&<>]/.test(program) || SHELL_WORDS.has(program)) return;
    if (/[\\/]/.test(program) ? fs.existsSync(program) : findOnPath(program)) return;
    uses.set(program, [...new Set([...(uses.get(program) || []), user])]);
  };
  for (const [name, cfg] of Object.entries(readJson(claudeJsonPath(), {}).mcpServers || {})) if (cfg?.command) add(cfg.command, `MCP ${name}`);
  const settings = readJson(P.settings(), {});
  for (const [event, entries] of Object.entries(settings.hooks || {})) {
    for (const h of (Array.isArray(entries) ? entries : []).flatMap((e) => e.hooks || [])) if (h.type === 'command') add(firstWord(h.command), `hook ${event}`);
  }
  if (settings.statusLine?.command) add(firstWord(settings.statusLine.command), 'statusLine');
  return [...uses].map(([program, usedBy]) => ({ program, usedBy }));
}
