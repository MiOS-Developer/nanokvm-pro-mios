// MiOS AI Mode in the desktop view: the client side of the Smart Assistant (CUA) app that runs on the
// KVM (Flask + Socket.IO on 127.0.0.1:5000, MiOS-patched v4.1), reached through the NanoKVM server's
// proxy at /api/mios/ai/*. Pure logic only (no React, no DOM), so the node unit tests load it.
//
// What the panel uses of the CUA app (cua_webapp.py v4.1, the paths after /api/mios/ai):
//   GET  /session                 the proxy's: {auth, token, bridged?, reason?, ui?: {title, terminal}}
//                                 bridged: the proxy authorizes (X-Mios-Proxy-Key), the page sends no token
//   GET  /mios/ui                 the app's UI payload {title, terminal: {nodes}, ...} (terminal top level)
//   GET  /get_status              task / owner state after a reload
//   POST /start_task {task_desc}  POST /pause_task  POST /resume_task {user_input}  POST /reset_task
//   POST /mios/handoff {owner}    input control between the operator and the agent
//   POST /mios/ask_stream {...}   Ask MiOS AI: NDJSON events {t: start|status|reasoning|tool_call|content|error|done}
//   GET  /mios/health             unauthenticated liveness (no token, no frame bytes)
//   socket.io (EIO 4, long-polling only; X-Auth-Token header, none when bridged) at /api/mios/ai/socket.io/:
//     server -> page: task_update, mios_agent_activity, mios_handoff, mios_term_out, mios_term_state
//     page -> server: mios_term_open {node, cols, rows}, mios_term_in <text>, mios_term_resize, mios_term_close
// Never: GET / of the app (it issues the single-user token; the proxy's /session does that) and never
// the KVM video stream.

export const AI_BASE = '/api/mios/ai';

// The one way the panel builds an AI Mode URL: refuses the app's root (token issue) and any stream.
export function aiUrl(path: string) {
  const p = path.startsWith('/') ? path : '/' + path;
  const bare = p.split('?')[0];
  if (bare === '/' || bare === '' || bare === '/index.html') {
    throw new Error('AI Mode: the app root is never requested from the desktop view');
  }
  if (/\/stream\b|mjpeg/i.test(bare)) {
    throw new Error('AI Mode: the desktop view never requests a video stream through AI Mode');
  }
  return AI_BASE + p;
}

// ---------------------------------------------------------------- session

export type AiSession = {
  // the app's single-user X-Auth-Token, when the proxy hands one out (never with `bridged`)
  token: string | null;
  // the app runs with --auth
  auth: boolean;
  // the NanoKVM server's proxy authorizes every request itself (the proxy key bridge): the panel
  // sends no token, and the app does not hand this view its single-user slot
  bridged: boolean;
  terminal: { nodes: string[] } | null;
  title: string | null;
  // why an --auth session carries no token and no bridge (shown when the panel goes offline)
  reason: string | null;
};

type Obj = Record<string, unknown>;

function objOf(v: unknown): Obj | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null;
}

// The terminal block of the app's UI payload ({nodes: [...]}). The app's /mios/ui (and the page it
// renders at /) puts `terminal` at the TOP level of the payload, beside `title`, `theme` and an
// unrelated nested `ui` (the SSOT ui tokens); the proxy's /session nests that payload under `ui`.
// Both are read: session.ui.terminal, then session.terminal.
export function pickAiUi(...sources: (Obj | null)[]): { terminal: { nodes: string[] } | null; title: string | null } {
  let terminal: { nodes: string[] } | null = null;
  let title: string | null = null;
  for (const src of sources) {
    if (!src) continue;
    const term = objOf(src.terminal);
    if (!terminal && term && Array.isArray(term.nodes)) {
      const nodes = term.nodes.filter((n): n is string => typeof n === 'string' && n !== '');
      if (nodes.length) terminal = { nodes };
    }
    if (!title && typeof src.title === 'string' && src.title) title = src.title;
  }
  return { terminal, title };
}

// The proxy's session answer. Lenient about the envelope ({code, data} or bare) and the token's name.
// A session is usable when the app needs no token (auth false), when it carries a token, or when the
// proxy bridges the auth (bridged true, token null). An --auth session with neither is no session.
export function parseAiSession(raw: unknown): AiSession | null {
  let body = objOf(raw);
  if (!body) return null;
  const data = objOf(body.data);
  if (data && !('token' in body) && !('auth' in body) && !('bridged' in body)) body = data;

  const token =
    typeof body.token === 'string' && body.token
      ? body.token
      : typeof body.auth_token === 'string' && body.auth_token
        ? body.auth_token
        : null;
  const bridged = body.bridged === true;
  const auth = typeof body.auth === 'boolean' ? body.auth : token !== null || bridged;
  if (auth && !token && !bridged) return null;

  const { terminal, title } = pickAiUi(objOf(body.ui), body);
  return {
    // a bridged session never sends a token: the proxy strips it anyway and authorizes itself
    token: bridged ? null : token,
    auth,
    bridged,
    terminal,
    title,
    reason: typeof body.reason === 'string' && body.reason ? body.reason : null
  };
}

