import { atom } from 'jotai';

import * as storage from '@/lib/localstorage.ts';

// PINNED: the MiOS Portal browser layout (tool panel left, the AI panel right, KVM video in the centre).
// UNPINNED: the KVM video fills the window and the panels float over it.
export type MiosLayoutMode = 'pinned' | 'unpinned';

export type MiosPanelState = {
  open: boolean;
  // width in px; null = the golden split of the window
  width: number | null;
  // floating only: where the panel was dragged to, from its docked corner; null = docked
  offset: { x: number; y: number } | null;
};

// The right panel's tabs: MiOS AI chat (the Portal's chat panel), the signal tools, the KVM terminal.
export type MiosRightTab = 'ai' | 'signal' | 'term';
export const MIOS_RIGHT_TABS: MiosRightTab[] = ['ai', 'signal', 'term'];

export type MiosLayout = {
  mode: MiosLayoutMode;
  left: MiosPanelState;
  right: MiosPanelState;
  rightTab: MiosRightTab;
};

export const defaultMiosLayout: MiosLayout = {
  mode: 'pinned',
  left: { open: true, width: null, offset: null },
  right: { open: true, width: null, offset: null },
  rightTab: 'ai'
};

function parseOffset(value: unknown): { x: number; y: number } | null {
  if (!value || typeof value !== 'object') return null;
  const { x, y } = value as Record<string, unknown>;
  return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

function parsePanel(value: unknown, fallback: MiosPanelState): MiosPanelState {
  if (!value || typeof value !== 'object') return fallback;

  const panel = value as Record<string, unknown>;
  const width = panel.width;

  return {
    open: typeof panel.open === 'boolean' ? panel.open : fallback.open,
    width: typeof width === 'number' && Number.isFinite(width) && width > 0 ? width : null,
    offset: parseOffset(panel.offset)
  };
}

export function parseMiosLayout(value: unknown): MiosLayout {
  if (!value || typeof value !== 'object') return defaultMiosLayout;

  const layout = value as Record<string, unknown>;

  return {
    mode: layout.mode === 'unpinned' ? 'unpinned' : 'pinned',
    left: parsePanel(layout.left, defaultMiosLayout.left),
    right: parsePanel(layout.right, defaultMiosLayout.right),
    rightTab: MIOS_RIGHT_TABS.includes(layout.rightTab as MiosRightTab)
      ? (layout.rightTab as MiosRightTab)
      : defaultMiosLayout.rightTab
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

// The AI composer's mode, kept across pin/unpin and reloads. Ask (a question, nothing touches the host) is the
// default: Operate drives the host's keyboard and mouse, so it is only ever chosen on purpose.
export type MiosAiMode = 'operate' | 'ask';
const AI_MODE_KEY = 'nano-kvm-mios-ai-mode';

export function parseMiosAiMode(value: unknown): MiosAiMode {
  return value === 'operate' ? 'operate' : 'ask';
}

function readAiMode(): MiosAiMode {
  try {
    return parseMiosAiMode(localStorage.getItem(AI_MODE_KEY));
  } catch {
    return 'ask';
  }
}

const baseAiModeAtom = atom<MiosAiMode>(readAiMode());
export const miosAiModeAtom = atom(
  (get) => get(baseAiModeAtom),
  (_get, set, mode: MiosAiMode) => {
    set(baseAiModeAtom, mode);
    try {
      localStorage.setItem(AI_MODE_KEY, mode);
    } catch {
      /* private mode: the choice lasts this page */
    }
  }
);

// "include screen" for Ask turns, kept across pin/unpin and reloads (off by default: a frame leaves the KVM only
// when the operator ticks it).
const AI_SCREEN_KEY = 'nano-kvm-mios-ai-screen';
function readAiScreen(): boolean {
  try {
    return localStorage.getItem(AI_SCREEN_KEY) === '1';
  } catch {
    return false;
  }
}
const baseAiScreenAtom = atom<boolean>(readAiScreen());
export const miosAiScreenAtom = atom(
  (get) => get(baseAiScreenAtom),
  (_get, set, on: boolean) => {
    set(baseAiScreenAtom, on);
    try {
      localStorage.setItem(AI_SCREEN_KEY, on ? '1' : '0');
    } catch {
      /* private mode: the choice lasts this page */
    }
  }
);
