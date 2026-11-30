// Which Dependabot update jobs a repo still configures, for /ci/: a failed update for an ecosystem
// and directory that .github/dependabot.yml no longer lists will never run again, so no later pass
// can clear it. The config comes from the repo and is untrusted.
//
// Every doubt keeps the row: this list only removes rows, and a failure shown too long is safer
// than one hidden. So null (show everything) is the answer when the file is missing, too large,
// or written in any YAML this reader does not follow, and a run's ecosystem counts as configured
// unless it is one whose config name is known here.

const MAX_BYTES = 64 * 1024;
const FILES = ['.github/dependabot.yml', '.github/dependabot.yaml'];

// A run names the ecosystem as Dependabot's job does; the config names it as the docs do. Only the
// pairs known here can clear a row. Extra config names are harmless: they only keep more rows.
const CONFIG_NAMES = new Map([
  ['npm_and_yarn', ['npm', 'bun']],
  ['github_actions', ['github-actions']],
  ['nuget', ['nuget']],
  ['pip', ['pip', 'uv']],
  ['go_modules', ['gomod']],
  ['bundler', ['bundler']],
  ['cargo', ['cargo']],
  ['composer', ['composer']],
  ['docker', ['docker', 'docker-compose']],
  ['maven', ['maven']],
  ['gradle', ['gradle']],
  ['hex', ['mix']],
  ['terraform', ['terraform']],
  ['pub', ['pub']],
  ['elm', ['elm']],
  ['swift', ['swift']],
]);

// "/", "/.", "./" and "" are the root; a trailing "/" or "/." is dropped, so the run's spelling
// and the config's compare equal.
export const normDir = (d) => `/${String(d).trim().replace(/^\.?\/+/, '').replace(/\/+\.?$/, '').replace(/^\.$/, '')}`;

// A scalar value: plain, or one-line quoted. Anything YAML could read another way (an anchor,
// alias, tag, block or flow mapping) is undefined, which makes the whole file unknown.
function scalar(raw) {
  const v = raw.trim();
  const q = /^"([^"\\]*)"$/.exec(v) ?? /^'([^']*)'$/.exec(v);
  if (q) return q[1];
  if (v === '' || /^[&*!|>{[]/.test(v) || /["']/.test(v)) return undefined;
  return v;
}

// A "[a, b]" flow list of scalars, or undefined.
function flowList(raw) {
  const m = /^\[(.*)\]$/.exec(raw.trim());
  if (!m) return undefined;
  const items = m[1].split(',').map(scalar);
  return items.every((x) => x !== undefined) ? items : undefined;
}

// A comment starts at a "#" that begins the line or follows a space, outside quotes.
function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

// The `updates` list as [{ ecosystem, dirs }], or null when it cannot be read with certainty.
// Reads block style only, the style GitHub's docs and every repo here use.
export function parseUpdates(text) {
  if (typeof text !== 'string' || text.length > MAX_BYTES) return null;
  const lines = text.split(/\r?\n/).map(stripComment).filter((l) => l.trim() !== '');
  if (lines.some((l) => /^\s*\t/.test(l) || /^(---|\.\.\.)\s*$/.test(l))) return null;
  const start = lines.findIndex((l) => /^updates:\s*$/.test(l));
  if (start < 0 || lines.slice(0, start).some((l) => /^updates\s*:/.test(l))) return null;
  const items = [];
  let itemIndent = -1;
  let keyIndent = -1;
  let item = null;
  let listKey = null; // the key whose "- x" lines are being read, at keyIndent
  for (const line of lines.slice(start + 1)) {
    const indent = line.length - line.trimStart().length;
    const body = line.trim();
    // The next top-level key ends the list; YAML allows the list's own "- " at column 0.
    if (indent === 0 && !body.startsWith('- ')) break;
    if (itemIndent < 0) itemIndent = indent;
    let rest = body;
    if (indent === itemIndent) {
      if (!body.startsWith('- ')) return null;
      item = {};
      items.push(item);
      listKey = null;
      rest = body.slice(2);
      keyIndent = indent + 2 + (rest.length - rest.trimStart().length);
      rest = rest.trimStart();
    } else if (indent < itemIndent || !item) {
      return null;
    } else if (indent !== keyIndent) {
      if (listKey && indent > keyIndent && body.startsWith('- ')) {
        const v = scalar(body.slice(2));
        if (v === undefined) return null;
        item[listKey].push(v);
      }
      continue; // deeper lines belong to keys this reader does not need
    }
    const kv = /^([A-Za-z-]+):(?:\s+(.*))?$/.exec(rest);
    if (!kv) return null;
    const [, key, value = ''] = kv;
    listKey = null;
    if (key === 'package-ecosystem' || key === 'directory') {
      const v = scalar(value);
      if (v === undefined || key in item) return null;
      item[key] = v;
    } else if (key === 'directories') {
      if (key in item) return null;
      if (value.trim() === '') { item[key] = []; listKey = key; } else {
        const list = flowList(value);
        if (!list) return null;
        item[key] = list;
      }
    }
  }
  if (!items.length) return null;
  const out = [];
  for (const it of items) {
    const dirs = [...(it.directory !== undefined ? [it.directory] : []), ...(it.directories ?? [])];
    if (!it['package-ecosystem'] || !dirs.length) return null;
    out.push({ ecosystem: it['package-ecosystem'], dirs });
  }
  return out;
}

// The repo's configured updates on its default branch, or null when they cannot be known.
export async function dependabotUpdates(client, org, repo) {
  for (const file of FILES) {
    let res;
    try {
      res = await client.json(`/repos/${org}/${repo}/contents/${file}`, { allow404: true });
    } catch {
      return null;
    }
    if (res === null) continue;
    if (res?.encoding !== 'base64' || typeof res.content !== 'string' || res.content.length > 2 * MAX_BYTES) return null;
    return parseUpdates(Buffer.from(res.content, 'base64').toString('utf8'));
  }
  // No file: security updates still run without one, so a missing file proves nothing.
  return null;
}

const GLOB = /[*?[\]{}]/;

// False only when the config is known and lists none of the job's directories for its ecosystem.
export function stillConfigured(updates, job) {
  if (!job) return true;
  const names = CONFIG_NAMES.get(job.ecosystem);
  if (!names) return true;
  return updates.some((u) => names.includes(u.ecosystem)
    && u.dirs.some((d) => GLOB.test(d) || job.dirs.includes(normDir(d))));
}
