// Pure helpers of the MiOS view's input and panels (tested in tests/mios-panel.test.ts).

// Keys typed into the page's own fields (the AI composer, settings inputs, the MiOS panels) stay in the page:
// they are never sent to the host. A panel root marks itself data-kvm-keys="local".
export const LOCAL_KEY_SELECTOR =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [data-kvm-keys="local"]';

export function isLocalKeyTarget(target: unknown): boolean {
  const el = target as { closest?: (sel: string) => unknown } | null;
  if (!el || typeof el.closest !== 'function') return false;
  return el.closest(LOCAL_KEY_SELECTOR) !== null;
}

// Keep a dragged panel's top row reachable: at least `keep` px of it stays inside the window.
// rect is the panel's box as drawn now (with `base` already applied), offset the wanted shift from its dock.
export function clampOffset(
  offset: { x: number; y: number },
  rect: { left: number; top: number; width: number },
  base: { x: number; y: number },
  win: { width: number; height: number },
  keep = 64
): { x: number; y: number } {
  const left0 = rect.left - base.x;
  const top0 = rect.top - base.y;
  const x = Math.min(Math.max(offset.x, keep - rect.width - left0), win.width - keep - left0);
  const y = Math.min(Math.max(offset.y, -top0), win.height - keep - top0);
  return { x: Math.round(x), y: Math.round(y) };
}
