// The no-script fallback links take the kit's own gap, as the earlier audit asked ("match the
// kit's padding/gap tokens"), so they sit where the kit's links will once it is ready and do not
// move sideways when it takes over. Since hashira v3.5.0 the kit's tokens.css spaces them itself
// (the undefined site-nav is a flex row with gap: var(--nav-gap)), so a margin here would double it.
import fs from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { top } from '../src/render.mjs';

const css = (up) => /<style>([\s\S]*?)<\/style>/.exec(top({ org: 'skathio', title: 't', description: 'd', up, hasReleases: true }))[1].replace(/\s+/g, '');
const fallbackRule = (sheet) => /site-nav:not\(\[ready\]\)>a\{([^}]*)\}/.exec(sheet)?.[1] ?? null;

test('until the kit is ready the nav links are spaced by the kit\'s gap alone, with no margin, gap or padding of the page\'s own', () => {
  for (const up of ['', '../']) {
    const sheet = css(up);
    const rule = fallbackRule(sheet);
    assert.ok(rule, 'a rule for the links of a <site-nav> that is not ready');
    assert.deepEqual(rule.split(';').filter(Boolean), ['white-space:nowrap']);
    // A link's own gap (the brand's, between its mark and name) is inside it, not between links.
    for (const [, body] of sheet.matchAll(/site-nav[^{}]*>\s*a[^{}]*\{([^}]*)\}/g)) {
      assert.ok(!/(^|;)(margin|padding)/.test(body), `a nav link rule spaces the links: ${body}`);
    }
  }
});

test('the extra links take the kit\'s colours: the page colours only its fallback links', () => {
  const sheet = css('');
  for (const [, sel, body] of sheet.matchAll(/(site-nav[^{}]*>\s*a[^{}]*)\{([^}]*)\}/g)) {
    if (/(^|;)color:/.test(body)) assert.match(sel, /\.(nl|brand)\b/, `${sel} colours every link`);
  }
  assert.match(sheet, /site-nav>a\.nl\{color:var\(--muted\)\}/);
  assert.match(sheet, /site-nav>a\.nl:hover\{color:var\(--accent\)\}/);
  // Since hashira v3.5.1 the kit cancels the a:hover underline itself, but only while tokens.css
  // loads: this rule keeps the nav links plain on hover when _kit/ fails to load.
  assert.match(sheet, /site-nav>a:hover\{text-decoration:none\}/);
});

// The kit colours a fallback link as the brand, --accent on hover. This site's fallback brand has
// always stayed --ink on hover; its own colour outranks the kit's hover rule and keeps it so.
test('the fallback brand link keeps its own --ink colour, so it does not take the kit\'s hover accent', () => {
  const brand = /site-nav>a\.brand\{([^}]*)\}/.exec(css(''))?.[1] ?? '';
  assert.ok(brand.split(';').includes('color:var(--ink)'), brand);
});

test('the page sets no --nav-gap of its own, so the gap is the kit\'s at every width', () => {
  assert.ok(!/(^|[;{])--nav-(gap|pad|h):/.test(css('')));
});

// hashira v3.4.0's pages-upload needs neither grant (upload-pages-artifact hands the tar to
// upload-artifact on the runner's own token), and its own-build template gives the build job
// contents: read alone. That job runs npm and holds the org read token, so it must not be able to
// mint an OIDC token or publish Pages.
test('the build job holds contents: read alone; only deploy can mint an OIDC token or publish Pages', () => {
  const yml = fs.readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const perms = (id) => {
    const body = new RegExp(`\\n {2}${id}:\\n([\\s\\S]*?)(?=\\n {2}\\S|$)`).exec(yml)?.[1] ?? '';
    const lines = /\n {4}permissions:\n((?: {6}.*\n?)*)/.exec(body)?.[1] ?? '';
    return lines.split('\n').map((l) => l.replace(/#.*$/, '').trim()).filter(Boolean).sort();
  };
  assert.deepEqual(perms('build'), ['contents: read']);
  assert.deepEqual(perms('deploy'), ['id-token: write', 'pages: write']);
});
