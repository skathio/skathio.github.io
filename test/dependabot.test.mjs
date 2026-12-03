// Dependabot update failures on /ci/: when one clears. A failed update clears when a later run for
// the same ecosystem and directory passes, or when the repo's .github/dependabot.yml no longer
// lists that ecosystem and directory and the directory is gone from the repo or holds none of the
// ecosystem's manifests, because then no job, version or security, runs there again. Security
// updates need no config entry, so a directory that still holds a manifest keeps its row. Every
// doubt about the config keeps the row. The cases come from rogue on 30 Nov 2026: its docs-site/
// was removed with its npm entry, and the failed "npm_and_yarn in /docs-site for vite" update
// stayed on the page; and from hashira on 3 Dec 2026: its npm pins moved from
// .github/actions/quality-gate/ to deps/quality-gate/, the action stayed, and the failed
// "npm_and_yarn in /.github/actions/quality-gate" update stayed on the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectRuns } from '../src/collect.mjs';
import { parseUpdates, stillConfigured, normDir, manifestsGone } from '../src/dependabot.mjs';

const ORG = 'skathio';
const PATH = 'dynamic/dependabot/dependabot-updates';
const CONFIG = '/repos/skathio/rogue/contents/.github/dependabot.yml';
const CONFIG_YAML = '/repos/skathio/rogue/contents/.github/dependabot.yaml';

// rogue's dependabot.yml as it is now: github-actions and nuget at the root, no npm.
const ROGUE_NOW = `version: 2
updates:
  # Refresh third-party GitHub Actions pinned by SHA across the repo weekly.
  - package-ecosystem: "github-actions"
    directory: "/"
    schedule:
      interval: "weekly"
    groups:
      github-actions:
        patterns: ["*"]

  - package-ecosystem: "nuget"
    directory: "/"
    schedule:
      interval: "weekly"
    ignore:
      - dependency-name: "MediatR"
        versions: [">=13.0.0"]
      - dependency-name: "Microsoft.CodeAnalysis.CSharp"
`;
const ROGUE_BEFORE = `${ROGUE_NOW}
  - package-ecosystem: "npm"
    directory: "/docs-site"
    schedule:
      interval: "weekly"
`;

let nextId = 45402932000;
const run = (minute, name, conclusion = 'failure') => {
  const id = nextId++;
  return {
    id, name, path: PATH, event: 'dynamic', status: 'completed', conclusion,
    created_at: `2026-11-24T13:${String(minute).padStart(2, '0')}:00Z`,
    html_url: `https://github.com/${ORG}/rogue/actions/runs/${id}`,
    head_repository: { full_name: `${ORG}/rogue` },
  };
};
// rogue's runs on 24 Nov: the docs-site job passed, then two named-package updates failed.
const ROGUE_RUNS = () => [
  run(26, 'npm_and_yarn in /docs-site for vite - Update #1727775891'),
  run(25, 'npm_and_yarn in /docs-site for esbuild - Update #1727775855'),
  run(23, 'nuget in /. - Update #1727775070', 'success'),
  run(15, 'npm_and_yarn in /docs-site - Update #1727775102', 'success'),
  run(14, 'github_actions in /. - Update #1727775030', 'success'),
];

const file = (text) => ({ encoding: 'base64', content: Buffer.from(text).toString('base64') });

// config: the dependabot.yml answer (a string, an answer object, an Error to throw, or undefined
// for a 404); yaml: the same for dependabot.yaml; present: the repo paths that exist (any other
// is a 404) each listing a package.json, an object from path to its listing, or an Error every
// directory lookup throws.
const NPM_DIR = [{ name: 'package.json', type: 'file' }, { name: 'src', type: 'dir' }];
async function read(runs, { config, yaml, present = [] } = {}) {
  const listings = Array.isArray(present) ? Object.fromEntries(present.map((d) => [d, NPM_DIR])) : present;
  const paths = [];
  const answer = (a) => {
    if (a instanceof Error) throw a;
    if (a === undefined) return null;
    return typeof a === 'string' ? file(a) : a;
  };
  const client = {
    json: async (p, { allow404 = false } = {}) => {
      paths.push(p);
      if (p.includes('/actions/runs?')) return { total_count: runs.length, workflow_runs: runs };
      if (p === CONFIG) return answer(config);
      if (p === CONFIG_YAML) return answer(yaml);
      if (present instanceof Error) throw present;
      const dir = p.startsWith(`/repos/${ORG}/rogue/contents/`) && p.slice(`/repos/${ORG}/rogue/contents/`.length);
      if (dir && Object.hasOwn(listings, dir)) return listings[dir];
      if (allow404) return null;
      throw new Error(`no answer for ${p}`);
    },
  };
  const out = await collectRuns({ client, org: ORG, projects: [{ repo: 'rogue', private: false }], defaultBranches: { rogue: 'main' } });
  return { ...out, paths, names: out.failing.map((r) => r.workflow) };
}

