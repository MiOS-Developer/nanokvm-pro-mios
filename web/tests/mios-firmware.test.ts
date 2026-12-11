// Pure-logic tests for src/lib/mios-firmware.ts. Run from web/: node --test tests/*.test.ts (Node >= 22.18 strips types).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  clampHoldSeconds,
  clampIntervalMs,
  classificationTone,
  comboReports,
  FIRMWARE_ACTIONS,
  firmwareRequest,
  HOLD_S,
  INTERVAL_MS,
  KEY_COMBOS,
  assistSavedText,
  parseAssistState,
  parseFirmwareStatus,
  parseHdmiToggle,
  parseOnOff,
  parseRecoveryStatus,
  pulsesText,
  remainingSeconds,
  resolutionText,
  toMillis
} from '../src/lib/mios-firmware.ts';

test('hold seconds and interval are clamped, garbage falls back to the default', () => {
  assert.equal(clampHoldSeconds(0), HOLD_S.min);
  assert.equal(clampHoldSeconds(9999), HOLD_S.max);
  assert.equal(clampHoldSeconds('12'), 12);
  assert.equal(clampHoldSeconds(7.6), 8);
  assert.equal(clampHoldSeconds(null), HOLD_S.default);
  assert.equal(clampHoldSeconds('x'), HOLD_S.default);
  assert.equal(clampIntervalMs(1), INTERVAL_MS.min);
  assert.equal(clampIntervalMs(5000), INTERVAL_MS.max);
  assert.equal(clampIntervalMs(undefined), INTERVAL_MS.default);
});

test('firmware request body matches the API contract', () => {
  const resetDel = FIRMWARE_ACTIONS.find((a) => a.id === 'reset-del')!;
  assert.deepEqual(firmwareRequest(resetDel, 20, 50), {
    key: 'Delete',
    hold_s: 20,
    interval_ms: 50,
    reset: true
  });
  const holdEsc = FIRMWARE_ACTIONS.find((a) => a.id === 'hold-esc')!;
  assert.deepEqual(firmwareRequest(holdEsc, 0, 0), {
    key: 'Escape',
    hold_s: HOLD_S.min,
    interval_ms: INTERVAL_MS.min,
    reset: false
  });
  // only the two reset actions reset (both need confirmation in the UI)
  assert.deepEqual(
    FIRMWARE_ACTIONS.filter((a) => a.reset).map((a) => a.key),
    ['Delete', 'F11']
  );
});

test('timestamps: ms, seconds, ISO strings, garbage', () => {
  assert.equal(toMillis(1_700_000_000_000), 1_700_000_000_000);
  assert.equal(toMillis(1_700_000_000), 1_700_000_000_000);
  assert.equal(toMillis('2026-12-11T10:00:00Z'), Date.parse('2026-12-11T10:00:00Z'));
  assert.equal(toMillis('1700000000'), 1_700_000_000_000);
  assert.equal(toMillis('nope'), 0);
  assert.equal(toMillis(undefined), 0);
  assert.equal(toMillis(-5), 0);
});

test('firmware status: snake or camel case, end time derived from start + hold', () => {
  const s = parseFirmwareStatus({
    running: true,
    key: 'F11',
    hold_s: 10,
    interval_ms: 100,
    reset: true,
    startedAt: 1_000_000_000_000
  });
  assert.equal(s.running, true);
  assert.equal(s.endsAt, 1_000_000_010_000);
  assert.equal(remainingSeconds(s, 1_000_000_003_500), 7);
  assert.equal(remainingSeconds(s, 1_000_000_020_000), 0);
  assert.equal(remainingSeconds({ ...s, running: false }, 0), null);

  const idle = parseFirmwareStatus(null);
  assert.equal(idle.running, false);
  assert.equal(parseFirmwareStatus({ running: 'yes' }).running, false);
});

test('assist state: log sorted newest first, capped, bad entries dropped', () => {
  const log = Array.from({ length: 60 }, (_, i) => ({
    at: 1_700_000_000_000 + i * 1000,
    reason: 'r' + i,
    detail: 'd'
  }));
  const s = parseAssistState({
    enabled: true,
    active: false,
    savedEdid: 'nanokvm-pro-2560x1440-60',
    savedLoopout: true,
    log: [null, 'x', ...log]
  });
  assert.equal(s.enabled, true);
  assert.equal(s.savedLoopout, true);
  assert.equal(s.log.length, 50);
  assert.equal(s.log[0].reason, 'r59');
  assert.ok(s.log.every((e, i) => i === 0 || s.log[i - 1].at >= e.at));

  const empty = parseAssistState(undefined);
  assert.deepEqual(empty, {
    enabled: false,
    active: false,
    saved: false,
    savedEdid: '',
    savedLoopout: null,
    log: []
  });
});

const WORDS = { loopout: 'loop-out', on: 'on', off: 'off' };

test('capture assist: no saved state while inactive, so no "- · loop-out off" row', () => {
  // what the server sends while the assist watches (proto: zeroed saved fields)
  const idle = parseAssistState({
    enabled: true,
    active: false,
    restorePending: false,
    savedEdid: '',
    savedLoopout: false,
    engagedAt: 0,
    nextRetryAt: 0,
    log: []
  });
  assert.equal(idle.saved, false);
  assert.equal(idle.savedLoopout, null);
  assert.equal(assistSavedText(idle, WORDS), null);
  // assist off entirely
  assert.equal(assistSavedText(parseAssistState({ enabled: false, savedLoopout: false }), WORDS), null);
});

