import { atom } from 'jotai';

import * as storage from '@/lib/localstorage.ts';

// PINNED: the MiOS Portal browser layout (tool panel left, signal panel right, KVM video in the centre).
// UNPINNED: the KVM video fills the window and the panels float over it.
export type MiosLayoutMode = 'pinned' | 'unpinned';

export type MiosPanelState = {
  open: boolean;
  // width in px; null = the golden split of the window
  width: number | null;
};

export type MiosLayout = {
  mode: MiosLayoutMode;
  left: MiosPanelState;
  right: MiosPanelState;
};

export const defaultMiosLayout: MiosLayout = {
  mode: 'pinned',
  left: { open: true, width: null },
  right: { open: true, width: null }
};

function parsePanel(value: unknown, fallback: MiosPanelState): MiosPanelState {
  if (!value || typeof value !== 'object') return fallback;

  const panel = value as Record<string, unknown>;
  const width = panel.width;

  return {
    open: typeof panel.open === 'boolean' ? panel.open : fallback.open,
    width: typeof width === 'number' && Number.isFinite(width) && width > 0 ? width : null
  };
}

export function parseMiosLayout(value: unknown): MiosLayout {
  if (!value || typeof value !== 'object') return defaultMiosLayout;

  const layout = value as Record<string, unknown>;

  return {
    mode: layout.mode === 'unpinned' ? 'unpinned' : 'pinned',
    left: parsePanel(layout.left, defaultMiosLayout.left),
    right: parsePanel(layout.right, defaultMiosLayout.right)
  };
}

const baseLayoutAtom = atom<MiosLayout>(parseMiosLayout(storage.getMiosLayout()));

// The layout, persisted in localStorage on every change.
export const miosLayoutAtom = atom(
  (get) => get(baseLayoutAtom),
  (get, set, update: MiosLayout | ((prev: MiosLayout) => MiosLayout)) => {
    const next = typeof update === 'function' ? update(get(baseLayoutAtom)) : update;
    set(baseLayoutAtom, next);
    storage.setMiosLayout(next);
  }
);
