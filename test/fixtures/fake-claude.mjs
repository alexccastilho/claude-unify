// Minimal stand-in for the `claude` CLI: changes the same files the real one does.
import fs from 'node:fs';
import path from 'node:path';

const home = process.env.CLAUDE_UNIFY_HOME;
const dir = process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
const files = {
  settings: path.join(dir, 'settings.json'),
  installed: path.join(dir, 'plugins', 'installed_plugins.json'),
  markets: path.join(dir, 'plugins', 'known_marketplaces.json'),
  claudeJson: path.join(process.env.CLAUDE_CONFIG_DIR || home, '.claude.json'),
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
    // Adding a known name again only changes its source.
    const [src, ref] = d.split('#');
    const name = path.basename(src).replace(/\.git$/, '');
    const source = { ...(src.includes('://') ? { source: 'git', url: src } : { source: 'github', repo: src }), ...(ref ? { ref } : {}) };
    const s = read(files.settings, {});
    const declared = s.extraKnownMarketplaces?.[name]?.source;
    if (declared && JSON.stringify(declared) !== JSON.stringify(source)) fail("its source doesn't match its extraKnownMarketplaces entry");
    s.extraKnownMarketplaces = { ...s.extraKnownMarketplaces, [name]: { source } };
    write(files.settings, s);
    m[name] = { source };
  } else if (c === 'remove') {
    // Removing a marketplace uninstalls its plugins.
    delete m[d];
    const inst = read(files.installed, { version: 2, plugins: {} });
    for (const id of Object.keys(inst.plugins)) if (id.endsWith(`@${d}`)) delete inst.plugins[id];
    write(files.installed, inst);
  }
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
  if (b === 'add-json' && d.includes('simulated-broken')) fail('simulated failure');
  if (b === 'add-json') j.mcpServers[c] = JSON.parse(d);
  else if (b === 'remove') delete j.mcpServers[c];
  write(files.claudeJson, j);
} else fail(`unsupported command: ${process.argv.slice(2).join(' ')}`);
