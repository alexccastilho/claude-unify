import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function findOnPath(name, env = process.env) {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', '.com', ''] : [''];
  for (const dir of (env.PATH || env.Path || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = path.join(dir.replace(/^"|"$/g, ''), name + ext);
      try {
        if (fs.statSync(p).isFile()) return p;
      } catch {
        // not here
      }
    }
  }
  return null;
}

// On Windows an npm install exposes only claude.cmd, which cannot be started without a
// shell. The real program sits next to it, and calling it directly avoids shell quoting.
function claudeBinary() {
  if (process.env.CLAUDE_UNIFY_CLAUDE_BIN) return process.env.CLAUDE_UNIFY_CLAUDE_BIN;
  const found = findOnPath('claude');
  if (found && /\.(cmd|bat)$/i.test(found)) {
    const pkg = path.join(path.dirname(found), 'node_modules', '@anthropic-ai', 'claude-code');
    for (const rel of [['bin', 'claude.exe'], ['cli.js']]) {
      const p = path.join(pkg, ...rel);
      if (fs.existsSync(p)) return p;
    }
  }
  return found || 'claude';
}

export function runClaude(args) {
  const bin = claudeBinary();
  const isScript = /\.(mjs|cjs|js)$/i.test(bin);
  const env = { ...process.env };
  delete env.CLAUDECODE;
  const r = spawnSync(isScript ? process.execPath : bin, isScript ? [bin, ...args] : args, {
    encoding: 'utf8',
    env,
    timeout: 10 * 60 * 1000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { ok: !r.error && r.status === 0, err: (r.error?.message || r.stderr || r.stdout || '').trim() };
}

// Arguments of `claude plugin marketplace add`. null when the source cannot be fully
// expressed: adding it without a part would change what the user chose.
export function marketplaceSourceArgs(source) {
  if (!source || source.path && source.source !== 'directory' && source.source !== 'file') return null;
  const place = { github: source.repo, git: source.url, url: source.url, directory: source.path, file: source.path }[source.source];
  const sparse = source.sparsePaths || [];
  const parts = [place, ...(Array.isArray(sparse) ? sparse : [null])];
  if (source.ref) parts.push(source.ref);
  if (!parts.every((p) => typeof p === 'string' && p && !p.startsWith('-'))) return null;
  return [source.ref ? `${place}#${source.ref}` : place, ...(sparse.length ? ['--sparse', ...sparse] : [])];
}
