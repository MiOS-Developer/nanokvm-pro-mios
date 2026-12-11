import { delay, http, HttpResponse } from 'msw';

import themeRender from './nanokvm-ai.theme.json';

// Mocked mode: the MiOS theme render and a scripted MiOS AI Mode (the CUA app behind
// /api/mios/ai/*), including its Socket.IO long-polling transport, so the AI panel shows a real
// conversation: an Ask MiOS AI turn, then an Operate run that asks the operator a question.
// localStorage 'mios-mock-ai' = 'offline' makes every AI Mode route answer 503 (the offline state);
// 'token' answers the old tokened session. By default the session is BRIDGED, as the NanoKVM server
// answers when the proxy key bridge is set up: {auth: true, token: null, bridged: true}, no ui (the
// panel then reads the terminal nodes from the app's /mios/ui), and every route refuses a request
// that carries an X-Auth-Token (the bridge sends none).

// /etc/mios/nanokvm-ai.json as mios-nanokvm-render wrote it (2026-12-11), its theme and ui only (no
// endpoints, portal hosts or keys). The node unit tests read the same file.
const THEME = themeRender;

function mergeDeep(into: Record<string, unknown>, patch: Record<string, unknown>) {
  for (const [k, v] of Object.entries(patch)) {
    const cur = into[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && cur && typeof cur === 'object') {
      mergeDeep(cur as Record<string, unknown>, v as Record<string, unknown>);
    } else {
      into[k] = v;
    }
  }
  return into;
}

const offline = () => localStorage.getItem('mios-mock-ai') === 'offline';
const tokened = () => localStorage.getItem('mios-mock-ai') === 'token';
// a bridged view never sends the app's token; one that does is a regression
const tokenLeak = (request: Request) => !tokened() && request.headers.has('X-Auth-Token');
const leakRefused = () =>
  HttpResponse.json({ status: 'error', message: 'X-Auth-Token sent to a bridged session' }, { status: 403 });
const unavailable = () =>
  HttpResponse.json({ status: 'error', message: 'AI Mode is not running' }, { status: 503 });

// ---------------------------------------------------------------- the fake Socket.IO server

let queue: string[] = [];
let wake: (() => void) | null = null;

function emit(name: string, ...args: unknown[]) {
  queue.push('42' + JSON.stringify([name, ...args]));
  wake?.();
}

const timers: number[] = [];
function later(ms: number, fn: () => void) {
  timers.push(window.setTimeout(fn, ms));
}
function clearScript() {
  timers.splice(0).forEach((t) => window.clearTimeout(t));
}

// ---------------------------------------------------------------- the scripted task

const task = {
  running: false,
  paused: false,
  waiting: false,
  owner: 'human' as 'human' | 'agent',
  round: 0,
  phase: 0
};

function handoff() {
  emit('mios_handoff', {
    owner: task.owner,
    task_running: task.running,
    paused: task.paused,
    waiting_for_user: task.waiting
  });
}

function step(at: number, data: Record<string, unknown>, activity?: [string, string][]) {
  later(at, () => {
    if (!task.running) return;
    for (const [action, state] of activity ?? []) emit('mios_agent_activity', { action, state });
    if (data.status === 'running') task.round++;
    emit('task_update', {
      ...data,
      log: `=============== Round ${task.round}:\n${String(data.log ?? '')}`
    });
  });
}

function runFirstLeg() {
  later(300, () => emit('mios_agent_activity', { action: 'model', state: 'started' }));
  step(
    1500,
    {
      status: 'running',
      llm_thoughts: [
        'The host shows a terminal window on the right and a display test pattern on the left.',
        'I will click into the terminal before typing.'
      ],
      executed_command: 'mouse 1390 400 1',
      log: 'Executed: mouse 1390 400 1 -> ok'
    },
    [['mouse', 'succeeded']]
  );
  later(1900, () => emit('mios_agent_activity', { action: 'model', state: 'started' }));
  step(
    3000,
    {
      status: 'running',
      llm_thoughts: ['Typing the status query for the SSH daemon.'],
      executed_command: 'typestr systemctl status sshd\nkeyboard enter',
      log: 'Executed: typestr systemctl status sshd | keyboard enter -> ok'
    },
    [
      ['typestr', 'succeeded'],
      ['keyboard', 'succeeded']
    ]
  );
  later(3400, () => emit('mios_agent_activity', { action: 'model', state: 'started' }));
  later(4600, () => {
    if (!task.running) return;
    task.paused = true;
    task.waiting = true;
    task.owner = 'human';
    emit('task_update', {
      status: 'waiting_for_user',
      llm_thoughts: ['sshd.service is active (running), main PID 1123.'],
      notify_input: 'sshd is running but not enabled at boot. Should I enable it? That needs sudo.',
      log: 'waiting for user input.'
    });
    handoff();
  });
}