// The auth headers of every request to the app (fetch and the Socket.IO polls): X-Auth-Token only
// for a tokened, unbridged session. A bridged view sends none (the NanoKVM proxy adds its own key),
// and the page never sends X-Mios-Proxy-Key itself: the proxy strips a client copy.
export function aiAuthHeaders(session: Pick<AiSession, 'token' | 'bridged'> | null | undefined): Record<string, string> {
  return session?.token && !session.bridged ? { 'X-Auth-Token': session.token } : {};
}

// Why a session answer is not usable (an --auth app the proxy neither bridges nor has a token for).
export function aiSessionRefusal(raw: unknown): string | null {
  let body = objOf(raw);
  if (!body) return null;
  const data = objOf(body.data);
  if (data && !('auth' in body)) body = data;
  if (body.auth === true && body.bridged !== true && !body.token) {
    return typeof body.reason === 'string' && body.reason
      ? body.reason
      : 'AI Mode runs with --auth and the KVM server does not bridge it.';
  }
  return null;
}

// ---------------------------------------------------------------- Socket.IO (EIO 4) over long-polling
// The same minimal client the MiOS AI Mode page inlines: long-polling keeps the X-Auth-Token header on
// every request (the app's connect handler checks it), and nothing is loaded from a CDN.

export type SocketFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

export type MiosSocket = {
  open: () => void;
  close: () => void;
  on: (name: string, fn: (...args: unknown[]) => void) => () => void;
  emit: (name: string, ...args: unknown[]) => void;
  emitText: (name: string, text: string) => void;
  readonly connected: boolean;
  // the URL and body that tell the server at once that this page is gone (navigator.sendBeacon)
  goodbye: () => { url: string; body: string } | null;
};

export function encodeEvent(name: string, args: unknown[]) {
  return '42' + JSON.stringify([name, ...args]);
}

// One Socket.IO packet (after the Engine.IO '4'): returns the event it carries, if any.
export function decodeSio(
  s: string
): { kind: 'connect' } | { kind: 'disconnect' } | { kind: 'error'; data: unknown } | { kind: 'event'; name: string; args: unknown[] } | null {
  const type = s[0];
  let rest = s.slice(1);
  if (rest[0] === '/') {
    const c = rest.indexOf(',');
    if (c < 0 || rest.slice(0, c) !== '/') return null;
    rest = rest.slice(c + 1);
  }
  if (type === '0') return { kind: 'connect' };
  if (type === '1') return { kind: 'disconnect' };
  if (type === '4') {
    let data: unknown = null;
    try {
      data = JSON.parse(rest);
    } catch {
      /* not JSON */
    }
    return { kind: 'error', data };
  }
  if (type === '2') {
    const id = (rest.match(/^\d*/) ?? [''])[0];
    try {
      const arr = JSON.parse(rest.slice(id.length));
      if (Array.isArray(arr) && typeof arr[0] === 'string') {
        return { kind: 'event', name: arr[0], args: arr.slice(1) };
      }
    } catch {
      /* not JSON */
    }
  }
  return null;
}

