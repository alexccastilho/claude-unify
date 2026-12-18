// Minimal stand-in for the `claude` CLI: changes the same files the real one does.
import fs from 'node:fs';
import path from 'node:path';

const home = process.env.CLAUDE_UNIFY_HOME;
const dir = path.join(home, '.claude');
const files = {
  settings: path.join(dir, 'settings.json'),
  installed: path.join(dir, 'plugins', 'installed_plugins.json'),
  markets: path.join(dir, 'plugins', 'known_marketplaces.json'),
  claudeJson: path.join(home, '.claude.json'),
};
const read = (f, d) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : d);
const write = (f, v) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(v, null, 2));
};
fs.appendFileSync(path.join(home, 'claude-calls.log'), `${process.argv.slice(2).join(' ')}\n`);

const [a, b, c, d] = process.argv.slice(2);
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

if (a === 'plugin' && b === 'marketplace') {
  const m = read(files.markets, {});
  if (c === 'add') {
    const name = path.basename(d).replace(/\.git$/, '');
    m[name] = { source: d.includes('://') ? { source: 'git', url: d } : { source: 'github', repo: d } };
  } else if (c === 'remove') delete m[d];
  write(files.markets, m);
} else if (a === 'plugin') {
  const inst = read(files.installed, { version: 2, plugins: {} });
  const s = read(files.settings, {});
  s.enabledPlugins ||= {};
  if (b === 'install') {
    if (c.includes('broken')) fail('simulated failure');
    if (!read(files.markets, {})[c.split('@')[1]]) fail(`unknown marketplace for ${c}`);
    inst.plugins[c] = [{ scope: 'user' }];
    s.enabledPlugins[c] = true;
  } else if (b === 'uninstall') {
    delete inst.plugins[c];
    delete s.enabledPlugins[c];
  } else if (b === 'enable' || b === 'disable') s.enabledPlugins[c] = b === 'enable';
  write(files.installed, inst);
  write(files.settings, s);
} else if (a === 'mcp') {
  const j = read(files.claudeJson, {});
  j.mcpServers ||= {};
  if (b === 'add-json') j.mcpServers[c] = JSON.parse(d);
  else if (b === 'remove') delete j.mcpServers[c];
  write(files.claudeJson, j);
} else fail(`unsupported command: ${process.argv.slice(2).join(' ')}`);