function runSecondLeg(answer: string) {
  later(400, () => emit('mios_agent_activity', { action: 'model', state: 'started' }));
  step(
    1500,
    {
      status: 'running',
      llm_thoughts: [/^n/i.test(answer.trim()) ? 'Leaving the unit as it is.' : 'Enabling the unit for the next boot.'],
      executed_command: 'typestr sudo systemctl enable --now sshd\nkeyboard enter',
      log: 'Executed: typestr sudo systemctl enable --now sshd | keyboard enter -> ok'
    },
    [
      ['typestr', 'succeeded'],
      ['keyboard', 'succeeded']
    ]
  );
  later(2600, () => {
    if (!task.running) return;
    task.running = false;
    task.owner = 'human';
    emit('task_update', {
      status: 'done',
      llm_thoughts: ['sshd is active and enabled at boot; the terminal shows the prompt again.'],
      log: 'Task Completed!'
    });
    handoff();
  });
}

// ---------------------------------------------------------------- the KVM terminal

let termSerial = 0;
let termLine = '';
const PROMPT = '\x1b[32mmios-editor@mios-b550\x1b[0m:\x1b[34m~\x1b[0m$ ';

function termEvent(name: string, arg: unknown) {
  if (name === 'mios_term_open') {
    termSerial++;
    termLine = '';
    const id = termSerial;
    later(500, () => {
      emit('mios_term_state', { state: 'open', node: 'mios-b550', id });
      emit('mios_term_out', {
        id,
        data:
          '\x1b[2mMiOS tmux-os · mios-b550 · signed in over the mesh\x1b[0m\r\n' +
          'Last login: Fri Dec 11 12:40:02 2026 from nanokvm\r\n' +
          PROMPT
      });
    });
  } else if (name === 'mios_term_in' && typeof arg === 'string') {
    let out = '';
    for (const ch of arg) {
      if (ch === '\r') {
        const cmd = termLine.trim();
        termLine = '';
        out += '\r\n';
        if (cmd === 'uptime') out += ' 12:44:10 up 3 days,  2:17,  1 user,  load average: 0.21, 0.18, 0.12\r\n';
        else if (cmd) out += `${cmd}: mocked terminal\r\n`;
        out += PROMPT;
      } else if (ch === '\x7f') {
        if (termLine) {
          termLine = termLine.slice(0, -1);
          out += '\b \b';
        }
      } else {
        termLine += ch;
        out += ch;
      }
    }
    emit('mios_term_out', { id: termSerial, data: out });
  } else if (name === 'mios_term_close') {
    emit('mios_term_state', { state: 'closed', id: termSerial, code: 0 });
  }
}

// ---------------------------------------------------------------- Ask MiOS AI (NDJSON)

const ASK_EVENTS: [number, Record<string, unknown>][] = [
  [80, { t: 'start', model: 'MiOS AI', agent: '' }],
  [250, { t: 'status', emoji: '🧭', label: 'Routing to the hardware agent', done: false }],
  [500, { t: 'reasoning', text: 'A black screen only during POST on a capture KVM usually means the ' }],
  [700, { t: 'reasoning', text: 'firmware picked an HDMI mode the capture chip does not advertise.' }],
  [900, { t: 'status', emoji: '🧭', label: 'Routing to the hardware agent', done: true }],
  [1000, { t: 'tool_call', index: 0, name: 'kvm.edid.current', args: '{}' }],
  [1300, { t: 'status', emoji: '🛠️', label: 'kvm.edid.current', done: true }],
  [
    1500,
    {
      t: 'content',
      text:
        'The firmware reads the EDID once, at power-on. With HDMI loop-out on, the splitter merges your ' +
        "monitor's EDID, and the BIOS picks 2560x1440, which the capture chip drops.\n\n" +
        'Turn on capture assist (Signal tab): it swaps in the safe 1080p DVI EDID while the signal is absent ' +
        'or flapping, then restores yours.\n'
    }
  ],
  [1800, { t: 'content', text: 'OPERATE: Reboot the host and hold F2 to open the firmware setup' }],
  [1900, { t: 'done' }]
];

