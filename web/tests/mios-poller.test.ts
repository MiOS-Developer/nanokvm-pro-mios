// Negative tests for the MiOS panels: a 404 hides a section and stops its polling; other failures
// do not; a reset action never starts without a confirmation. Run: node --test tests/mios-poller.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FIRMWARE_ACTIONS, planFirmwareRun } from '../src/lib/mios-firmware.ts';
import { createPoller, sectionVisible, type PollSnapshot } from '../src/lib/mios-poller.ts';

type Fake = {
  timers: { fn: () => void; ms: number }[];
  snaps: PollSnapshot<unknown>[];
  calls: number;
};

function harness(answer: (n: number) => Promise<{ code: number; msg: string; data: unknown }>) {
  const f: Fake = { timers: [], snaps: [], calls: 0 };
  const poller = createPoller<unknown>({
    get: () => answer(++f.calls),
    parse: (d) => d,
    delayMs: () => 1000,
    onChange: (s) => f.snaps.push(s),
    statusOf: (err) => (err as { status?: number }).status,
    setTimer: (fn, ms) => {
      f.timers.push({ fn, ms });
      return f.timers.length;
    },
    clearTimer: () => {}
  });
  return { f, poller };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

test('a 404 marks the endpoint unsupported, hides the section and stops polling', async () => {
  const { f, poller } = harness(() => Promise.reject({ status: 404 }));
  poller.start();
  await flush();

  assert.equal(f.calls, 1);
  const last = f.snaps.at(-1)!;
  assert.equal(last.supported, false);
  assert.equal(sectionVisible(last.supported, last.data), false);
  assert.equal(f.timers.length, 0, 'no further poll may be scheduled after a 404');
});

test('a 500 or network error keeps polling and does not mark the endpoint unsupported', async () => {
  const { f, poller } = harness((n) =>
    n === 1 ? Promise.reject({ status: 500 }) : Promise.reject(new Error('network down'))
  );
  poller.start();
  await flush();
  assert.equal(f.snaps.at(-1)!.supported, null);
  assert.equal(f.timers.length, 1);

  f.timers[0].fn();
  await flush();
  assert.equal(f.calls, 2);
  assert.equal(f.snaps.at(-1)!.error, 'network down');
  assert.equal(f.timers.length, 2, 'polling continues after a non-404 failure');
  poller.stop();
});

test('code != 0 shows no data; a later success shows the section', async () => {
  const { f, poller } = harness((n) =>
    Promise.resolve(
      n === 1 ? { code: -1, msg: 'busy', data: null } : { code: 0, msg: '', data: { x: 1 } }
    )
  );
  poller.start();
  await flush();
  let s = f.snaps.at(-1)!;
  assert.equal(s.error, 'busy');
  assert.equal(sectionVisible(s.supported, s.data), false);

  f.timers[0].fn();
  await flush();
  s = f.snaps.at(-1)!;
  assert.equal(s.error, null);
  assert.equal(sectionVisible(s.supported, s.data), true);
  poller.stop();
});

test('an answer after stop() is dropped', async () => {
  let release!: () => void;
  const { f, poller } = harness(
    () => new Promise((r) => (release = () => r({ code: 0, msg: '', data: 1 })))
  );
  poller.start();
  poller.stop();
  release();
  await flush();
  assert.equal(f.snaps.length, 0);
  assert.equal(f.timers.length, 0);
});

test('reset actions always need a confirmation; nothing starts while busy or running', () => {
  const resets = FIRMWARE_ACTIONS.filter((a) => a.reset);
  assert.ok(resets.length >= 2, 'Reset + Del and Reset + F11 exist');
  for (const a of resets) {
    assert.equal(planFirmwareRun(a, { busy: false, running: false }), 'confirm', a.id);
  }
  for (const a of FIRMWARE_ACTIONS) {
    assert.equal(planFirmwareRun(a, { busy: true, running: false }), 'ignore', a.id);
    assert.equal(planFirmwareRun(a, { busy: false, running: true }), 'ignore', a.id);
    if (!a.reset) assert.equal(planFirmwareRun(a, { busy: false, running: false }), 'start');
  }
});
