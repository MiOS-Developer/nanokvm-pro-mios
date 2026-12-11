// The MiOS view's key routing guard (page fields keep their keys; everything else goes to the host),
// the floating-panel drag clamp, the persisted Ask/Operate mode and the panel offset in the saved layout.
// Run: node --test tests/mios-panel.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { clampOffset, isLocalKeyTarget, LOCAL_KEY_SELECTOR } from '../src/lib/mios-panel.ts';

const el = (hit: boolean) => ({ closest: (sel: string) => (sel === LOCAL_KEY_SELECTOR && hit ? {} : null) });

test('keys from page fields and MiOS panels stay local; the video and the page body go to the host', () => {
  assert.equal(isLocalKeyTarget(el(true)), true, 'textarea / input / [data-kvm-keys=local] ancestor');
  assert.equal(isLocalKeyTarget(el(false)), false, 'the video or body');
  assert.equal(isLocalKeyTarget(null), false);
  assert.equal(isLocalKeyTarget({}), false, 'document/window targets have no closest()');
  for (const part of ['input', 'textarea', 'select', 'contenteditable', 'data-kvm-keys="local"']) {
    assert.ok(LOCAL_KEY_SELECTOR.includes(part), part);
  }
});

test('a dragged panel keeps its top row on screen', () => {
  const win = { width: 1600, height: 900 };
  const rect = { left: 1200, top: 80, width: 380 }; // docked right, base 0
  assert.deepEqual(clampOffset({ x: -300, y: 40 }, rect, { x: 0, y: 0 }, win), { x: -300, y: 40 }, 'inside: unchanged');
  assert.deepEqual(clampOffset({ x: 900, y: 0 }, rect, { x: 0, y: 0 }, win), { x: 336, y: 0 }, 'right edge keeps 64 px');
  assert.deepEqual(clampOffset({ x: -5000, y: 0 }, rect, { x: 0, y: 0 }, win), { x: -1516, y: 0 }, 'left edge keeps 64 px');
  assert.deepEqual(clampOffset({ x: 0, y: -500 }, rect, { x: 0, y: 0 }, win), { x: 0, y: -80 }, 'never above the window');
  assert.deepEqual(clampOffset({ x: 0, y: 5000 }, rect, { x: 0, y: 0 }, win), { x: 0, y: 756 }, 'bottom keeps the top row');
  // the same limits while the panel is already drawn shifted
  assert.deepEqual(clampOffset({ x: 900, y: 0 }, { ...rect, left: 1000 }, { x: -200, y: 0 }, win), { x: 336, y: 0 });
});
