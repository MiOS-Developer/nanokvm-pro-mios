// Pure logic behind the MiOS firmware / BIOS tools: the firmware key macro, the capture-assist
// state, the HDMI recovery status and the keyboard combos. No React, no network, no '@/' imports,
// so `node --test tests/*.test.ts` (from web/) can run it directly.
import { getKeycode, getModifierBit } from './keymap.ts';

// ---------- firmware key macro (POST/GET/DELETE /api/hid/macro/firmware) ----------

// The key names sent to the server are KeyboardEvent.code names (the same as lib/keymap.ts).
export type FirmwareKey = 'Delete' | 'F11' | 'F2' | 'Escape';

export type FirmwareAction = {
  id: string;
  key: FirmwareKey;
  // reset the host first (needs confirmation)
  reset: boolean;
  // i18n key of the button label
  label: string;
};

export const FIRMWARE_ACTIONS: FirmwareAction[] = [
  { id: 'reset-del', key: 'Delete', reset: true, label: 'mios.firmware.resetDel' },
  { id: 'reset-f11', key: 'F11', reset: true, label: 'mios.firmware.resetF11' },
  { id: 'hold-f2', key: 'F2', reset: false, label: 'mios.firmware.holdF2' },
  { id: 'hold-esc', key: 'Escape', reset: false, label: 'mios.firmware.holdEsc' }
];

// What a click on a firmware action does: a reset action never starts without a confirmation,
// and nothing starts while a request is in flight or a macro already runs.
export type FirmwareRunPlan = 'ignore' | 'confirm' | 'start';

export function planFirmwareRun(
  action: FirmwareAction,
  state: { busy: boolean; running: boolean }
): FirmwareRunPlan {
  if (state.busy || state.running) return 'ignore';
  return action.reset ? 'confirm' : 'start';
}

export const HOLD_S = { min: 1, max: 120, default: 15 };
export const INTERVAL_MS = { min: 20, max: 1000, default: 100 };

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (value === null || value === undefined || value === '') return fallback;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function clampHoldSeconds(value: unknown): number {
  return clampInt(value, HOLD_S.min, HOLD_S.max, HOLD_S.default);
}

export function clampIntervalMs(value: unknown): number {
  return clampInt(value, INTERVAL_MS.min, INTERVAL_MS.max, INTERVAL_MS.default);
}

export type FirmwareRequest = {
  key: FirmwareKey;
  hold_s: number;
  interval_ms: number;
  reset: boolean;
};

export function firmwareRequest(
  action: FirmwareAction,
  holdSeconds: unknown,
  intervalMs: unknown
): FirmwareRequest {
  return {
    key: action.key,
    hold_s: clampHoldSeconds(holdSeconds),
    interval_ms: clampIntervalMs(intervalMs),
    reset: action.reset
  };
}

export type FirmwareStatus = {
  running: boolean;
  key: string;
  holdS: number;
  intervalMs: number;
  reset: boolean;
  // unix ms, 0 = unknown
  startedAt: number;
  endsAt: number;
};

export const idleFirmwareStatus: FirmwareStatus = {
  running: false,
  key: '',
  holdS: 0,
  intervalMs: 0,
  reset: false,
  startedAt: 0,
  endsAt: 0
};

