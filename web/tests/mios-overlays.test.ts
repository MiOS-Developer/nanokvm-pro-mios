// Every overlay drawn over the KVM stream takes the MiOS glass: dialogs, toasts, menus, select lists,
// the toolbar popovers, and the on-screen keyboard on both big screens (docked) and small ones
// (the drawer). A rule that drops one of them, or a keyboard drawer that goes back to a white
// slab, fails here.
// Run: node --test tests/mios-overlays.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync(new URL('../src/assets/styles/mios.css', import.meta.url), 'utf8');
const kbd = readFileSync(
  new URL('../src/pages/desktop/virtual-keyboard/index.tsx', import.meta.url),
  'utf8'
);

// the selector list of the first rule whose body contains `needle`
function selectorsOf(needle: string): string {
  const at = css.indexOf(needle);
  assert.ok(at > 0, `no rule contains ${needle}`);
  const open = css.lastIndexOf('{', at);
  const prev = css.lastIndexOf('}', open);
  return css.slice(prev + 1, open);
}

test('the glass body (tint, backdrop, bevel shadow) covers every stream overlay', () => {
  const glass = selectorsOf('box-shadow: var(--mios-panel-shadow), var(--mios-inner-shadow);');
  for (const sel of [
    '.mios-glass',
    '.ant-popover .ant-popover-inner',
    '.ant-modal .ant-modal-content',
    '.ant-message .ant-message-notice-content',
    '.ant-notification .ant-notification-notice'
  ]) {
    assert.ok(glass.includes(sel), `glass misses ${sel}`);
  }
});

test('the specular streak and the bevel ring follow the same overlays', () => {
  for (const pseudo of ['::before', '::after']) {
    const at = css.indexOf(`.mios-glass${pseudo}`);
    const rule = css.slice(at, css.indexOf('{', at));
    for (const sel of [
      '.ant-modal .ant-modal-content',
      '.ant-message .ant-message-notice-content'
    ]) {
      assert.ok(rule.includes(sel + pseudo), `${pseudo} misses ${sel}`);
    }
  }
});

test('menus and select lists float on the raised glass', () => {
  // the rule at top level (the reduced-transparency one inside @media is indented)
  const at = css.indexOf(
    '\n.mios-desktop :is(.ant-select-dropdown, .ant-dropdown .ant-dropdown-menu) {'
  );
  assert.ok(at > 0);
  const body = css.slice(at, css.indexOf('}', at));
  assert.match(body, /backdrop-filter: var\(--mios-panel-backdrop\)/);
  assert.match(body, /var\(--mios-raised\)/);
});

test('the small-screen keyboard drawer is the glass keyboard, not a white slab', () => {
  const drawer = kbd.slice(kbd.indexOf('<Drawer.Root'));
  assert.match(drawer, /className="mios-keyboard-dock mios-glass"/);
  assert.doesNotMatch(drawer, /bg-white/);
  assert.match(css, /\.mios-kbd-drawer \.mios-keyboard-dock \{/);
});

test('the stream spinner and dialog buttons use the theme accent', () => {
  assert.match(css, /\.ant-spin \.ant-spin-dot-item \{\s*background: var\(--mios-accent-bright\)/);
  assert.match(css, /\.ant-modal \.ant-btn-primary \{\s*background: var\(--mios-accent-bright\)/);
});
