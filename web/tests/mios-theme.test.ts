// The MiOS glass from the SSOT render: the rendered /etc/mios/nanokvm-ai.json (its theme and ui, as
// mios-nanokvm-render wrote it on 2026-12-11) resolves to the compiled-in defaults, a broken or
// hostile value never reaches CSS, the light angles drive the specular and the bevel, and the
// :root block of mios.css is exactly the generated defaults.
// Run: node --test tests/mios-theme.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  edgeLightSvg,
  hyprglassFrostPx,
  MIOS_SSOT_DEFAULTS,
  miosCssVars,
  resolveMiosTheme
} from '../src/lib/mios-theme.ts';

const render = JSON.parse(readFileSync(new URL('../src/mocks/nanokvm-ai.theme.json', import.meta.url), 'utf8'));
const css = readFileSync(new URL('../src/assets/styles/mios.css', import.meta.url), 'utf8');

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

test('frost is hyprglass 4 x blur_strength x sqrt(blur_iterations), equal to the rendered blur_px', () => {
  assert.equal(hyprglassFrostPx(0.25, 2), 1.414214);
  assert.equal(hyprglassFrostPx(0.25, 2), render.ui.panel_glass.blur_px);
  assert.equal(hyprglassFrostPx(0.5, 4), 4);
  assert.equal(MIOS_SSOT_DEFAULTS.panelGlass.frostPx, render.ui.panel_glass.blur_px);
});

test('the real render resolves completely, and to the compiled-in defaults', () => {
  const t = resolveMiosTheme(render);
  assert.equal(t.source, 'ssot');
  assert.deepEqual(t.missing, []);
  const strip = (x: typeof t) => ({ ...x, source: null, missing: null });
  assert.deepEqual(strip(t), strip(MIOS_SSOT_DEFAULTS));
});

test('the NanoKVM envelope {code, data} is read too; no render gives the defaults', () => {
  assert.equal(resolveMiosTheme({ code: 0, msg: 'ok', data: render }).source, 'ssot');
  for (const body of [null, undefined, 'x', 42, {}, { code: 0, data: null }, { code: -1, msg: 'nope' }]) {
    const t = resolveMiosTheme(body);
    assert.equal(t.source, 'defaults');
    assert.deepEqual(miosCssVars(t), miosCssVars(MIOS_SSOT_DEFAULTS));
  }
});

test('a value that is missing or would break CSS falls back and is reported', () => {
  const bad = clone(render);
  bad.theme.bg = 'red; background: url(x)';
  bad.ui.panel_glass.tint_color = '#282262} body{display:none';
  bad.ui.font.family = "Evil'; } * { color: red";
  bad.ui.glass.fill_opacity_pct = -5;
  delete bad.ui.panel_glass.bevel_angle;
  bad.ui.motion.open.bezier = [0, 1];
  const t = resolveMiosTheme(bad);
  assert.equal(t.colors.bg, MIOS_SSOT_DEFAULTS.colors.bg);
  assert.equal(t.panelGlass.tintColor, MIOS_SSOT_DEFAULTS.panelGlass.tintColor);
  assert.equal(t.font.family, MIOS_SSOT_DEFAULTS.font.family);
  assert.equal(t.glass.fillPct, MIOS_SSOT_DEFAULTS.glass.fillPct);
  assert.deepEqual(t.motion.open.bezier, MIOS_SSOT_DEFAULTS.motion.open.bezier);
  for (const key of [
    'theme.bg',
    'ui.panel_glass.tint_color',
    'ui.font.family',
    'ui.glass.fill_opacity_pct',
    'ui.panel_glass.bevel_angle',
    'ui.motion.open'
  ]) {
    assert.ok(t.missing.includes(key), `${key} reported missing`);
  }
  const vars = Object.values(miosCssVars(t)).join('\n');
  assert.ok(!vars.includes('display:none') && !vars.includes('Evil') && !vars.includes('url(x)'));
});

