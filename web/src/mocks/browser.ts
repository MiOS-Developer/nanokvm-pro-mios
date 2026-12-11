import { http, HttpResponse } from 'msw';
import { setupWorker } from 'msw/browser';

import { miosAiHandlers } from './mios-ai.ts';

// HDMI switches of the MiOS desktop view (state kept in memory for the mocked session)
const hdmiState = { recovery: true, passthrough: true };

// HDMI recovery watchdog status (GET /api/vm/hdmi/recovery)
const recoveryStatus = {
  running: true,
  classification: 'unstable',
  width: 1920,
  height: 1080,
  hadSignal: true,
  episodePulses: 2,
  maxPulsesPerEpisode: 5,
  totalPulses: 9,
  lastPulseAt: Date.now() - 4_000,
  nextPulseAt: Date.now() + 6_000
};

// firmware key macro (POST/GET/DELETE /api/hid/macro/firmware)
type FirmwareMacro = {
  running: boolean;
  key: string;
  hold_s: number;
  interval_ms: number;
  reset: boolean;
  startedAt: number;
  endsAt: number;
};
const idleMacro: FirmwareMacro = {
  running: false,
  key: '',
  hold_s: 0,
  interval_ms: 0,
  reset: false,
  startedAt: 0,
  endsAt: 0
};
let firmwareMacro: FirmwareMacro = { ...idleMacro };

function macroState(): FirmwareMacro {
  if (firmwareMacro.running && Date.now() >= firmwareMacro.endsAt) {
    firmwareMacro = { ...idleMacro };
  }
  return firmwareMacro;
}

// capture assist (GET/POST /api/vm/hdmi/assist)
const t0 = Date.now();
const assistState = {
  enabled: true,
  active: true,
  restorePending: false,
  savedEdid: 'nanokvm-pro-2560x1440-60',
  savedLoopout: true,
  engagedAt: t0 - 60_500,
  log: [
    {
      at: t0 - 95_000,
      reason: 'enabled',
      detail: 'saved EDID nanokvm-pro-2560x1440-60, loop-out on'
    },
    { at: t0 - 61_000, reason: 'signal absent', detail: 'width 0, height 0 for 3 s' },
    {
      at: t0 - 60_500,
      reason: 'engage',
      detail: 'EDID -> nanokvm-pro-1920x1080-60-dvi, loop-out off'
    },
    { at: t0 - 48_000, reason: 'signal flapping', detail: '4 changes in 10 s (640x480 <-> 0x0)' },
    { at: t0 - 31_000, reason: 'signal settling', detail: '1920x1080 for 2 s' },
    { at: t0 - 12_000, reason: 'signal flapping', detail: 'POST mode switch 1920x1080 -> 0x0' }
  ]
};

// EDID (GET/POST /api/vm/edid, GET /api/vm/edid/custom)
const edidState = { edid: 'nanokvm-pro-1920x1080-60-dvi' };
const LOOPOUT_NOTE =
  "HDMI loop-out is on: the HDMI splitter may merge the downstream monitor's EDID into what the " +
  'host sees, so the host may not use the selected EDID. Turn loop-out off to guarantee the ' +
  'selected EDID.';

export const handlers = [
  ...miosAiHandlers,

  http.get('/api/vm/hdmi/recovery', () => {
    return HttpResponse.json({
      code: 0,
      data: { enabled: hdmiState.recovery, ...recoveryStatus }
    });
  }),
  http.post('/api/vm/hdmi/recovery', async ({ request }) => {
    const body = (await request.json()) as { enabled?: boolean };
    hdmiState.recovery = !!body?.enabled;
    return HttpResponse.json({ code: 0, data: null });
  }),
  http.get('/api/vm/hdmi/passthrough', () => {
    return HttpResponse.json({ code: 0, data: { enabled: hdmiState.passthrough } });
  }),
  http.post('/api/vm/hdmi/passthrough', async ({ request }) => {
    const body = (await request.json()) as { enabled?: boolean };
    hdmiState.passthrough = !!body?.enabled;
    return HttpResponse.json({ code: 0, data: null });
  }),

  http.get('/api/vm/hdmi/assist', () => {
    return HttpResponse.json({ code: 0, data: assistState });
  }),
  http.post('/api/vm/hdmi/assist', async ({ request }) => {
    const body = (await request.json()) as { enabled?: boolean };
    assistState.enabled = !!body?.enabled;
    if (!assistState.enabled) {
      // the server zeroes the saved fields once nothing is saved
      Object.assign(assistState, { active: false, savedEdid: '', savedLoopout: false, engagedAt: 0 });
    }
    assistState.log.push({
      at: Date.now(),
      reason: assistState.enabled ? 'enabled' : 'disabled',
      detail: assistState.enabled ? 'watching the input' : 'restored saved EDID and loop-out'
    });
    return HttpResponse.json({ code: 0, data: assistState });
  }),

  http.get('/api/hid/macro/firmware', () => {
    return HttpResponse.json({ code: 0, data: macroState() });
  }),
  http.post('/api/hid/macro/firmware', async ({ request }) => {
    const body = (await request.json()) as Partial<FirmwareMacro>;
    if (macroState().running) {
      return HttpResponse.json({
        code: -2,
        msg: 'a firmware macro is already running',
        data: null
      });
    }
    const hold = Number(body.hold_s) || 10;
    firmwareMacro = {
      running: true,
      key: String(body.key ?? ''),
      hold_s: hold,
      interval_ms: Number(body.interval_ms) || 100,
      reset: !!body.reset,
      startedAt: Date.now(),
      endsAt: Date.now() + hold * 1000
    };
    return HttpResponse.json({ code: 0, data: firmwareMacro });
  }),
  http.delete('/api/hid/macro/firmware', () => {
    firmwareMacro = { ...idleMacro };
    return HttpResponse.json({ code: 0, data: firmwareMacro });
  }),

  http.get('/api/vm/edid', () => {
    return HttpResponse.json({
      code: 0,
      data: {
        edid: edidState.edid,
        loopoutOn: hdmiState.passthrough,
        ...(hdmiState.passthrough ? { note: LOOPOUT_NOTE } : {})
      }
    });
  }),
  http.post('/api/vm/edid', async ({ request }) => {
    const body = (await request.json()) as { edid?: string };
    edidState.edid = String(body?.edid ?? '');
    return HttpResponse.json({ code: 0, data: null });
  }),
  http.get('/api/vm/edid/custom', () => {
    return HttpResponse.json({ code: 0, data: { edidList: ['msi-b550-capture.bin'] } });
  }),

  http.post('/api/auth/login', () => {
    return HttpResponse.json({
      code: 0,
      data: {
        token: 'mocked_token'
      }
    });
  })
];
export const worker = setupWorker(...handlers);
