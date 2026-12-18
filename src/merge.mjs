import { equal } from './util.mjs';

// Three-way merge per item. `base` is this machine's last successful sync; without
// it (first time) both sides are joined.
export function merge3({ base, local, remote, preferOnConflict }) {
  const prefer = preferOnConflict || (base ? 'local' : 'remote');
  const b = base || new Map();
  const merged = new Map();
  const conflicts = [];
  const ids = new Set([...b.keys(), ...local.keys(), ...remote.keys()]);

  for (const id of ids) {
    const bv = b.get(id);
    const lv = local.get(id);
    const rv = remote.get(id);
    let result;
    if (equal(lv, rv)) result = lv;
    else if (base && equal(lv, bv)) result = rv;
    else if (base && equal(rv, bv)) result = lv;
    else if (lv === undefined) result = rv; // a change beats a removal
    else if (rv === undefined) result = lv;
    else {
      result = prefer === 'local' ? lv : rv;
      conflicts.push({ id, winner: prefer });
    }
    if (result !== undefined) merged.set(id, result);
  }
  return { merged, conflicts };
}

export function diff(from, to) {
  const ops = [];
  for (const [id, value] of to) {
    if (!from.has(id)) ops.push({ id, op: 'add', to: value });
    else if (!equal(from.get(id), value)) ops.push({ id, op: 'update', from: from.get(id), to: value });
  }
  for (const [id, value] of from) {
    if (!to.has(id)) ops.push({ id, op: 'remove', from: value });
  }
  return ops;
}

export const kindOf = (id) => id.slice(0, id.indexOf(id.startsWith('settings.') ? '.' : ':'));
export const nameOf = (id) => id.slice(id.indexOf(id.startsWith('settings.') ? '.' : ':') + 1);

function globToRegex(glob) {
  const re = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${re}$`);
}

export function makeExcluder(patterns = []) {
  const res = patterns.map(globToRegex);
  return (id) => res.some((re) => re.test(id));
}

export function filterMap(map, keep) {
  return new Map([...map].filter(([id]) => keep(id)));
}