test('rendered values reach the CSS (not just the defaults)', () => {
  const r = clone(render);
  r.theme.accent = '#123456';
  r.ui.glass.states.tiled_pct = 40;
  r.ui.panel_glass.blur_px = 3;
  r.ui.design.radius_px = 12;
  r.ui.motion.open = { ms: 300, bezier: [0.1, 0.2, 0.3, 0.4], style: 'popin', scale_from: 0.8 };
  const v = miosCssVars(resolveMiosTheme(r));
  assert.equal(v['--mios-accent'], '#123456');
  assert.equal(v['--mios-tiled-pct'], '40%');
  assert.equal(v['--mios-frost'], '3');
  assert.equal(v['--mios-radius'], '12px');
  assert.equal(v['--mios-open-ms'], '300ms');
  assert.equal(v['--mios-open-scale'], '0.8');
  assert.equal(v['--mios-ease'], 'cubic-bezier(0.1, 0.2, 0.3, 0.4)');
});

test('a render without blur_px gets the frost from its preset; RENDER-GAP keys are read when present', () => {
  const r = clone(render);
  delete r.ui.panel_glass.blur_px;
  r.ui.panel_glass.blur_strength = 0.5;
  r.ui.panel_glass.blur_iterations = 4;
  r.ui.panel_glass.specular_strength = 0.1;
  r.ui.panel_glass.edge_pass_width_px = 12;
  r.ui.web = { raised_tint_pct: 20 };
  const t = resolveMiosTheme(r);
  assert.equal(t.panelGlass.frostPx, 4);
  assert.equal(t.panelGlass.specularStrength, 0.1);
  assert.equal(t.panelGlass.edgePassWidthPx, 12);
  assert.equal(t.web.raisedTintPct, 20);
  assert.ok(!t.missing.includes('ui.panel_glass.blur_px'));
});

test('one light: specular_angle turns the streak, bevel_angle turns the ring and the inner shadow', () => {
  const top = miosCssVars(MIOS_SSOT_DEFAULTS);
  assert.equal(top['--mios-specular-angle'], '0deg');
  assert.equal(top['--mios-light-x'], '0');
  assert.equal(top['--mios-light-y'], '-1');
  assert.ok(!decodeURIComponent(top['--mios-edge-light']).includes('rotate('));
  // specular x (1 + edge_pass): 0.25 x 2
  assert.equal(top['--mios-specular-alpha'], '50%');

  const r = clone(render);
  r.ui.panel_glass.specular_angle = 90;
  r.ui.panel_glass.bevel_angle = 90;
  const right = miosCssVars(resolveMiosTheme(r));
  assert.equal(right['--mios-specular-angle'], '90deg');
  assert.equal(right['--mios-light-x'], '1');
  assert.equal(right['--mios-light-y'], '0');
  assert.ok(decodeURIComponent(right['--mios-edge-light']).includes('rotate(90 0.5 0.5)'));
});

test('the bevel ring: lit in the bevel colour at strength x passes, shaded at bevel_shadow x passes', () => {
  const svg = decodeURIComponent(edgeLightSvg(MIOS_SSOT_DEFAULTS.panelGlass).replace('data:image/svg+xml,', ''));
  assert.match(svg, /width="57" height="57"/); // 2 x rounding + 1
  assert.match(svg, /<linearGradient id="light"[^>]*><stop offset="0" stop-color="#E7DFD3" stop-opacity="0.24"\/>/);
  assert.match(svg, /<linearGradient id="shade"[^>]*><stop offset="0" {2}stop-opacity="0"\/><stop offset="1" {2}stop-opacity="0.24"\/>/);
  // no ring without a rounding or a bevel
  assert.equal(edgeLightSvg({ ...MIOS_SSOT_DEFAULTS.panelGlass, bevelSizePx: 0 }), '');
});