export function createMiosSocket(opts: {
  path: string; // e.g. /api/mios/ai/socket.io/
  headers: () => Record<string, string>;
  fetch: SocketFetch;
  timeout?: (ms: number) => AbortSignal | undefined;
}): MiosSocket {
  const handlers: Record<string, ((...args: unknown[]) => void)[]> = {};
  let sid: string | null = null;
  let closed = true;
  let connected = false;
  let ended = false;
  let info: { pingInterval?: number; pingTimeout?: number } = {};
  let outQ: string[] = [];
  let posting = false;
  let generation = 0;

  const fire = (name: string, ...args: unknown[]) => {
    for (const fn of handlers[name] ?? []) {
      try {
        fn(...args);
      } catch (e) {
        console.error(e);
      }
    }
  };
  const url = () =>
    opts.path +
    '?EIO=4&transport=polling' +
    (sid ? '&sid=' + encodeURIComponent(sid) : '') +
    '&t=' +
    Date.now().toString(36) +
    Math.random().toString(36).slice(2);

  async function req(method: 'GET' | 'POST', body?: string) {
    const headers: Record<string, string> = { ...opts.headers() };
    const init: Parameters<SocketFetch>[1] = { method, headers };
    if (body !== undefined) {
      init.body = body;
      headers['Content-Type'] = 'text/plain;charset=UTF-8';
    }
    if (method === 'GET' && info.pingInterval && opts.timeout) {
      init.signal = opts.timeout(info.pingInterval + (info.pingTimeout ?? 20000));
    }
    const res = await opts.fetch(url(), init);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.text();
  }

  async function flush() {
    if (posting || !sid || !outQ.length) return;
    posting = true;
    // at most 12 packets per POST (engineio refuses large batches)
    const body = outQ.splice(0, 12).join('\x1e');
    try {
      await req('POST', body);
    } catch (e) {
      fail(e);
    }
    posting = false;
    if (outQ.length) void flush();
  }
  const send = (pkt: string) => {
    outQ.push(pkt);
    void flush();
  };

  function onPacket(p: string) {
    if (!p) return;
    const t = p[0];
    if (t === '2') send('3');
    else if (t === '1') fail('transport close');
    else if (t === '4') {
      const ev = decodeSio(p.slice(1));
      if (!ev) return;
      if (ev.kind === 'connect') {
        connected = true;
        fire('connect');
      } else if (ev.kind === 'disconnect') fail('io server disconnect');
      else if (ev.kind === 'error') {
        fire('connect_error', ev.data);
        fail('connect_error');
      } else fire(ev.name, ...ev.args);
    }
  }

  function fail(reason: unknown) {
    if (closed) return;
    closed = true;
    const was = connected;
    connected = false;
    sid = null;
    outQ = [];
    generation++;
    if (was || reason !== 'connect_error') {
      fire('disconnect', String((reason as Error)?.message ?? reason));
    }
  }

  async function poll(gen: number) {
    while (!closed && gen === generation) {
      let txt: string;
      try {
        txt = await req('GET');
      } catch (e) {
        if (gen === generation) fail(e);
        return;
      }
      if (gen !== generation) return;
      txt.split('\x1e').forEach(onPacket);
    }
  }

  async function start() {
    if (ended) return;
    closed = false;
    sid = null;
    info = {};
    const gen = ++generation;
    try {
      const parts = (await req('GET')).split('\x1e');
      if (gen !== generation) return;
      if (parts[0][0] !== '0') throw new Error('bad handshake');
      info = JSON.parse(parts[0].slice(1));
      sid = (info as { sid?: string }).sid ?? null;
      parts.slice(1).forEach(onPacket);
      send('40');
      void poll(gen);
    } catch (e) {
      fail(e);
    }
  }

  return {
    open() {
      if (closed && !ended) void start();
    },
    close() {
      if (sid) send('41');
      ended = true;
      fail('closed');
    },
    on(name, fn) {
      (handlers[name] = handlers[name] ?? []).push(fn);
      return () => {
        handlers[name] = (handlers[name] ?? []).filter((f) => f !== fn);
      };
    },
    emit(name, ...args) {
      if (connected) send(encodeEvent(name, args));
    },
    // Text for one event, merged with the same event still queued: a burst of keys leaves as ONE
    // packet, in order (the server runs each packet of a batch on its own thread).
    emitText(name, text) {
      if (!connected) return;
      const last = outQ.length ? outQ[outQ.length - 1] : '';
      const head = encodeEvent(name, ['']).slice(0, -2);
      if (last.startsWith(head)) {
        try {
          const a = JSON.parse(last.slice(2));
          outQ[outQ.length - 1] = encodeEvent(name, [a[1] + text]);
          return;
        } catch {
          /* fall through */
        }
      }
      send(encodeEvent(name, [text]));
    },
    get connected() {
      return connected;
    },
    goodbye() {
      return sid ? { url: url(), body: '41\x1e1' } : null;
    }
  };
}

// ---------------------------------------------------------------- the conversation

export type AiOwner = 'human' | 'agent';
export type AiPhase = 'idle' | 'agent' | 'paused' | 'disconnected';
export type AiRunStatus = 'working' | 'observing' | 'awaiting_operator' | 'paused' | 'done' | 'failed';
export type AiStepState = 'run' | 'ok' | 'warn';
export type AiStep = { label: string; state: AiStepState; detail?: string };
// an MCP tool the agent used (Operate): name, arguments, outcome and result text
export type AiToolUse = {
  name: string;
  args: string;
  state: 'ok' | 'waiting' | 'running' | 'refused' | 'failed';
  result: string;
};

export type AiItem =
  | { id: number; kind: 'user'; text: string }
  | { id: number; kind: 'note'; text: string; tone: 'info' | 'warn' | 'error' }
  | {
      id: number;
      kind: 'run';
      status: AiRunStatus;
      steps: AiStep[];
      thoughts: string[];
      // the model's own reasoning (newest round) and the tools it used
      thinking?: string;
      tools?: AiToolUse[];
      question: string | null;
      answer: string;
      finished: boolean;
    }
  | {
      id: number;
      kind: 'ask';
      model: string;
      reasoning: string;
      steps: AiStep[];
      // MCP tools this turn used, and the call waiting for the operator's Run / Always / Deny
      tools?: AiToolUse[];
      confirm?: { id: string; call: string } | null;
      answer: string;
      finished: boolean;
      failed: boolean;
      startedAt: number;
      endedAt: number | null;
    };

