// The viewer draws the Portal's own glass (MiOS #223 /portal/glass.css) when the render names it:
// only an https glass.css URL is taken, the theme carries it, and mios.css switches every overlay to
// the --mh-* glass under <html data-portal-glass="on"> (pseudo layers off, reduced transparency kept).
// Run: node --test tests/mios-portal-glass.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { MIOS_SSOT_DEFAULTS, portalGlassUrl, resolveMiosTheme } from '../src/lib/mios-theme.ts';

const css = readFileSync(new URL('../src/assets/styles/mios.css', import.meta.url), 'utf8');
const hook = readFileSync(
  new URL('../src/pages/desktop/mios/use-mios-theme.ts', import.meta.url),
  'utf8'
);
const URL_OK = 'https://portal.example.ts.net/portal/glass.css';

test('only an https glass.css URL is taken', () => {
  assert.equal(portalGlassUrl(URL_OK), URL_OK);
  for (const bad of [
    'http://100.64.0.3:8700/portal/glass.css',
    'https://portal.example.ts.net/portal/home.js',
    'https://portal.example.ts.net/x");}body{display:none}/glass.css',
    'javascript:alert(1)//glass.css',
    42,
    undefined
  ]) {
    assert.equal(portalGlassUrl(bad), '', String(bad));
  }
});

test('the render carries it into the theme; no key = no Portal glass', () => {
  assert.equal(MIOS_SSOT_DEFAULTS.portalGlassCss, '');
  const on = resolveMiosTheme({ ui: { portal_glass_css: URL_OK }, theme: {} });
  assert.equal(on.portalGlassCss, URL_OK);
  assert.ok(!on.missing.includes('ui.portal_glass_css'));
  assert.equal(resolveMiosTheme({ ui: {}, theme: {} }).portalGlassCss, '');
});

test('the stylesheet is layered, so its own rules never beat the viewer', () => {
  assert.match(hook, /@import url\("\$\{href\}"\) layer\(mios-portal\);/);
  assert.match(hook, /getPropertyValue\('--mh-g-filter'\)/);
  assert.match(hook, /dataset\.portalGlass = 'on'/);
});

test('under data-portal-glass every overlay draws the Portal glass', () => {
  const at = css.indexOf('box-shadow: var(--mh-g-edge), var(--mios-panel-shadow);');
  assert.ok(at > 0, 'no Portal glass rule');
  const head = css.slice(css.lastIndexOf('}', css.lastIndexOf('{', at)) + 1, at);
  assert.match(head, /:root\[data-portal-glass='on'\]/);
  for (const sel of [
    '.mios-glass',
    '.ant-modal .ant-modal-content',
    '.ant-popover .ant-popover-inner',
    '.ant-message .ant-message-notice-content',
    '.ant-notification .ant-notification-notice'
  ]) {
    assert.ok(head.includes(sel), sel);
  }
  const body = css.slice(at - 300, at);
  assert.match(body, /background: var\(--mh-glass\);/);
  assert.match(body, /backdrop-filter: var\(--mh-g-filter\);/);
  assert.match(
    css,
    /\)::before,\s*:root\[data-portal-glass='on'\][\s\S]*?\)::after \{\s*content: none;/
  );
  assert.match(css, /--mh-device-px: var\(--mios-device-px, 1px\);/);
  const reduced = css.indexOf(
    "@media (prefers-reduced-transparency: reduce) {\n  :root[data-portal-glass='on']"
  );
  assert.ok(reduced > 0, 'reduced transparency must also beat the Portal glass');
  assert.ok(!css.includes(':is(::before, ::after)'), 'pseudo-elements are invalid inside :is()');
});