// A timestamp from the server: unix ms, unix seconds, or an ISO string. 0 when absent or unreadable.
export function toMillis(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value !== '') {
    const asNumber = Number(value);
    if (Number.isFinite(asNumber)) return toMillis(asNumber);
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

// Reads GET /api/hid/macro/firmware data. Accepts snake_case or camelCase field names.
export function parseFirmwareStatus(data: unknown): FirmwareStatus {
  if (!data || typeof data !== 'object') return idleFirmwareStatus;
  const d = data as Record<string, unknown>;

  const holdS = num(d.hold_s ?? d.holdS);
  const startedAt = toMillis(d.startedAt ?? d.started_at);
  let endsAt = toMillis(d.endsAt ?? d.ends_at);
  if (!endsAt && startedAt && holdS) endsAt = startedAt + holdS * 1000;

  return {
    running: d.running === true,
    key: typeof d.key === 'string' ? d.key : '',
    holdS,
    intervalMs: num(d.interval_ms ?? d.intervalMs),
    reset: d.reset === true,
    startedAt,
    endsAt
  };
}

// Whole seconds left in a running macro (null when the server gave no end time).
export function remainingSeconds(status: FirmwareStatus, now: number): number | null {
  if (!status.running || !status.endsAt) return null;
  return Math.max(0, Math.ceil((status.endsAt - now) / 1000));
}

const KEY_LABELS: Record<string, string> = {
  Delete: 'Del',
  Escape: 'Esc',
  F2: 'F2',
  F11: 'F11'
};

export function keyLabel(key: string): string {
  return KEY_LABELS[key] ?? key;
}

// ---------- capture assist (GET/POST /api/vm/hdmi/assist) ----------

export type AssistLogEntry = {
  at: number; // unix ms, 0 = unknown
  reason: string;
  detail: string;
};

export type AssistState = {
  enabled: boolean;
  active: boolean;
  // the assist holds a saved EDID / loop-out to restore (it engaged and has not restored yet)
  saved: boolean;
  savedEdid: string;
  // null unless `saved`: the server sends savedLoopout false whenever nothing is saved
  savedLoopout: boolean | null;
  log: AssistLogEntry[];
};

export const ASSIST_LOG_MAX = 50;

function str(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

// Reads GET /api/vm/hdmi/assist data. The log comes back newest first, at most ASSIST_LOG_MAX.
export function parseAssistState(data: unknown): AssistState {
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const rawLog = Array.isArray(d.log) ? d.log : [];

  const log = rawLog
    .filter((e): e is Record<string, unknown> => !!e && typeof e === 'object')
    .map((e) => ({ at: toMillis(e.at), reason: str(e.reason), detail: str(e.detail) }))
    .sort((a, b) => b.at - a.at)
    .slice(0, ASSIST_LOG_MAX);

  // The server zeroes the saved fields while nothing is saved (savedEdid "", savedLoopout false,
  // engagedAt 0), so a saved state exists only while the assist is engaged, a restore is pending,
  // or it reports when it engaged or which EDID it saved.
  const active = d.active === true;
  const savedEdid = typeof d.savedEdid === 'string' ? d.savedEdid : '';
  const saved = active || d.restorePending === true || toMillis(d.engagedAt) > 0 || savedEdid !== '';

  return {
    enabled: d.enabled === true,
    active,
    saved,
    savedEdid: saved ? savedEdid : '',
    savedLoopout: saved ? parseOnOff(d.savedLoopout) : null,
    log
  };
}

// The text of a saved state: "<edid> · loop-out on|off" ('-' for an unknown part), or null when
// nothing is saved (the row is hidden).
export function assistSavedText(
  state: Pick<AssistState, 'saved' | 'savedEdid' | 'savedLoopout'>,
  words: { loopout: string; on: string; off: string }
): string | null {
  if (!state.saved) return null;
  const loopout = state.savedLoopout === null ? '-' : state.savedLoopout ? words.on : words.off;
  return `${state.savedEdid || '-'} · ${words.loopout} ${loopout}`;
}

// ---------- on/off values of the HDMI switches ----------

// One on/off value as the server or the LT6911 driver may spell it: a boolean, 1/0, or the strings
// "1"/"0", "on"/"off", "true"/"false", "enabled"/"disabled" (any case, surrounding whitespace).
// /proc/lt6911_info/power reads "on"/"off", while loopout_power is written "1"/"0". null when the
// value is none of these.
export function parseOnOff(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : null;
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  if (v === '1' || v === 'on' || v === 'true' || v === 'enabled' || v === 'yes') return true;
  if (v === '0' || v === 'off' || v === 'false' || v === 'disabled' || v === 'no') return false;
  return null;
}

// The data of GET /api/vm/hdmi/passthrough (or /recovery): {enabled}. A raw driver value under
// `enabled`, `status` or `loopout` is read too, so the switch shows what the receiver reports.
export function parseHdmiToggle(data: unknown): boolean {
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  for (const key of ['enabled', 'status', 'loopout', 'loopoutOn']) {
    const v = parseOnOff(d[key]);
    if (v !== null) return v;
  }
  return false;
}

// HH:MM:SS of a log entry, local time ("--:--:--" when unknown).
export function formatClock(ms: number): string {
  if (!ms) return '--:--:--';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// ---------- HDMI recovery status (GET /api/vm/hdmi/recovery) ----------

export type RecoveryClassification = 'unknown' | 'stable' | 'settling' | 'unstable' | 'absent';
export type Tone = 'ok' | 'warn' | 'error';

export type RecoveryStatus = {
  enabled: boolean;
  running: boolean;
  classification: RecoveryClassification;
  width: number;
  height: number;
  episodePulses: number;
  maxPulsesPerEpisode: number;
  totalPulses: number;
};

const CLASSIFICATIONS: RecoveryClassification[] = [
  'unknown',
  'stable',
  'settling',
  'unstable',
  'absent'
];

// Reads the recovery GET. null when the server only reports `enabled` (no watchdog details).
export function parseRecoveryStatus(data: unknown): RecoveryStatus | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (typeof d.classification !== 'string') return null;

  const classification = CLASSIFICATIONS.includes(d.classification as RecoveryClassification)
    ? (d.classification as RecoveryClassification)
    : 'unknown';

  return {
    enabled: d.enabled === true,
    running: d.running === true,
    classification,
    width: num(d.width),
    height: num(d.height),
    episodePulses: num(d.episodePulses),
    maxPulsesPerEpisode: num(d.maxPulsesPerEpisode),
    totalPulses: num(d.totalPulses)
  };
}

export function classificationTone(c: RecoveryClassification): Tone {
  switch (c) {
    case 'stable':
      return 'ok';
    case 'absent':
      return 'error';
    default:
      return 'warn';
  }
}

export function resolutionText(width: number, height: number): string {
  return width > 0 && height > 0 ? `${width} × ${height}` : '-';
}

// "2 / 5": pulses spent in this episode against the per-episode budget.
export function pulsesText(s: RecoveryStatus): string {
  return s.maxPulsesPerEpisode > 0
    ? `${s.episodePulses} / ${s.maxPulsesPerEpisode}`
    : String(s.episodePulses);
}

// ---------- keyboard combos (sent through the existing /api/ws keyboard reports) ----------

export type KeyCombo = {
  id: string;
  label: string;
  // KeyboardEvent.code names, held in order
  modifiers: string[];
  key: string;
};

export const KEY_COMBOS: KeyCombo[] = [
  { id: 'cad', label: 'Ctrl+Alt+Del', modifiers: ['ControlLeft', 'AltLeft'], key: 'Delete' },
  { id: 'caf1', label: 'Ctrl+Alt+F1', modifiers: ['ControlLeft', 'AltLeft'], key: 'F1' },
  { id: 'caf2', label: 'Ctrl+Alt+F2', modifiers: ['ControlLeft', 'AltLeft'], key: 'F2' },
  { id: 'caf3', label: 'Ctrl+Alt+F3', modifiers: ['ControlLeft', 'AltLeft'], key: 'F3' },
  { id: 'sysrq', label: 'Alt+SysRq', modifiers: ['AltLeft'], key: 'PrintScreen' },
  { id: 'winl', label: 'Win+L', modifiers: ['MetaLeft'], key: 'KeyL' }
];

// One HID keyboard report: [modifier bits, key code], sent after `delayMs` from the previous one.
export type ComboReport = { modifier: number; code: number; delayMs: number };

export const COMBO_PRESS_MS = 80;
export const COMBO_STEP_MS = 20;

// The reports of a combo: each modifier goes down in turn, then the key, the key comes up while
// the modifiers are still held, then everything comes up. [] if a key is unknown.
export function comboReports(combo: KeyCombo): ComboReport[] {
  const code = getKeycode(combo.key);
  if (code === undefined) return [];

  const reports: ComboReport[] = [];
  let modifier = 0;
  for (const m of combo.modifiers) {
    const bit = getModifierBit(m);
    if (!bit) return [];
    modifier |= bit;
    reports.push({ modifier, code: 0, delayMs: reports.length ? COMBO_STEP_MS : 0 });
  }

  reports.push({ modifier, code, delayMs: reports.length ? COMBO_STEP_MS : 0 });
  reports.push({ modifier, code: 0, delayMs: COMBO_PRESS_MS });
  if (modifier) reports.push({ modifier: 0, code: 0, delayMs: COMBO_STEP_MS });

  return reports;
}