export type AiState = {
  items: AiItem[];
  phase: AiPhase;
  owner: AiOwner;
  running: boolean;
  waiting: boolean;
  round: number | null;
  maxRounds: number | null;
  // the tool call waiting for the operator (Resume runs it once), or null
  confirm: string | null;
  log: string[];
  nextId: number;
};

export const initialAiState: AiState = {
  items: [],
  phase: 'idle',
  owner: 'human',
  running: false,
  waiting: false,
  round: null,
  maxRounds: null,
  confirm: null,
  log: [],
  nextId: 1
};

export type AiEvent =
  | { type: 'user'; text: string }
  | { type: 'run-start' }
  | { type: 'run-refused'; message: string }
  | { type: 'task_update'; data: unknown }
  | { type: 'activity'; data: unknown }
  | { type: 'handoff'; data: unknown }
  | { type: 'status'; data: unknown }
  | { type: 'paused' }
  | { type: 'resumed'; text: string }
  | { type: 'note'; text: string; tone?: 'info' | 'warn' | 'error' }
  | { type: 'socket'; connected: boolean }
  | { type: 'reset' }
  | { type: 'ask-start'; text: string; at: number }
  | { type: 'ask'; ev: unknown }
  | { type: 'ask-end'; failed: boolean; at: number }
  | { type: 'ask-resume'; id: string; answer: string };

const LIMIT_TEXT = 12000;
// A model's thinking and answer are shown whole: a cap that keeps the head made long local thinking just stop.
const LIMIT_THOUGHT = 400000;
const LIMIT_LINE = 400;
const MAX_ITEMS = 200;
const MAX_LOG = 300;

// Control characters out (the page renders text, never markup), and a length cap.
export function cleanText(value: unknown, limit: number) {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return Array.from(value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/gu, ''))
    .slice(0, limit)
    .join('');
}

const ACTIONS: Record<string, string> = {
  mouse: 'Pointer',
  drag: 'Drag',
  keyboard: 'Keyboard',
  typestr: 'Text input',
  backspace: 'Backspace',
  sleep: 'Wait',
  unknown: 'Unrecognized action'
};

function lastRunIndex(items: AiItem[]) {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === 'run') return it.finished ? -1 : i;
  }
  return -1;
}

function lastAskIndex(items: AiItem[]) {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === 'ask') return it.finished ? -1 : i;
  }
  return -1;
}

type NewItem = AiItem extends infer T ? (T extends AiItem ? Omit<T, 'id'> : never) : never;

function push(state: AiState, item: NewItem): AiState {
  const items = [...state.items, { ...item, id: state.nextId } as AiItem].slice(-MAX_ITEMS);
  return { ...state, items, nextId: state.nextId + 1 };
}

function replaceAt(state: AiState, index: number, item: AiItem): AiState {
  const items = state.items.slice();
  items[index] = item;
  return { ...state, items };
}

// steps with one more, the newest 40 kept
function addStep(steps: AiStep[], step: AiStep): AiStep[] {
  return [...steps, step].slice(-40);
}

function closeSteps(steps: AiStep[], state: AiStepState): AiStep[] {
  return steps.map((s) => (s.state === 'run' ? { ...s, state } : s));
}