test('the :root block of mios.css is exactly the generated SSOT defaults', () => {
  const block = css.match(/@mios-ssot-defaults begin[^\n]*\n:root \{\n([\s\S]*?)\n\}\n\/\* @mios-ssot-defaults end/);
  assert.ok(block, 'generated block present');
  const inCss = Object.fromEntries(
    block[1].split('\n').map((line) => {
      const m = line.match(/^\s*(--[\w-]+):\s*(.*);$/);
      assert.ok(m, `parsable line: ${line.slice(0, 60)}`);
      return [m[1], m[2]];
    })
  );
  assert.deepEqual(inCss, miosCssVars(MIOS_SSOT_DEFAULTS));
});

test('every --mios-* property mios.css reads is defined somewhere', () => {
  const read = new Set([...css.matchAll(/var\((--mios-[\w-]+)/g)].map((m) => m[1]));
  const declared = new Set([...css.matchAll(/(--mios-[\w-]+)\s*:/g)].map((m) => m[1]));
  const missing = [...read].filter((name) => !declared.has(name));
  assert.deepEqual(missing, []);
});

test('the glass recipe is complete: fill per state, frost, specular, bevel ring, inner shadow, shadow', () => {
  const glass = css.match(/\.mios-glass,\n[^{]*\{([\s\S]*?)\n\}/)?.[1] ?? '';
  assert.match(glass, /--mios-glass-pct/);
  assert.match(glass, /backdrop-filter: var\(--mios-panel-backdrop\)/);
  assert.match(glass, /box-shadow: var\(--mios-panel-shadow\), var\(--mios-inner-shadow\)/);
  assert.match(css, /\.mios-glass::before[\s\S]*?--mios-specular-angle/);
  assert.match(css, /\.mios-glass::after[\s\S]*?border-image: var\(--mios-edge-light\)/);
  assert.match(css, /--mios-frost-px: calc\(var\(--mios-frost\) \* var\(--mios-device-px\)\)/);
  // pinned panels take the tiled level, the popovers the maximized one, the HUD over the video the fullscreen one
  assert.match(css, /data-mode='pinned'\] > \.mios-panel \{\n\s*--mios-glass-pct: var\(--mios-tiled-pct\)/);
  assert.match(css, /\.ant-popover-inner \{\n\s*--mios-glass-pct: var\(--mios-maximized-pct\)/);
  assert.match(css, /data-mode='unpinned'\] \.mios-toolbar \{\n\s*--mios-glass-pct: var\(--mios-fullscreen-pct\)/);
});

test('each glass input of the render drives its own CSS property (none is silently ignored)', () => {
  const base = miosCssVars(resolveMiosTheme(render));
  const cases: [string, (r: typeof render) => void, string, RegExp][] = [
    ['focused_pct', (r) => (r.ui.glass.states.focused_pct = 47), '--mios-focused-pct', /^47%$/],
    ['tiled_pct', (r) => (r.ui.glass.states.tiled_pct = 61), '--mios-tiled-pct', /^61%$/],
    ['maximized_pct', (r) => (r.ui.glass.states.maximized_pct = 70), '--mios-maximized-pct', /^70%$/],
    ['fullscreen_pct', (r) => (r.ui.glass.states.fullscreen_pct = 15), '--mios-fullscreen-pct', /^15%$/],
    ['tint_pct', (r) => (r.ui.panel_glass.tint_pct = 33), '--mios-tint', / 33%,/],
    ['tint_color', (r) => (r.ui.panel_glass.tint_color = '#102030'), '--mios-tint', /#102030/],
    ['specular_angle', (r) => (r.ui.panel_glass.specular_angle = 45), '--mios-specular-angle', /^45deg$/],
    ['bevel_color', (r) => (r.ui.panel_glass.bevel_color = '#AABBCC'), '--mios-specular-color', /^#AABBCC$/],
    ['bevel_angle', (r) => (r.ui.panel_glass.bevel_angle = 90), '--mios-light-x', /^1$/],
    ['bevel_size_px', (r) => (r.ui.panel_glass.bevel_size_px = 4), '--mios-bevel-size', /^4px$/],
    ['bevel_shadow', (r) => (r.ui.panel_glass.bevel_shadow = 0.3), '--mios-bevel-shade', /0\.6\)$/],
    ['blur_px', (r) => (r.ui.panel_glass.blur_px = 5), '--mios-frost', /^5$/],
    ['rounding_px', (r) => (r.ui.panel_glass.rounding_px = 16), '--mios-edge-slice', /^16$/],
    ['radius_px', (r) => (r.ui.design.radius_px = 16), '--mios-radius', /^16px$/],
    ['gap_px', (r) => (r.ui.design.gap_px = 12), '--mios-gap', /^12px$/],
    ['shadow_color', (r) => (r.ui.panel_glass.shadow_color = '#FF000080'), '--mios-shadow-color', /^rgba\(255, 0, 0, 0\.50\d*\)$/],
    ['theme.bg', (r) => (r.theme.bg = '#010203'), '--mios-bg', /^#010203$/]
  ];
  for (const [name, mutate, prop, want] of cases) {
    const r = clone(render);
    mutate(r);
    const t = resolveMiosTheme(r);
    assert.deepEqual(t.missing, [], `${name}: a valid value is not reported missing`);
    const v = miosCssVars(t);
    assert.notEqual(v[prop], base[prop], `${name} changes ${prop}`);
    assert.match(v[prop], want, `${name} -> ${prop} = ${v[prop]}`);
  }
});

test('a failed theme fetch (HTML error page, 5xx text, gateway JSON) gives exactly the SSOT defaults', () => {
  const defaults = miosCssVars(MIOS_SSOT_DEFAULTS);
  for (const body of ['<html><body>502 Bad Gateway</body></html>', 'upstream down', { status: 'error', message: 'down' }, []]) {
    const t = resolveMiosTheme(body);
    assert.equal(t.source, 'defaults');
    assert.deepEqual(t.missing, []);
    assert.deepEqual(miosCssVars(t), defaults);
  }
  // the defaults are the SSOT values themselves, not placeholders: the real render resolves to them
  assert.deepEqual(miosCssVars(resolveMiosTheme(render)), defaults);
});

test('the agent glow: rendered palette and timing, else the theme palette and the dock-glow defaults', () => {
  const site = clone(render);
  site.ui.agent_glow = { enabled: true, colors: ['#00FF00', '#0000FF'], width_px: 6, period_ms: 900, bloom_px: 0, paused_alpha_pct: 30 };
  const t = resolveMiosTheme(site);
  assert.deepEqual(t.glow.colors, ['#00FF00', '#0000FF']);
  const v = miosCssVars(t);
  assert.equal(v['--mios-glow-stops'], '#00FF00, #0000FF, #00FF00'); // the ring closes on its first stop
  assert.equal(v['--mios-glow-width'], '6px');
  assert.equal(v['--mios-glow-ms'], '900ms');
  assert.equal(v['--mios-glow-bloom'], '0px');
  assert.equal(v['--mios-glow-paused'], '0.3');
  // a render from before agent_glow: the ring is this theme's own palette, recoloured with it
  const old = clone(render);
  delete old.ui.agent_glow;
  old.theme.cursor = '#123456';
  const o = resolveMiosTheme(old);
  assert.equal(o.glow.colors[0], '#123456');
  assert.equal(o.glow.periodMs, MIOS_SSOT_DEFAULTS.glow.periodMs);
  assert.ok(!o.missing.some((k) => k.includes('glow')), 'an older render is not reported missing');
  // off, and a bad palette falls back rather than drawing nothing
  site.ui.agent_glow = { enabled: false, colors: ['red', 'url(x)'] };
  const off = resolveMiosTheme(site);
  assert.equal(miosCssVars(off)['--mios-glow-on'], '0');
  assert.equal(off.glow.colors.length, 3);
});