test('rogue: a failed docs-site update clears once dependabot.yml no longer lists npm in /docs-site', async () => {
  const { failing, unread } = await read(ROGUE_RUNS(), { config: ROGUE_NOW });
  assert.deepEqual(failing, []);
  assert.deepEqual(unread, []);
});

test('rogue: the same failure shows while dependabot.yml still lists npm in /docs-site', async () => {
  const { failing } = await read(ROGUE_RUNS(), { config: ROGUE_BEFORE });
  assert.equal(failing.length, 1);
  assert.match(failing[0].workflow, /^npm_and_yarn in \/docs-site for vite - Update #1727775891$/);
  assert.equal(failing[0].count, 2, 'both named-package failures are one ecosystem-and-directory group');
  assert.equal(failing[0].since, '2026-11-24T13:25:00.000Z');
});

test('rogue: a later pass for npm in /docs-site clears it whatever the config says', async () => {
  const runs = [run(40, 'npm_and_yarn in /docs-site - Update #1727779999', 'success'), ...ROGUE_RUNS()];
  assert.deepEqual((await read(runs, { config: ROGUE_BEFORE })).failing, []);
});

test('a failing update whose ecosystem and directory are still configured stays until it passes', async () => {
  // hashira's quality-gate case: npm in a directory the config still lists.
  const config = 'version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /.github/actions/quality-gate\n';
  const failed = run(30, 'npm_and_yarn in /.github/actions/quality-gate - Update #1733097809');
  const { failing } = await read([failed], { config });
  assert.equal(failing.length, 1);
  assert.equal(failing[0].url, failed.html_url);
  assert.deepEqual((await read([run(31, 'npm_and_yarn in /.github/actions/quality-gate - Update #2', 'success'), failed], { config })).failing, []);
});

test('the same ecosystem in another directory does not keep a removed directory\'s failure', async () => {
  const config = 'version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /\n';
  assert.deepEqual((await read(ROGUE_RUNS(), { config })).failing, []);
});

test('the root spelt "/." in a run and "/" in the config is the same directory', async () => {
  const failed = [run(30, 'github_actions in /. - Update #9')];
  assert.equal((await read(failed, { config: ROGUE_NOW })).failing.length, 1);
  assert.deepEqual((await read([run(31, 'github_actions in / for actions/checkout - Update #10', 'success'), ...failed], { config: ROGUE_NOW })).failing, [], 'one group');
});

test('a multi-directory job stays while any of its directories is configured or still there', async () => {
  const npmOnly = 'version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /\n';
  const withRoot = [run(30, 'nuget in /, /bench/Rogue.Bench for MinVer - Update #1')];
  assert.equal((await read(withRoot, { config: ROGUE_NOW })).failing.length, 1);
  assert.equal((await read(withRoot, { config: npmOnly })).failing.length, 1, 'the root always exists');
  const subdirs = [run(30, 'nuget in /bench/A, /bench/B for MinVer - Update #1')];
  assert.deepEqual((await read(subdirs, { config: npmOnly })).failing, [], 'both gone');
  assert.equal((await read(subdirs, { config: npmOnly, present: ['bench/B'] })).failing.length, 1, 'one still there');
});

test('a failed security update in an unconfigured directory that still exists stays: security updates need no config entry', async () => {
  const lodash = [run(30, 'npm_and_yarn in /. for lodash - Update #1')];
  assert.equal((await read(lodash, { config: ROGUE_NOW })).failing.length, 1);
  assert.equal((await read(ROGUE_RUNS(), { config: ROGUE_NOW, present: ['docs-site'] })).failing.length, 1, 'docs-site unlisted but back');
});

test('a directory lookup that fails counts as present', async () => {
  assert.equal((await read(ROGUE_RUNS(), { config: ROGUE_NOW, present: new Error('HTTP 500') })).failing.length, 1);
});

test('manifestsGone looks up each directory once, encoded, and refuses names it cannot look up safely', async () => {
  const paths = [];
  const client = { json: async (p) => { paths.push(p); return null; } };
  const npm = (dirs) => ({ ecosystem: 'npm_and_yarn', dirs });
  assert.equal(await manifestsGone(client, ORG, 'rogue', npm(['/docs-site', '/a/@b+c'])), true);
  assert.deepEqual(paths, [`/repos/${ORG}/rogue/contents/docs-site`, `/repos/${ORG}/rogue/contents/a/%40b%2Bc`]);
  for (const dirs of [[], ['/'], ['/a/../b'], ['/a/./b'], ['/a b'], ['/a?x=1'], ['/a#b'], ['/a%2e'], ['//a'], [`/${'a'.repeat(256)}`], Array.from({ length: 11 }, (_, i) => `/d${i}`), null, 'docs-site']) {
    paths.length = 0;
    assert.equal(await manifestsGone(client, ORG, 'rogue', npm(dirs)), false, JSON.stringify(dirs));
    assert.ok(!paths.some((p) => /\.\.|[ ?#%]/.test(p)), JSON.stringify(paths));
  }
  assert.equal(await manifestsGone(client, ORG, 'rogue', npm(Array.from({ length: 10 }, (_, i) => `/d${i}`))), true, 'ten is the limit');
  assert.equal(await manifestsGone(client, ORG, 'rogue', null), false);
  assert.equal(await manifestsGone(client, ORG, 'rogue', {}), false);
});

// hashira on 3 Dec 2026: the npm entry moved to /deps/quality-gate; the action's folder stayed.
const HASHIRA_NOW = `${ROGUE_NOW}
  - package-ecosystem: "npm"
    directory: "/deps/quality-gate"
    schedule:
      interval: "weekly"
`;
const QG = '.github/actions/quality-gate';
const QG_NOW = [{ name: 'action.yml', type: 'file' }, { name: 'lib', type: 'dir' }];
const QG_RUNS = () => [
  run(40, 'npm_and_yarn in /deps/quality-gate - Update #1742832271', 'success'),
  run(36, 'npm_and_yarn in /.github/actions/quality-gate - Update #1733097809'),
];

test('hashira: a failed update clears once its directory is unlisted and holds no npm manifest, though the directory stays', async () => {
  const { failing, unread, paths } = await read(QG_RUNS(), { config: HASHIRA_NOW, present: { [QG]: QG_NOW } });
  assert.deepEqual(failing, []);
  assert.deepEqual(unread, []);
  assert.ok(paths.includes(`/repos/${ORG}/rogue/contents/.github/actions/quality-gate`));
});

test('hashira: the same failure shows while the directory still holds a package.json or a lockfile', async () => {
  for (const name of ['package.json', 'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'npm-shrinkwrap.json', 'bun.lock', 'bun.lockb', 'pnpm-workspace.yaml', '.yarnrc.yml', 'Package.JSON']) {
    const { names } = await read(QG_RUNS(), { config: HASHIRA_NOW, present: { [QG]: [...QG_NOW, { name, type: 'file' }] } });
    assert.deepEqual(names, ['npm_and_yarn in /.github/actions/quality-gate - Update #1733097809'], name);
  }
});

test('hashira: the same failure shows while dependabot.yml still lists the directory, manifest or not', async () => {
  const config = `${HASHIRA_NOW}  - package-ecosystem: npm\n    directory: /.github/actions/quality-gate\n`;
  assert.equal((await read(QG_RUNS(), { config, present: { [QG]: QG_NOW } })).failing.length, 1);
});

test('a listing that is not a plain list of named entries, or may be cut, counts as holding a manifest', async () => {
  const many = Array.from({ length: 1000 }, (_, i) => ({ name: `f${i}`, type: 'file' }));
  for (const listing of [{ name: 'quality-gate', type: 'file' }, [{ type: 'file' }], [null], ['package.json'], [{ name: 7 }], many, 'x', 0]) {
    assert.equal((await read(QG_RUNS(), { config: HASHIRA_NOW, present: { [QG]: listing } })).failing.length, 1, JSON.stringify(listing).slice(0, 60));
  }
  assert.deepEqual((await read(QG_RUNS(), { config: HASHIRA_NOW, present: { [QG]: many.slice(1) } })).failing, [], '999 entries is a full listing');
  assert.deepEqual((await read(QG_RUNS(), { config: HASHIRA_NOW, present: { [QG]: [] } })).failing, [], 'an empty folder holds nothing');
});

test('only ecosystems whose job reads the directory alone clear on a missing manifest', async () => {
  // github_actions and nuget scan beneath the directory they name, so only its removal clears them.
  for (const name of ['nuget in /bench/A - Update #1', 'github_actions in /bench/A - Update #1', 'pip in /bench/A - Update #1']) {
    assert.equal((await read([run(30, name)], { config: HASHIRA_NOW, present: { 'bench/A': [] } })).failing.length, 1, name);
    assert.deepEqual((await read([run(30, name)], { config: HASHIRA_NOW })).failing, [], `${name}: gone`);
  }
  const known = [['go_modules', 'go.mod'], ['go_modules', 'go.work'], ['cargo', 'Cargo.toml'], ['composer', 'composer.json']];
  for (const [eco, manifest] of known) {
    const runs = [run(30, `${eco} in /bench/A - Update #1`)];
    assert.deepEqual((await read(runs, { config: HASHIRA_NOW, present: { 'bench/A': [{ name: 'README.md' }] } })).failing, [], eco);
    assert.equal((await read(runs, { config: HASHIRA_NOW, present: { 'bench/A': [{ name: manifest }] } })).failing.length, 1, `${eco} with ${manifest}`);
  }
});

test('an npm manifest does not keep another ecosystem\'s row, nor the other way round', async () => {
  const listing = { 'bench/A': [{ name: 'go.mod' }] };
  assert.deepEqual((await read([run(30, 'npm_and_yarn in /bench/A - Update #1')], { config: HASHIRA_NOW, present: listing })).failing, []);
  assert.equal((await read([run(30, 'go_modules in /bench/A - Update #1')], { config: HASHIRA_NOW, present: listing })).failing.length, 1);
});

test('a multi-directory npm job clears only when every directory is gone or holds no manifest', async () => {
  const runs = [run(30, 'npm_and_yarn in /a, /b - Update #1')];
  assert.deepEqual((await read(runs, { config: HASHIRA_NOW, present: { a: [] } })).failing, []);
  assert.equal((await read(runs, { config: HASHIRA_NOW, present: { a: [], b: NPM_DIR } })).failing.length, 1);
});

test('directories lists and globs count as configured', async () => {
  const listed = 'version: 2\nupdates:\n  - package-ecosystem: npm\n    directories:\n      - "/site"\n      - /docs-site\n';
  assert.equal((await read(ROGUE_RUNS(), { config: listed })).failing.length, 1);
  const flow = 'version: 2\nupdates:\n  - package-ecosystem: npm\n    directories: ["/site", "/docs-site"]\n';
  assert.equal((await read(ROGUE_RUNS(), { config: flow })).failing.length, 1);
  const glob = 'version: 2\nupdates:\n  - package-ecosystem: npm\n    directories: ["/*"]\n';
  assert.equal((await read(ROGUE_RUNS(), { config: glob })).failing.length, 1);
});

test('dependabot.yaml is read when there is no dependabot.yml', async () => {
  assert.deepEqual((await read(ROGUE_RUNS(), { yaml: ROGUE_NOW })).failing, []);
  assert.equal((await read(ROGUE_RUNS(), { yaml: ROGUE_BEFORE })).failing.length, 1);
});

// Every doubt keeps the row.
for (const [label, opts] of [
  ['there is no dependabot file (security updates run without one)', {}],
  ['the file read fails', { config: new Error('GET: HTTP 500') }],
  ['the answer is not base64 content', { config: { encoding: 'none', content: '' } }],
  ['the answer is null-shaped', { config: { content: 42, encoding: 'base64' } }],
  ['the file is too large', { config: `version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /\n${'#'.repeat(70 * 1024)}\n` }],
  ['the file has no updates key', { config: 'version: 2\n' }],
  ['updates is empty', { config: 'version: 2\nupdates:\n' }],
  ['an entry has no directory', { config: 'version: 2\nupdates:\n  - package-ecosystem: npm\n' }],
  ['an entry has no ecosystem', { config: 'version: 2\nupdates:\n  - directory: /\n' }],
  ['a value is an alias', { config: 'version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: *dir\n' }],
  ['updates is a flow list', { config: 'version: 2\nupdates: [{package-ecosystem: npm, directory: /}]\n' }],
  ['the file is indented with tabs', { config: 'version: 2\nupdates:\n\t- package-ecosystem: npm\n\t  directory: /\n' }],
  ['the file holds several documents', { config: 'version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /\n---\nupdates:\n' }],
  ['updates is given twice (YAML keeps the last)', { config: 'version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /a\nupdates:\n  - package-ecosystem: npm\n    directory: /docs-site\n' }],
  ['a directory value continues on a deeper line', { config: 'version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /docs\n      -site\n' }],
  ['a line sits between the item and its keys', { config: 'version: 2\nupdates:\n  - package-ecosystem: npm\n   directory: /docs-site\n' }],
  ['a key is given twice', { config: 'version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /\n    directory: /x\n' }],
]) {
  test(`a failed update is kept when ${label}`, async () => {
    assert.equal((await read(ROGUE_RUNS(), opts)).failing.length, 1);
  });
}

test('an ecosystem whose config name is not known here is kept', async () => {
  assert.equal((await read([run(30, 'devcontainers in / - Update #1')], { config: ROGUE_NOW })).failing.length, 1);
});

test('a dynamic run that is not Dependabot is never matched against the config', async () => {
  const pages = { ...run(30, 'npm_and_yarn in /docs-site - Update #1'), path: 'dynamic/pages/pages-build-deployment' };
  assert.equal((await read([pages], { config: ROGUE_NOW })).failing.length, 1);
});

test('the config is read only when a Dependabot update is failing', async () => {
  const green = [run(30, 'github_actions in /. - Update #1', 'success')];
  assert.ok(!(await read(green, { config: ROGUE_NOW })).paths.some((p) => p.includes('/contents/')));
  assert.ok((await read(ROGUE_RUNS(), { config: ROGUE_NOW })).paths.includes(CONFIG));
});

test('parseUpdates reads rogue\'s file, comments and all', () => {
  assert.deepEqual(parseUpdates(ROGUE_BEFORE), [
    { ecosystem: 'github-actions', dirs: ['/'] },
    { ecosystem: 'nuget', dirs: ['/'] },
    { ecosystem: 'npm', dirs: ['/docs-site'] },
  ]);
  assert.deepEqual(parseUpdates('updates:\n  - package-ecosystem: "npm" # the site\n    directory: \'/a #b\'\n'), [{ ecosystem: 'npm', dirs: ['/a #b'] }]);
  assert.deepEqual(parseUpdates('updates:\n- package-ecosystem: npm\n  directory: /\nregistries:\n  x: y\n'), [{ ecosystem: 'npm', dirs: ['/'] }], 'unindented items, then another key');
  for (const bad of [undefined, null, 42, '']) assert.equal(parseUpdates(bad), null);
});

test('normDir gives one spelling for each directory', () => {
  for (const [given, want] of [['/', '/'], ['/.', '/'], ['.', '/'], ['./', '/'], ['', '/'], ['/docs-site', '/docs-site'], ['/docs-site/', '/docs-site'], ['docs-site', '/docs-site'], ['./docs-site', '/docs-site']]) {
    assert.equal(normDir(given), want, JSON.stringify(given));
  }
});

test('stillConfigured: no job, or an unknown ecosystem, is configured', () => {
  assert.equal(stillConfigured([], null), true);
  assert.equal(stillConfigured([], { ecosystem: 'npm_and_yarn', dirs: ['/'] }), false);
  assert.equal(stillConfigured([], { ecosystem: 'something_new', dirs: ['/'] }), true);
});