// The engine's step result (cua_engine.step() as emitted in task_update) applied to the open run.
function applyTaskUpdate(state: AiState, raw: unknown): AiState {
  if (!raw || typeof raw !== 'object') return state;
  const data = raw as Record<string, unknown>;
  const status = data.status;
  if (typeof status !== 'string') return state;

  let next = state;
  if (typeof data.log === 'string' && data.log) {
    next = { ...next, log: [...next.log, cleanText(data.log, LIMIT_TEXT)].slice(-MAX_LOG) };
  }

  const outcome = status === 'done' || status === 'error';
  const waiting = status === 'paused' || status === 'waiting_for_user';
  next = {
    ...next,
    // each step carries the engine's round (AI Mode 4.9.4+), so the header counts up during the run
    round: typeof data.current_round === 'number' ? data.current_round : next.round,
    maxRounds: typeof data.max_rounds === 'number' ? data.max_rounds : next.maxRounds,
    phase: outcome ? 'idle' : waiting ? 'paused' : status === 'running' ? 'agent' : next.phase,
    owner: status === 'waiting_for_user' || outcome ? 'human' : next.owner,
    waiting,
    running: outcome ? false : next.running,
    // the engine repeats 'paused' every second while it waits: that keeps the waiting call
    confirm:
      status === 'waiting_for_user' && typeof data.confirm === 'string' && data.confirm
        ? cleanText(data.confirm, LIMIT_LINE)
        : status === 'paused' || status === 'waiting_for_user'
          ? next.confirm
          : null
  };

  let at = lastRunIndex(next.items);
  if (at < 0 && !outcome) {
    // a task_update with no run open (the page joined a running task): open one
    next = push(next, {
      kind: 'run',
      status: 'working',
      steps: [],
      thoughts: [],
      question: null,
      answer: '',
      finished: false
    });
    at = next.items.length - 1;
  }
  if (at < 0) return next;
  const run = next.items[at];
  if (run.kind !== 'run') return next;

  const comments = Array.isArray(data.llm_thoughts)
    ? data.llm_thoughts
        .map((s) => cleanText(s, LIMIT_LINE).trim())
        .filter(Boolean)
        .slice(0, 8)
    : [];
  const thoughts = [...run.thoughts];
  for (const c of comments) if (!thoughts.includes(c)) thoughts.push(c);

  let steps = run.steps;
  if (typeof data.executed_command === 'string' && data.executed_command.trim()) {
    const label = cleanText(data.executed_command, LIMIT_LINE).trim().replace(/\n/g, ' · ');
    const failed = typeof data.error_message === 'string' && data.error_message !== '';
    steps = addStep(closeSteps(steps, 'ok'), {
      label,
      state: failed ? 'warn' : 'ok',
      detail: failed ? cleanText(data.error_message, LIMIT_LINE) : undefined
    });
  } else if (typeof data.error_message === 'string' && data.error_message) {
    steps = addStep(closeSteps(steps, 'ok'), { label: cleanText(data.error_message, LIMIT_LINE), state: 'warn' });
  }

  const code: AiRunStatus =
    status === 'done'
      ? 'done'
      : status === 'error'
        ? 'failed'
        : status === 'waiting_for_user'
          ? 'awaiting_operator'
          : status === 'paused'
            ? 'paused'
            : 'working';

  const question =
    status === 'waiting_for_user' && typeof data.notify_input === 'string'
      ? cleanText(data.notify_input, LIMIT_LINE)
      : run.question;

  let answer = run.answer;
  if (status === 'done' && comments.length) answer = cleanText(comments.join('\n'), LIMIT_TEXT);
  if (status === 'error' && typeof data.log === 'string') {
    // the last line of the engine's log says why
    const why = data.log.trim().split('\n').pop() ?? '';
    answer = cleanText(why, LIMIT_LINE);
  }

  const thinking = typeof data.thinking === 'string' && data.thinking.trim() ? cleanText(data.thinking, LIMIT_THOUGHT) : run.thinking;
  const used = Array.isArray(data.tool_uses) ? data.tool_uses.map(toolUse).filter((u): u is AiToolUse => u !== null) : [];

  return replaceAt(next, at, {
    ...run,
    status: code,
    thinking,
    tools: used.length ? [...(run.tools ?? []), ...used].slice(-40) : run.tools,
    thoughts: thoughts.slice(-24),
    steps: (outcome ? closeSteps(steps, status === 'done' ? 'ok' : 'warn') : steps).slice(-40),
    question,
    answer,
    finished: outcome
  });
}

const TOOL_STATES = ['ok', 'waiting', 'running', 'refused', 'failed'];

// the Ask turn whose tool call waits for the operator, if any
export function waitingAsk(state: AiState): { id: string; call: string } | null {
  for (let i = state.items.length - 1; i >= 0; i--) {
    const it = state.items[i];
    if (it.kind === 'ask' && it.confirm) return it.confirm;
  }
  return null;
}

function toolUse(raw: unknown): AiToolUse | null {
  if (!raw || typeof raw !== 'object') return null;
  const u = raw as Record<string, unknown>;
  if (typeof u.name !== 'string' || !u.name) return null;
  return {
    name: cleanText(u.name, 120),
    args: typeof u.args === 'string' ? cleanText(u.args, LIMIT_LINE) : '',
    state: TOOL_STATES.includes(u.state as string) ? (u.state as AiToolUse['state']) : 'ok',
    result: typeof u.result === 'string' ? cleanText(u.result, LIMIT_TEXT) : ''
  };
}

function applyActivity(state: AiState, raw: unknown): AiState {
  if (!raw || typeof raw !== 'object') return state;
  const ev = raw as Record<string, unknown>;
  const at = lastRunIndex(state.items);
  if (at < 0) return state;
  const run = state.items[at];
  if (run.kind !== 'run') return state;

  let next: AiState = { ...state, phase: 'agent' };
  if (ev.action === 'model' && ev.state === 'started') {
    return replaceAt(next, at, {
      ...run,
      status: 'observing',
      steps: addStep(closeSteps(run.steps, 'ok'), { label: 'Reviewing the desktop', state: 'run' })
    });
  }
  const name = typeof ev.action === 'string' && ACTIONS[ev.action] ? ACTIONS[ev.action] : null;
  if (!name || (ev.state !== 'succeeded' && ev.state !== 'failed')) return next;
  const ok = ev.state === 'succeeded';
  next = replaceAt(next, at, {
    ...run,
    status: 'working',
    steps: addStep(closeSteps(run.steps, 'ok'), { label: name, state: ok ? 'ok' : 'warn', detail: ok ? undefined : 'failed' })
  });
  return next;
}