function askStream() {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let last = 0;
      for (const [at, ev] of ASK_EVENTS) {
        await delay(at - last);
        last = at;
        controller.enqueue(enc.encode(JSON.stringify(ev) + '\n'));
      }
      controller.close();
    }
  });
}

// ---------------------------------------------------------------- the routes

const settings = {
  api_type: 'MiOS',
  api_key: '',
  base_url: 'https://ai.<tailnet>.ts.net/v1, http://mios-b550:8700/v1',
  model_name: 'qwen3-vl:4b',
  chat_model: 'MiOS AI',
  agent: '',
  img_keep_n: 3,
  max_rounds: 20,
  initial_prompt: '',
  ssot_locked: ['base_url', 'model_name', 'chat_model', 'img_keep_n', 'max_rounds']
};

export const miosAiHandlers = [
  // localStorage 'mios-mock-theme' = 'fail' answers 500 (the compiled-in defaults must hold);
  // a JSON object there is merged over the render (a changed SSOT value must reach the glass)
  http.get('/api/mios/theme', () => {
    const knob = localStorage.getItem('mios-mock-theme');
    if (knob === 'fail') return new HttpResponse('upstream down', { status: 500 });
    if (!knob) return HttpResponse.json(THEME);
    try {
      return HttpResponse.json(mergeDeep(JSON.parse(JSON.stringify(THEME)), JSON.parse(knob)));
    } catch {
      return HttpResponse.json(THEME);
    }
  }),

  // the login page's theme (no login): the same render
  http.get('/api/mios/theme/public', () => {
    const knob = localStorage.getItem('mios-mock-theme');
    if (knob === 'fail') return new HttpResponse('upstream down', { status: 500 });
    return HttpResponse.json(THEME);
  }),

  http.get('/api/mios/ai/session', () => {
    if (offline()) return unavailable();
    if (tokened()) {
      return HttpResponse.json({
        token: 'mocked-ai-token',
        auth: true,
        ui: { title: 'MiOS AI Mode', terminal: { transport: 'socket', nodes: ['mios-b550', 'mios-x570'], assets: true } }
      });
    }
    return HttpResponse.json({ code: 0, msg: 'success', data: { auth: true, token: null, bridged: true } });
  }),

  // the app's UI payload, as cua_webapp.py mios_ui_payload(): terminal at the TOP level
  http.get('/api/mios/ai/mios/ui', ({ request }) => {
    if (offline()) return unavailable();
    if (tokenLeak(request)) return leakRefused();
    return HttpResponse.json({
      title: 'MiOS AI Mode',
      theme: {},
      ui: {},
      portal: [],
      terminal: { transport: 'socket', nodes: ['mios-b550', 'mios-x570'], assets: true },
      preview_interval_ms: 1000
    });
  }),

  http.get('/api/mios/ai/mios/health', () => {
    if (offline()) return unavailable();
    return HttpResponse.json({ ok: true, service: 'mios-ai-mode', frames_ok: true, frame_age_ms: 640, endpoint_reachable: true });
  }),

  http.get('/api/mios/ai/get_status', ({ request }) => {
    if (offline()) return unavailable();
    if (tokenLeak(request)) return leakRefused();
    return HttpResponse.json({
      status: task.running ? 'running' : 'idle',
      task_running: task.running,
      paused: task.running && task.paused,
      waiting_for_user: task.running && task.waiting,
      engine: task.running
        ? { done: false, current_round: task.round, is_paused: task.paused, waiting_for_user: task.waiting, max_rounds: 20 }
        : {},
      owner: task.owner,
      preview_interval_ms: 1000
    });
  }),

  http.get('/api/mios/ai/settings', () => (offline() ? unavailable() : HttpResponse.json(settings))),
  http.post('/api/mios/ai/settings', () =>
    offline() ? unavailable() : HttpResponse.json({ status: 'success', message: 'Settings saved.', ssot_locked: settings.ssot_locked })
  ),

  http.post('/api/mios/ai/start_task', async ({ request }) => {
    if (offline()) return unavailable();
    const body = (await request.json()) as { task_desc?: string };
    if (task.running) return HttpResponse.json({ status: 'error', message: 'Task is already running.' });
    if (!String(body?.task_desc ?? '').trim()) {
      return HttpResponse.json({ status: 'error', message: 'Task description is required.' });
    }
    Object.assign(task, { running: true, paused: false, waiting: false, owner: 'agent', round: 0 });
    emit('task_update', { status: 'running', log: 'Operate desktop: vision model qwen3-vl:4b via MiOS AI' });
    runFirstLeg();
    return HttpResponse.json({ status: 'success', message: 'Task started.' });
  }),

  http.post('/api/mios/ai/pause_task', () => {
    if (offline()) return unavailable();
    if (!task.running) return HttpResponse.json({ status: 'error', message: 'No task is running.' });
    task.paused = true;
    task.owner = 'human';
    handoff();
    return HttpResponse.json({ status: 'success', message: 'Task paused.' });
  }),

  http.post('/api/mios/ai/resume_task', async ({ request }) => {
    if (offline()) return unavailable();
    if (!task.running) return HttpResponse.json({ status: 'error', message: 'No task is running.' });
    const body = (await request.json()) as { user_input?: string };
    const wasWaiting = task.waiting;
    Object.assign(task, { paused: false, waiting: false, owner: 'agent' });
    if (wasWaiting) runSecondLeg(String(body?.user_input ?? ''));
    return HttpResponse.json({ status: 'success', message: 'Task resumed.' });
  }),

  http.post('/api/mios/ai/reset_task', () => {
    if (offline()) return unavailable();
    clearScript();
    Object.assign(task, { running: false, paused: false, waiting: false, owner: 'human', round: 0 });
    handoff();
    return HttpResponse.json({ status: 'success', message: 'Task reset.' });
  }),

  http.post('/api/mios/ai/mios/handoff', async ({ request }) => {
    if (offline()) return unavailable();
    const body = (await request.json()) as { owner?: string };
    if (body?.owner === 'agent' && !task.running) {
      return HttpResponse.json(
        { status: 'error', message: 'No task is running; start one to give the agent input.', owner: task.owner, task_running: false, paused: false },
        { status: 409 }
      );
    }
    task.owner = body?.owner === 'agent' ? 'agent' : 'human';
    task.paused = task.running && task.owner === 'human';
    return HttpResponse.json({ owner: task.owner, task_running: task.running, paused: task.paused });
  }),

  http.post('/api/mios/ai/mios/ask_stream', () => {
    if (offline()) return unavailable();
    return new HttpResponse(askStream(), { headers: { 'Content-Type': 'application/x-ndjson' } });
  }),

  // Socket.IO v5 / Engine.IO v4 long-polling
  http.get('/api/mios/ai/socket.io/', async ({ request }) => {
    if (offline()) return unavailable();
    if (tokenLeak(request)) return leakRefused();
    const sid = new URL(request.url).searchParams.get('sid');
    if (!sid) {
      queue = [];
      return HttpResponse.text(
        '0' + JSON.stringify({ sid: 'mock-sid', upgrades: [], pingInterval: 25000, pingTimeout: 20000, maxPayload: 1000000 })
      );
    }
    if (!queue.length) {
      await Promise.race([new Promise<void>((r) => (wake = r)), delay(20000)]);
      wake = null;
    }
    const out = queue.splice(0);
    return HttpResponse.text(out.length ? out.join('\x1e') : '6');
  }),
  http.post('/api/mios/ai/socket.io/', async ({ request }) => {
    if (offline()) return unavailable();
    if (tokenLeak(request)) return leakRefused();
    for (const pkt of (await request.text()).split('\x1e')) {
      if (pkt === '40') {
        queue.push('40' + JSON.stringify({ sid: 'mock-sio' }));
        wake?.();
      } else if (pkt.startsWith('42')) {
        try {
          const [name, arg] = JSON.parse(pkt.slice(2)) as [string, unknown];
          termEvent(name, arg);
        } catch {
          /* ignore */
        }
      }
    }
    return HttpResponse.text('ok');
  })
];