test('capture assist: a saved state shows its EDID and loop-out, true = on', () => {
  const engaged = parseAssistState({
    enabled: true,
    active: true,
    savedEdid: 'nanokvm-pro-2560x1440-60',
    savedLoopout: true,
    engagedAt: 1765450000000
  });
  assert.equal(engaged.saved, true);
  assert.equal(engaged.savedLoopout, true);
  assert.equal(assistSavedText(engaged, WORDS), 'nanokvm-pro-2560x1440-60 · loop-out on');

  const off = parseAssistState({ enabled: true, active: true, savedEdid: 'x.bin', savedLoopout: false });
  assert.equal(assistSavedText(off, WORDS), 'x.bin · loop-out off');

  // a pending restore still holds the saved state (the receiver is not back yet)
  const pending = parseAssistState({ enabled: true, active: false, restorePending: true, savedEdid: '', savedLoopout: true });
  assert.equal(assistSavedText(pending, WORDS), '- · loop-out on');

  // engaged at a time but the EDID name unknown, and a string loop-out value from the driver
  const unnamed = parseAssistState({ enabled: true, active: false, engagedAt: 1765450000, savedLoopout: '1' });
  assert.equal(assistSavedText(unnamed, WORDS), '- · loop-out on');

  // saved but the loop-out value missing or garbage: unknown, not off
  const unknown = parseAssistState({ enabled: true, active: true, savedEdid: 'x.bin' });
  assert.equal(assistSavedText(unknown, WORDS), 'x.bin · loop-out -');
});

test('on/off values: booleans, 1/0, on/off as the LT6911 files spell them', () => {
  for (const v of [true, 1, '1', 'on', 'ON', ' on\n', 'true', 'enabled', 'yes']) assert.equal(parseOnOff(v), true, String(v));
  for (const v of [false, 0, '0', 'off', 'Off', '0\n', 'false', 'disabled', 'no']) assert.equal(parseOnOff(v), false, String(v));
  for (const v of [null, undefined, 2, '', 'maybe', {}, []]) assert.equal(parseOnOff(v), null, String(v));
});

test('HDMI passthrough GET: enabled as the server or the driver spells it', () => {
  assert.equal(parseHdmiToggle({ enabled: true }), true);
  assert.equal(parseHdmiToggle({ enabled: false }), false);
  assert.equal(parseHdmiToggle({ enabled: '1' }), true);
  assert.equal(parseHdmiToggle({ enabled: 1 }), true);
  assert.equal(parseHdmiToggle({ status: 'on' }), true);
  assert.equal(parseHdmiToggle({ loopout: '1\n' }), true);
  assert.equal(parseHdmiToggle({ loopoutOn: true }), true);
  assert.equal(parseHdmiToggle({ enabled: false, loopout: '1' }), false); // enabled wins when it parses
  assert.equal(parseHdmiToggle(null), false);
  assert.equal(parseHdmiToggle({}), false);
});

test('recovery status: null for an enabled-only server, values otherwise', () => {
  assert.equal(parseRecoveryStatus({ enabled: true }), null);
  const s = parseRecoveryStatus({
    enabled: true,
    running: true,
    classification: 'unstable',
    width: 1920,
    height: 1080,
    episodePulses: 2,
    maxPulsesPerEpisode: 5,
    totalPulses: 9
  })!;
  assert.equal(classificationTone(s.classification), 'warn');
  assert.equal(resolutionText(s.width, s.height), '1920 × 1080');
  assert.equal(pulsesText(s), '2 / 5');
  assert.equal(parseRecoveryStatus({ classification: 'weird' })!.classification, 'unknown');
  assert.equal(classificationTone('stable'), 'ok');
  assert.equal(classificationTone('absent'), 'error');
  assert.equal(resolutionText(0, 0), '-');
});

test('combo reports: modifiers down in turn, key tap, all up', () => {
  const cad = KEY_COMBOS.find((c) => c.id === 'cad')!;
  const r = comboReports(cad);
  // ctrl, ctrl+alt, ctrl+alt+del, ctrl+alt (del up), all up
  assert.deepEqual(
    r.map((x) => [x.modifier, x.code]),
    [
      [0x01, 0],
      [0x05, 0],
      [0x05, 0x4c],
      [0x05, 0],
      [0, 0]
    ]
  );
  assert.equal(r[0].delayMs, 0);

  const sysrq = comboReports(KEY_COMBOS.find((c) => c.id === 'sysrq')!);
  assert.deepEqual(sysrq[1], { modifier: 0x04, code: 0x46, delayMs: 20 });

  const winl = comboReports(KEY_COMBOS.find((c) => c.id === 'winl')!);
  assert.equal(winl[1].modifier, 0x08);
  assert.equal(winl[1].code, 0x0f);

  // every combo resolves; an unknown key resolves to nothing
  for (const c of KEY_COMBOS) assert.ok(comboReports(c).length >= 3, c.id);
  assert.deepEqual(comboReports({ id: 'x', label: 'x', modifiers: [], key: 'Nope' }), []);
  assert.deepEqual(comboReports({ id: 'x', label: 'x', modifiers: ['Nope'], key: 'KeyA' }), []);
});