function applyHandoff(state: AiState, raw: unknown): AiState {
  if (!raw || typeof raw !== 'object') return state;
  const d = raw as Record<string, unknown>;
  const owner = d.owner === 'agent' || d.owner === 'human' ? d.owner : state.owner;
  const running = typeof d.task_running === 'boolean' ? d.task_running : state.running;
  const paused = d.paused === true || d.waiting_for_user === true;
  return {
    ...state,
    owner,
    running,
    waiting: running && paused,
    phase: running ? (paused ? 'paused' : 'agent') : state.phase === 'disconnected' ? 'disconnected' : 'idle'
  };
}

// GET /get_status after a (re)connect: reattach to a task that survived.
function applyStatus(state: AiState, raw: unknown): AiState {
  if (!raw || typeof raw !== 'object') return state;
  const d = raw as Record<string, unknown>;
  const eng = (d.engine && typeof d.engine === 'object' ? d.engine : {}) as Record<string, unknown>;
  const owner = d.owner === 'agent' || d.owner === 'human' ? d.owner : state.owner;
  const running = d.status === 'running' || d.task_running === true;
  const paused = d.paused === true || d.waiting_for_user === true || eng.is_paused === true;
  let next: AiState = {
    ...state,
    owner,
    running,
    waiting: running && paused,
    phase: running ? (paused ? 'paused' : 'agent') : 'idle',
    round: typeof eng.current_round === 'number' ? eng.current_round : state.round,
    maxRounds: typeof eng.max_rounds === 'number' ? eng.max_rounds : state.maxRounds,
    confirm:
      typeof eng.confirm === 'string' && eng.confirm
        ? cleanText(eng.confirm, LIMIT_LINE)
        : 'confirm' in eng || !running
          ? null
          : state.confirm
  };
  if (running && lastRunIndex(next.items) < 0) {
    next = push(next, {
      kind: 'run',
      status: paused ? (d.waiting_for_user === true ? 'awaiting_operator' : 'paused') : 'working',
      steps: [],
      thoughts: ['Reattached to the running task.'],
      question: null,
      answer: '',
      finished: false
    });
  }
  return next;
}

// One NDJSON event of /mios/ask_stream applied to the open Ask turn.
function applyAsk(state: AiState, raw: unknown): AiState {
  const at = lastAskIndex(state.items);
  if (at < 0 || !raw || typeof raw !== 'object') return state;
  const turn = state.items[at];
  if (turn.kind !== 'ask') return state;
  const ev = raw as Record<string, unknown>;
  switch (ev.t) {
    case 'start':
      return replaceAt(state, at, { ...turn, model: cleanText(ev.model, 120) });
    case 'reasoning':
      return replaceAt(state, at, {
        ...turn,
        reasoning: cleanText(turn.reasoning + cleanText(ev.text, LIMIT_TEXT), LIMIT_THOUGHT)
      });
    case 'status': {
      const label = cleanText([ev.emoji, ev.label || ev.detail].filter(Boolean).join(' ').trim(), LIMIT_LINE);
      // MiOS AI's own server-side tools (agent-pipe's tool / tool_done statuses) go to the Tools banner
      const tools = turn.tools ?? [];
      const open = tools.length && tools[tools.length - 1].state === 'running' ? tools.length - 1 : -1;
      if (ev.emoji === '\u{1F6E0}\u{FE0F}' || ev.emoji === '\u{1F6E0}') {
        const name = cleanText(ev.detail || ev.label, 120) || 'tool';
        return replaceAt(state, at, { ...turn, tools: [...tools, { name, args: '', state: 'running' as const, result: '' }].slice(-40) });
      }
      if (open >= 0 && ev.done && (ev.emoji === '\u2705' || ev.emoji === '\u{1F605}')) {
        const done = tools.slice();
        done[open] = { ...done[open], state: ev.emoji === '\u2705' ? 'ok' : 'failed', result: cleanText(ev.detail, LIMIT_LINE) };
        return replaceAt(state, at, { ...turn, tools: done });
      }
      if (!ev.done) {
        return label ? replaceAt(state, at, { ...turn, steps: addStep(turn.steps, { label, state: 'run' }) }) : state;
      }
      const warn = ev.state === 'error' || /warn|fail|error/i.test(label);
      const steps = turn.steps.slice();
      for (let i = steps.length - 1; i >= 0; i--) {
        if (steps[i].state === 'run') {
          steps[i] = { ...steps[i], state: warn ? 'warn' : 'ok' };
          return replaceAt(state, at, { ...turn, steps });
        }
      }
      return label
        ? replaceAt(state, at, { ...turn, steps: addStep(steps, { label, state: warn ? 'warn' : 'ok' }) })
        : state;
    }
    case 'tool': {
      const u = toolUse(ev);
      return u ? replaceAt(state, at, { ...turn, tools: [...(turn.tools ?? []), u].slice(-40) }) : state;
    }
    case 'confirm': {
      const id = typeof ev.id === 'string' ? ev.id : '';
      return id ? replaceAt(state, at, { ...turn, confirm: { id, call: cleanText(ev.call, LIMIT_LINE) } }) : state;
    }
    case 'tool_call': {
      const name = cleanText(ev.name, 80);
      if (!name) return state;
      return replaceAt(state, at, {
        ...turn,
        steps: addStep(turn.steps, { label: 'Tool: ' + name, state: 'run', detail: cleanText(ev.args, LIMIT_LINE) })
      });
    }
    case 'content':
      return replaceAt(state, at, {
        ...turn,
        steps: closeSteps(turn.steps, 'ok'),
        answer: cleanText(turn.answer + cleanText(ev.text, LIMIT_TEXT), LIMIT_THOUGHT)
      });
    case 'error':
      return replaceAt(state, at, {
        ...turn,
        failed: true,
        steps: addStep(closeSteps(turn.steps, 'warn'), { label: cleanText(ev.text, LIMIT_LINE) || 'error', state: 'warn' })
      });
    default:
      return state;
  }
}

