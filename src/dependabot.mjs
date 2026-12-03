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

// The lines of the `updates` list as { indent, body }, comments and blanks dropped, or null when
// the file is not one this reader follows.
function updatesLines(text) {
  if (typeof text !== 'string' || text.length > MAX_BYTES) return null;
  const lines = text.split(/\r?\n/).map(stripComment).filter((l) => l.trim() !== '');
  if (lines.some((l) => /^\s*\t/.test(l) || /^(---|\.\.\.)\s*$/.test(l))) return null;
  const start = lines.findIndex((l) => /^updates:\s*$/.test(l));
  // A second `updates` key replaces the first in YAML: which one wins is not this reader's call.
  if (start < 0 || lines.filter((l) => /^updates\s*:/.test(l)).length !== 1) return null;
  const out = [];
  for (const line of lines.slice(start + 1)) {
    const body = line.trim();
    const indent = line.length - line.trimStart().length;
    // The next top-level key ends the list; YAML allows the list's own "- " at column 0.
    if (indent === 0 && !body.startsWith('- ')) break;
    out.push({ indent, body });
  }
  return out;
}

// The list's items, each as its key lines at one indent, with the "- " taken off the first.
// A deeper line stays with its item for a "directories" list; null when the shape is not a list.
function splitItems(lines) {
  if (!lines.length) return null;
  const itemIndent = lines[0].indent;
  const items = [];
  for (const { indent, body } of lines) {
    if (indent < itemIndent) return null;
    if (indent > itemIndent) { items.at(-1)?.push({ indent, body }); continue; }
    if (!body.startsWith('- ')) return null;
    const rest = body.slice(2);
    items.push([{ indent: indent + 2 + rest.length - rest.trimStart().length, body: rest.trimStart() }]);
  }
  return items;
}

// Sets one key the reader needs; false when its value cannot be read with certainty.
function setKey(item, key, value) {
  if (key in item) return false;
  if (key === 'directories') {
    item[key] = value.trim() === '' ? [] : flowList(value);
    return item[key] !== undefined;
  }
  item[key] = scalar(value);
  return item[key] !== undefined;
}

const NEEDED = new Set(['package-ecosystem', 'directory', 'directories']);

// The item's ecosystem and directories, or null when one is missing or unreadable.
function itemResult(item) {
  const dirs = [...(item.directory !== undefined ? [item.directory] : []), ...(item.directories ?? [])];
  if (!item['package-ecosystem'] || !dirs.length || dirs.includes(undefined)) return null;
  return { ecosystem: item['package-ecosystem'], dirs };
}

// Reads one line at the item's key indent into item; false when it is not a "key: value" line or
// a needed value is unreadable. Returns what the deeper lines after it may be: 'list' for a
// directories list, 'none' after a needed one-line value (a deeper line would continue it, so
// the value is unknown), 'any' after a key this reader does not need.
function readKeyLine(item, body) {
  const kv = /^([A-Za-z-]+):(?:\s+(.*))?$/.exec(body);
  if (!kv) return false;
  const [, key, value = ''] = kv;
  if (!NEEDED.has(key)) return 'any';
  if (!setKey(item, key, value)) return false;
  return key === 'directories' && value.trim() === '' ? 'list' : 'none';
}

// One item's ecosystem and directories, or null. Deeper lines belong to keys this reader does
// not need, unless they list directories.
function readItem(lines) {
  const keyIndent = lines[0].indent;
  const item = {};
  let deeper = 'any';
  for (const { indent, body } of lines) {
    if (indent < keyIndent) return null;
    if (indent === keyIndent) deeper = readKeyLine(item, body);
    else if (deeper === 'list' && body.startsWith('- ')) item.directories.push(scalar(body.slice(2)));
    else if (deeper !== 'any') return null;
    if (deeper === false) return null;
  }
  return itemResult(item);
}

// The `updates` list as [{ ecosystem, dirs }], or null when it cannot be read with certainty.
// Reads block style only, the style GitHub's docs and every repo here use.
export function parseUpdates(text) {
  const lines = updatesLines(text);
  const items = lines && splitItems(lines);
  if (!items) return null;
  const out = items.map(readItem);
  return out.includes(null) ? null : out;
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
const SEGMENT = /^[A-Za-z0-9._@+-]{1,255}$/;
const MAX_DIRS = 10;

// The files an ecosystem's update job needs in the directory it names, for the ecosystems whose
// job reads that directory alone. Others (github_actions and nuget scan beneath it, pip reads
// requirements folders) are not here, so only their directory leaving the repo can clear them.
// Lockfiles and workspace files count too: a stray one keeps the row, which is the safe side.
const MANIFESTS = new Map([
  ['npm_and_yarn', ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.yarnrc.yml', 'bun.lock', 'bun.lockb']],
  ['go_modules', ['go.mod', 'go.sum', 'go.work']],
  ['cargo', ['cargo.toml', 'cargo.lock']],
  ['composer', ['composer.json', 'composer.lock']],
]);
// The contents API lists at most 1000 entries; a listing that long may be cut, so proves nothing.
const MAX_LISTING = 1000;

// Whether one looked-up directory still gives the job something to update: a 404 does not; a
// listing does only if it holds one of the ecosystem's manifests. Anything else (a file, an odd
// entry, a cut listing, an ecosystem with no known manifests) counts as yes.
function holdsManifest(res, manifests) {
  if (res === null) return false;
  if (!manifests || !Array.isArray(res) || res.length >= MAX_LISTING) return true;
  return res.some((e) => typeof e?.name !== 'string' || manifests.includes(e.name.toLowerCase()));
}

// True only when no update job, version or security, can run for this ecosystem in any directory
// the job names: each is gone from the default branch, or holds none of the ecosystem's manifests.
// Security updates run without a config entry, so an unlisted directory that still holds a
// manifest keeps its row. The root always counts as holding one. Any name this cannot look up
// safely, or a failed read, counts as holding one.
export async function manifestsGone(client, org, repo, job) {
  const dirs = job?.dirs;
  if (!Array.isArray(dirs) || !dirs.length || dirs.length > MAX_DIRS) return false;
  const manifests = MANIFESTS.get(job.ecosystem);
  for (const dir of dirs) {
    const segments = String(dir).split('/').slice(1);
    if (dir === '/' || !segments.every((s) => SEGMENT.test(s) && s !== '.' && s !== '..')) return false;
    try {
      const res = await client.json(`/repos/${org}/${repo}/contents/${segments.map(encodeURIComponent).join('/')}`, { allow404: true });
      if (holdsManifest(res, manifests)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

// False only when the config is known and lists none of the job's directories for its ecosystem.
export function stillConfigured(updates, job) {
  if (!job) return true;
  const names = CONFIG_NAMES.get(job.ecosystem);
  if (!names) return true;
  return updates.some((u) => names.includes(u.ecosystem)
    && u.dirs.some((d) => GLOB.test(d) || job.dirs.includes(normDir(d))));
}