export function reduceAi(state: AiState, event: AiEvent): AiState {
  switch (event.type) {
    case 'user': {
      const text = cleanText(event.text, LIMIT_TEXT).trim();
      return text ? push(state, { kind: 'user', text }) : state;
    }
    case 'run-start':
      return push(
        { ...state, running: true, waiting: false, phase: 'agent', owner: 'agent' },
        { kind: 'run', status: 'working', steps: [], thoughts: [], question: null, answer: '', finished: false }
      );
    case 'run-refused': {
      const at = lastRunIndex(state.items);
      let next: AiState = { ...state, running: false, waiting: false, phase: 'idle', owner: 'human' };
      if (at >= 0) {
        const run = next.items[at];
        if (run.kind === 'run') {
          next = replaceAt(next, at, { ...run, status: 'failed', finished: true, answer: cleanText(event.message, LIMIT_LINE) });
        }
      }
      return next;
    }
    case 'task_update':
      return applyTaskUpdate(state, event.data);
    case 'activity':
      return applyActivity(state, event.data);
    case 'handoff':
      return applyHandoff(state, event.data);
    case 'status':
      return applyStatus(state, event.data);
    case 'paused': {
      const at = lastRunIndex(state.items);
      const next: AiState = { ...state, phase: 'paused', owner: 'human', waiting: true };
      const run = at >= 0 ? next.items[at] : null;
      return run && run.kind === 'run' ? replaceAt(next, at, { ...run, status: 'paused' }) : next;
    }
    case 'resumed': {
      let next: AiState = { ...state, phase: 'agent', owner: 'agent', waiting: false, confirm: null };
      const text = cleanText(event.text, LIMIT_TEXT).trim();
      if (text) next = push(next, { kind: 'user', text });
      const at = lastRunIndex(next.items);
      const run = at >= 0 ? next.items[at] : null;
      return run && run.kind === 'run' ? replaceAt(next, at, { ...run, status: 'working', question: null }) : next;
    }
    case 'note': {
      const text = cleanText(event.text, LIMIT_LINE).trim();
      return text ? push(state, { kind: 'note', text, tone: event.tone ?? 'info' }) : state;
    }
    case 'socket':
      return event.connected
        ? { ...state, phase: state.phase === 'disconnected' ? 'idle' : state.phase }
        : { ...state, phase: 'disconnected' };
    case 'reset':
      return { ...initialAiState, nextId: state.nextId };
    case 'ask-start':
      return push(push(state, { kind: 'user', text: cleanText(event.text, LIMIT_TEXT) }), {
        kind: 'ask',
        model: '',
        reasoning: '',
        steps: [],
        answer: '',
        finished: false,
        failed: false,
        startedAt: event.at,
        endedAt: null
      });
    case 'ask':
      return applyAsk(state, event.ev);
    case 'ask-resume': {
      const at = state.items.findIndex((it) => it.kind === 'ask' && it.confirm?.id === event.id);
      if (at < 0) return state;
      const turn = state.items[at];
      if (turn.kind !== 'ask') return state;
      return replaceAt(state, at, { ...turn, confirm: null });
    }
    case 'ask-end': {
      const at = lastAskIndex(state.items);
      if (at < 0) return state;
      const turn = state.items[at];
      if (turn.kind !== 'ask') return state;
      const failed = event.failed || turn.failed;
      if (turn.confirm && !failed) return state; // waiting for the operator: the turn goes on after Run / Deny
      return replaceAt(state, at, {
        ...turn,
        failed,
        finished: true,
        endedAt: event.at,
        steps: closeSteps(turn.steps, failed ? 'warn' : 'ok')
      });
    }
    default:
      return state;
  }
}

// NDJSON body text -> events, keeping the unfinished tail for the next chunk.
export function splitNdjson(buffer: string): { events: unknown[]; rest: string } {
  const events: unknown[] = [];
  let rest = buffer;
  let nl: number;
  while ((nl = rest.indexOf('\n')) >= 0) {
    const line = rest.slice(0, nl).trim();
    rest = rest.slice(nl + 1);
    if (!line) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      /* a broken line is skipped */
    }
  }
  return { events, rest };
}

// The primary button of the composer: what pressing it (or Enter) does now.
export type AiAction = 'start' | 'pause' | 'answer' | 'ask' | 'none';

export function composerAction(state: AiState, mode: 'operate' | 'ask', text: string, asking: boolean): AiAction {
  if (asking) return mode === 'ask' && !state.running && text.trim() ? 'ask' : 'none';
  if (state.running) {
    if (state.waiting) return text.trim() || state.confirm ? 'answer' : 'none';
    return 'pause';
  }
  if (!text.trim()) return 'none';
  return mode === 'ask' ? 'ask' : 'start';
}

// ---- MiOS access modes, effort and /commands ------------------------------
export type AiAccess = 'ask' | 'smart' | 'full';
export type AiEffort = 'low' | 'medium' | 'high' | 'max';
export const AI_ACCESS: AiAccess[] = ['ask', 'smart', 'full'];
export const AI_EFFORT: AiEffort[] = ['low', 'medium', 'high', 'max'];

export type SlashCommand =
  | { kind: 'access'; access: AiAccess }
  | { kind: 'effort'; effort: AiEffort }
  | { kind: 'run' }
  | { kind: 'always' }
  | { kind: 'deny'; text: string }
  | { kind: 'pause' }
  | { kind: 'tools'; word: string }
  | { kind: 'help' }
  | { kind: 'agent'; command: string }
  | { kind: 'bad'; message: string };

// Composer text that starts with "/" is a command. AI Mode's own commands
// change access, effort and the waiting tool call; any other /command (a MiOS
// goal, loop, task, skill ...) goes to the agent, which runs it with MiOS tools.
export function parseSlash(text: string): SlashCommand | null {
  const t = text.trim();
  if (!t.startsWith('/') || t.startsWith('//')) return null;
  const [head, ...rest] = t.slice(1).split(/\s+/);
  const cmd = head.toLowerCase();
  const arg = rest.join(' ').trim();
  if (!cmd) return { kind: 'help' };
  if ((AI_ACCESS as string[]).includes(cmd)) return { kind: 'access', access: cmd as AiAccess };
  switch (cmd) {
    case 'access': {
      const a = arg.toLowerCase();
      return (AI_ACCESS as string[]).includes(a)
        ? { kind: 'access', access: a as AiAccess }
        : { kind: 'bad', message: 'Use /access ask, /access smart or /access full.' };
    }
    case 'effort': {
      const e = arg.toLowerCase();
      return (AI_EFFORT as string[]).includes(e)
        ? { kind: 'effort', effort: e as AiEffort }
        : { kind: 'bad', message: 'Use /effort low, medium, high or max.' };
    }
    case 'run':
    case 'yes':
    case 'allow':
      return { kind: 'run' };
    case 'always':
      return { kind: 'always' };
    case 'deny':
    case 'no':
      return { kind: 'deny', text: arg };
    case 'pause':
    case 'stop':
      return { kind: 'pause' };
    case 'tools':
      return { kind: 'tools', word: arg };
    case 'help':
    case '?':
      return { kind: 'help' };
    default:
      return { kind: 'agent', command: t };
  }
}

export const SLASH_HELP =
  'Commands: /ask, /smart, /full (who approves tool calls) · /effort low|medium|high|max (how long a task may run) · ' +
  '/run, /always, /deny [why] (the waiting tool call) · /pause · /tools [word] · ' +
  'any other /command (a MiOS goal, loop, task or skill) is run by the agent with MiOS tools.';

// The task an unknown /command becomes. MiOS-MCP has no goal/task/skill registry
// yet, so the common commands name the tools that carry them today.
const COMMAND_TOOLS: Record<string, string> = {
  task: 'mios.schedule (one-off)',
  loop: 'mios.schedule (recurring)',
  schedule: 'mios.schedule',
  goal: 'mios.delegate_subtask_to_peer_agent or mios.agent_route',
  delegate: 'mios.delegate_subtask_to_peer_agent',
  skill: 'mios.run_named_os_recipe or a mios.mios_recipe__<name> tool',
  recipe: 'mios.run_named_os_recipe or a mios.mios_recipe__<name> tool',
  remember: 'mios.remember',
  recall: 'mios.recall or mios.knowledge_search',
  agents: 'mios.mios_agent_list',
  workflow: 'mios.mios_tmux_nested_workflow'
};

export function agentCommandTask(command: string): string {
  const name = command.slice(1).split(/\s+/)[0].toLowerCase();
  const via = COMMAND_TOOLS[name];
  return via
    ? `Run the MiOS command ${command} with ${via}, then report the result.`
    : `Run the MiOS command ${command} using the MiOS tools (find it first: tools mios ${name}), then report the result.`;
}
