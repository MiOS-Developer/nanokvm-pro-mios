import { useEffect, useSyncExternalStore } from 'react';

import {
  aiAuthHeaders,
  aiSessionRefusal,
  aiUrl,
  AI_BASE,
  AiAccess,
  AiEffort,
  AI_ACCESS,
  AI_EFFORT,
  AiEvent,
  AiOwner,
  AiSession,
  AiState,
  createMiosSocket,
  initialAiState,
  MiosSocket,
  parseAiSession,
  pickAiUi,
  reduceAi,
  splitNdjson,
  waitingAsk
} from '@/lib/mios-ai.ts';

// Auth: the proxy's GET /session says how this view reaches the app. bridged (the NanoKVM server
// authorizes every proxied request with its own key): no token at all, plain same-origin requests and
// a long-polling socket without headers. Otherwise the session's token rides as X-Auth-Token.
//
// The one AI Mode connection of the page. It lives as long as the desktop view, not the panel: the
// CUA app stops a running task and frees its single-user slot when its socket goes away, so closing
// the panel or switching its tab must not drop the socket.

export type AiConn = 'loading' | 'online' | 'offline' | 'busy';

export type TermState =
  | { state: 'off'; reason: string }
  | { state: 'connecting'; node: string }
  | { state: 'open'; node: string }
  | { state: 'closed'; reason: string };

export type AiSnapshot = {
  conn: AiConn;
  reason: string;
  session: AiSession | null;
  socket: boolean;
  endpoint: 'unknown' | 'ok' | 'down';
  asking: boolean;
  // questions typed while an answer is still streaming; asked in order
  queued: { text: string; withScreen: boolean }[];
  // tool-access mode and effort (GET/POST /mios/access); null until loaded
  access: { access: AiAccess; effort: AiEffort; maxRounds: number } | null;
  // AI Mode's Portal device login on svc:ai (GET /mios/signin): with it MiOS AI routes over every Blade and Node
  signin: { service: string; signedIn: boolean; number: string; answering: string } | null;
  ai: AiState;
  term: TermState;
};

const OFFLINE_RETRY_MS = 30_000;

let snap: AiSnapshot = {
  conn: 'loading',
  reason: '',
  session: null,
  socket: false,
  endpoint: 'unknown',
  asking: false,
  queued: [],
  access: null,
  signin: null,
  ai: initialAiState,
  term: { state: 'off', reason: '' }
};
const listeners = new Set<() => void>();
let users = 0;
let socket: MiosSocket | null = null;
let retryTimer: number | null = null;
let starting: Promise<void> | null = null;
const termListeners = new Set<(data: string) => void>();
let termId = -1;
let termNode = 0;

function set(patch: Partial<AiSnapshot>) {
  snap = { ...snap, ...patch };
  listeners.forEach((l) => l());
}

function dispatch(event: AiEvent) {
  set({ ai: reduceAi(snap.ai, event) });
}

function headers(extra?: Record<string, string>): Record<string, string> {
  return { Accept: 'application/json', ...extra, ...aiAuthHeaders(snap.session) };
}

class AiHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function isOfflineStatus(status: number) {
  return status === 404 || status === 502 || status === 503 || status === 504;
}

async function request(path: string, init: Parameters<typeof fetch>[1] = {}, retried = false): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(aiUrl(path), {
      credentials: 'same-origin',
      cache: 'no-store',
      ...init,
      headers: headers(init.headers as Record<string, string> | undefined)
    });
  } catch (e) {
    if (init.signal?.aborted) throw e; // stopped by the operator, not an outage
    goOffline('AI Mode did not answer (' + String((e as Error)?.message ?? e) + ').');
    throw e;
  }
  if (res.status === 403 && !retried) {
    // a stale token (the app restarted): take a new session once and try again
    await openSession();
    if (snap.conn === 'online') return request(path, init, true);
  }
  if (isOfflineStatus(res.status)) {
    goOffline(`AI Mode answered HTTP ${res.status}.`);
    throw new AiHttpError(res.status, 'AI Mode offline');
  }
  return res;
}

// One Ask stream (a new turn or a resumed one) into the newest Ask turn, then the next queued question.
let askAbort: AbortController | null = null;

async function streamAsk(body: Record<string, unknown>) {
  let failed = false;
  const abort = new AbortController();
  askAbort = abort;
  try {
    const res = await request('/mios/ask_stream', {
      signal: abort.signal,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok || !res.body) {
      let msg = `HTTP ${res.status}`;
      try {
        msg = ((await res.json()) as { message?: string }).message ?? msg;
      } catch {
        /* no body */
      }
      throw new Error(msg);
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const { events, rest } = splitNdjson(buf);
      buf = rest;
      for (const ev of events) {
        if ((ev as { t?: string }).t === 'error') failed = true;
        dispatch({ type: 'ask', ev });
      }
    }
  } catch (e) {
    failed = true;
    const text = abort.signal.aborted ? 'Stopped.' : 'MiOS AI: ' + String((e as Error)?.message ?? e);
    dispatch({ type: 'ask', ev: { t: 'error', text } });
  } finally {
    if (askAbort === abort) askAbort = null;
    dispatch({ type: 'ask-end', failed, at: Date.now() });
    set({ asking: false });
    if (!abort.signal.aborted) askNextQueued();
  }
}

// The next queued question, once nothing is asking or waiting and AI Mode answers. Offline keeps the
// queue: it runs when the session is back (a dropped connection never throws a question away).
function askNextQueued() {
  if (snap.asking || snap.conn !== 'online' || waitingAsk(snap.ai)) return;
  const [next, ...rest] = snap.queued;
  if (!next) return;
  set({ queued: rest });
  void miosAi.ask(next.text, next.withScreen);
}

function setSigninSnap(r: Record<string, unknown>) {
  if (typeof r.service !== 'string') return;
  set({
    signin: {
      service: r.service,
      signedIn: r.signed_in === true,
      number: typeof r.number === 'string' ? r.number : '',
      answering: typeof r.answering === 'string' ? r.answering : ''
    }
  });
}

let signinTimer: number | null = null;
function stopSigninPoll() {
  if (signinTimer !== null) window.clearInterval(signinTimer);
  signinTimer = null;
}

function setAccessSnap(r: Record<string, unknown>) {
  const access = r.access as AiAccess;
  const effort = r.effort as AiEffort;
  if (AI_ACCESS.includes(access) && AI_EFFORT.includes(effort)) {
    set({ access: { access, effort, maxRounds: Number(r.max_rounds) || 0 } });
  }
}

async function json(path: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await request(
    path,
    body === undefined
      ? { method: 'GET' }
      : { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }
  );
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    /* no body */
  }
  const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  if (!res.ok || obj.status === 'error') {
    throw new AiHttpError(res.status, typeof obj.message === 'string' ? obj.message : `HTTP ${res.status}`);
  }
  return obj;
}

function goOffline(reason: string, conn: AiConn = 'offline') {
  dropSocket();
  set({ conn, reason, socket: false, asking: false });
  dispatch({ type: 'socket', connected: false });
  scheduleRetry(conn);
}

function scheduleRetry(conn: AiConn) {
  if (retryTimer !== null || users === 0 || conn !== 'offline') return;
  retryTimer = window.setTimeout(() => {
    retryTimer = null;
    if (users > 0 && snap.conn === 'offline') void start();
  }, OFFLINE_RETRY_MS);
}

function dropSocket() {
  const s = socket;
  socket = null;
  s?.close();
}

async function openSession() {
  let res: Response;
  try {
    res = await fetch(`${AI_BASE}/session`, {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    });
  } catch (e) {
    goOffline('AI Mode did not answer (' + String((e as Error)?.message ?? e) + ').');
    return;
  }
  if (res.status === 403 || res.status === 409) {
    goOffline('AI Mode is open in another window. Close it there, or wait 20 seconds and retry.', 'busy');
    return;
  }
  if (!res.ok) {
    goOffline(`AI Mode answered HTTP ${res.status}.`);
    return;
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  let session: AiSession | null = parseAiSession(body);
  if (!session) {
    goOffline(aiSessionRefusal(body) ?? 'AI Mode gave no usable session.');
    return;
  }
  if (!session.terminal) session = await withAppUi(session);
  set({ session, conn: 'online', reason: '' });
  askNextQueued();
}

// The terminal nodes and title when the session carries none: the app's own GET /mios/ui (its
// `terminal` sits at the top level of that payload). Bridged or tokened like every other request;
// a failure leaves the session as it is (the Terminal tab then says "not configured").
async function withAppUi(session: AiSession): Promise<AiSession> {
  if (session.auth && !session.bridged && !session.token) return session;
  try {
    const res = await fetch(aiUrl('/mios/ui'), {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json', ...aiAuthHeaders(session) }
    });
    if (!res.ok) return session;
    const payload = (await res.json()) as unknown;
    const ui = pickAiUi(payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null);
    return { ...session, terminal: ui.terminal, title: session.title ?? ui.title };
  } catch {
    return session;
  }
}

function connectSocket() {
  dropSocket();
  const s = createMiosSocket({
    // long-polling only (a browser sets no headers on a websocket); bridged: no token header at all
    path: `${AI_BASE}/socket.io/`,
    headers: (): Record<string, string> => aiAuthHeaders(snap.session),
    fetch: (url, init) => fetch(url, { ...init, credentials: 'same-origin', cache: 'no-store' }),
    timeout: (ms) => (typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(ms) : undefined)
  });
  socket = s;
  s.on('connect', () => {
    set({ socket: true });
    dispatch({ type: 'socket', connected: true });
    void loadStatus();
    if (snap.term.state === 'connecting' || snap.term.state === 'open') termOpen(termNode);
  });
  s.on('disconnect', () => {
    if (socket !== s) return;
    set({ socket: false, term: snap.session?.terminal ? { state: 'closed', reason: 'disconnected' } : snap.term });
    dispatch({ type: 'socket', connected: false });
    // live updates come back on their own; a lost session is retaken by the next request (403)
    window.setTimeout(() => {
      if (socket === s && snap.conn === 'online') s.open();
    }, 3000);
  });
  s.on('connect_error', () => {
    dispatch({
      type: 'note',
      text: snap.session?.bridged
        ? 'Live updates refused: AI Mode did not accept the KVM server bridge.'
        : 'Live updates refused: this view is not the active AI Mode session.',
      tone: 'warn'
    });
  });
  s.on('task_update', (data) => dispatch({ type: 'task_update', data }));
  s.on('mios_agent_activity', (data) => dispatch({ type: 'activity', data }));
  s.on('mios_handoff', (data) => dispatch({ type: 'handoff', data }));
  s.on('mios_term_out', (d) => {
    const o = d as { id?: number; data?: unknown };
    if (o && o.id === termId && typeof o.data === 'string') termListeners.forEach((l) => l(o.data as string));
  });
  s.on('mios_term_state', (d) => {
    const o = (d ?? {}) as { state?: string; id?: number; node?: string; reason?: string; code?: number };
    if (o.state === 'open') {
      termId = typeof o.id === 'number' ? o.id : -1;
      set({ term: { state: 'open', node: o.node ?? '' } });
    } else if (o.state === 'closed') {
      if (o.id !== termId) return;
      set({ term: { state: 'closed', reason: o.code === 255 ? 'refused' : 'session ended' } });
    } else if (o.state === 'error') {
      set({ term: { state: 'closed', reason: String(o.reason ?? 'refused') } });
    }
  });
  s.open();
}

async function loadStatus() {
  try {
    dispatch({ type: 'status', data: await json('/get_status') });
  } catch {
    /* offline handled in request() */
  }
}

async function loadHealth() {
  try {
    const res = await fetch(aiUrl('/mios/health'), { cache: 'no-store', credentials: 'same-origin' });
    if (!res.ok) return;
    const h = (await res.json()) as { endpoint_reachable?: boolean };
    set({ endpoint: h.endpoint_reachable ? 'ok' : 'down' });
  } catch {
    /* the panel says offline from the session */
  }
}

function start(): Promise<void> {
  if (starting) return starting;
  starting = (async () => {
    set({ conn: 'loading', reason: '' });
    await openSession();
    // the last desktop view went away while the session was being taken: open no socket for nobody
    if (users === 0) {
      set({ conn: 'loading', socket: false });
      return;
    }
    if (snap.conn !== 'online') return;
    connectSocket();
    void loadHealth();
  })().finally(() => {
    starting = null;
  });
  return starting;
}

function onPageHide() {
  // tell the app at once that this page is gone, so its single-user slot frees
  const bye = socket?.goodbye();
  if (bye && navigator.sendBeacon) {
    navigator.sendBeacon(bye.url, new Blob([bye.body], { type: 'text/plain;charset=UTF-8' }));
  }
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

// ---------------------------------------------------------------- actions

function fail(prefix: string, e: unknown) {
  if (snap.conn !== 'online') return;
  dispatch({ type: 'note', text: `${prefix}: ${String((e as Error)?.message ?? e)}`, tone: 'error' });
}

export const miosAi = {
  async run(task: string) {
    const text = task.trim();
    if (!text || snap.ai.running) return;
    dispatch({ type: 'user', text });
    dispatch({ type: 'run-start' });
    try {
      await json('/start_task', { task_desc: text });
    } catch (e) {
      dispatch({ type: 'run-refused', message: String((e as Error)?.message ?? e) });
    }
  },
  async pause() {
    try {
      await json('/pause_task', {});
      dispatch({ type: 'paused' });
    } catch (e) {
      fail('Pause failed', e);
    }
  },
  async loadAccess() {
    try {
      setAccessSnap(await json('/mios/access'));
    } catch {
      /* older AI Mode: no access modes */
    }
  },
  async setAccess(change: { access?: AiAccess; effort?: AiEffort }) {
    try {
      setAccessSnap(await json('/mios/access', { ...(snap.access ?? {}), ...change }));
      const a = snap.access;
      if (a) dispatch({ type: 'note', text: `Access: ${a.access} · effort: ${a.effort} (up to ${a.maxRounds} rounds)`, tone: 'info' });
    } catch (e) {
      fail('Access change failed', e);
    }
  },
  async loadSignin() {
    try {
      setSigninSnap(await json('/mios/signin'));
    } catch {
      /* older AI Mode: no device sign-in */
    }
  },
  // Ask svc:ai for a device number, then look every 3 s until the operator entered it in the Portal (or it expired).
  async startSignin() {
    try {
      const r = await json('/mios/signin/start', {});
      const number = typeof r.number === 'string' ? r.number : '';
      if (snap.signin) set({ signin: { ...snap.signin, number } });
      stopSigninPoll();
      signinTimer = window.setInterval(async () => {
        try {
          const p = await json('/mios/signin/poll');
          if (p.state === 'waiting') return;
          stopSigninPoll();
          await miosAi.loadSignin();
          if (p.state === 'signed_in') dispatch({ type: 'note', text: 'Signed in to MiOS AI: every Blade and Node now serves AI Mode.', tone: 'info' });
          else dispatch({ type: 'note', text: 'The sign-in number expired. Start again.', tone: 'warn' });
        } catch {
          /* look again next tick */
        }
      }, 3000);
    } catch (e) {
      fail('MiOS AI sign-in failed', e);
    }
  },
  async signOut() {
    stopSigninPoll();
    try {
      await json('/mios/signin/logout', {});
    } finally {
      await miosAi.loadSignin();
    }
  },
  note(text: string, tone: 'info' | 'warn' | 'error' = 'info') {
    dispatch({ type: 'note', text, tone });
  },
  async resume(text: string) {
    try {
      await json('/resume_task', { user_input: text });
      dispatch({ type: 'resumed', text });
    } catch (e) {
      fail('Resume failed', e);
    }
  },
  async reset() {
    // Stop ends everything: the Ask answer still streaming and every queued question, then the agent.
    set({ queued: [] });
    askAbort?.abort();
    try {
      await json('/reset_task', {});
      dispatch({ type: 'reset' });
    } catch (e) {
      fail('Reset failed', e);
    }
  },
  async handoff(owner: AiOwner) {
    if (owner === snap.ai.owner) return;
    try {
      dispatch({ type: 'handoff', data: await json('/mios/handoff', { owner }) });
    } catch (e) {
      fail('Handoff failed', e);
    }
  },
  async ask(prompt: string, withScreen: boolean) {
    const text = prompt.trim();
    if (!text) return;
    if (snap.asking || waitingAsk(snap.ai)) {
      set({ queued: [...snap.queued, { text, withScreen }] });
      return;
    }
    const history = snap.ai.items
      .flatMap((it) =>
        it.kind === 'user'
          ? [{ role: 'user', content: it.text }]
          : it.kind === 'ask' && it.answer
            ? [{ role: 'assistant', content: it.answer }]
            : []
      )
      .slice(-12);
    set({ asking: true });
    dispatch({ type: 'ask-start', text, at: Date.now() });
    await streamAsk({ prompt: text, history, with_screen: withScreen });
  },
  // answer the Ask turn's waiting tool call: '' or 'yes' = Run once, 'always', or anything else = deny
  async askResume(id: string, answer: string) {
    if (snap.asking) return;
    set({ asking: true });
    dispatch({ type: 'ask-resume', id, answer });
    await streamAsk({ resume: id, answer });
  },
  // GET / POST /settings (the app's own settings; keys the SSOT sets come back in ssot_locked)
  getSettings() {
    return json('/settings');
  },
  saveSettings(body: Record<string, unknown>) {
    return json('/settings', body);
  },
  retry() {
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
    }
    void start();
  },

  // ---- the KVM terminal (mios_term.py), over the same socket
  termOpen(node: number, size?: { cols: number; rows: number }) {
    termOpen(node, size);
  },
  termInput(data: string) {
    if (snap.term.state === 'open') socket?.emitText('mios_term_in', data);
  },
  termResize(cols: number, rows: number) {
    if (snap.term.state === 'open') socket?.emit('mios_term_resize', { cols, rows });
  },
  termClose() {
    socket?.emit('mios_term_close');
    set({ term: { state: 'closed', reason: 'closed' } });
  },
  onTermData(fn: (data: string) => void) {
    termListeners.add(fn);
    return () => {
      termListeners.delete(fn);
    };
  }
};

function termOpen(node: number, size?: { cols: number; rows: number }) {
  const nodes = snap.session?.terminal?.nodes ?? [];
  if (!nodes.length) {
    set({ term: { state: 'off', reason: 'not configured' } });
    return;
  }
  if (!socket?.connected) {
    set({ term: { state: 'closed', reason: 'disconnected' } });
    return;
  }
  const n = Math.min(Math.max(0, node), nodes.length - 1);
  termNode = n;
  set({ term: { state: 'connecting', node: nodes[n] } });
  socket.emit('mios_term_open', { node: n, ...(size ?? {}) });
}

// Keeps the connection while a desktop view is mounted; the last one to go closes it.
export function useMiosAiConnection(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    users++;
    if (users === 1) {
      window.addEventListener('pagehide', onPageHide);
      void start();
    }
    return () => {
      users--;
      if (users === 0) {
        window.removeEventListener('pagehide', onPageHide);
        if (retryTimer !== null) {
          window.clearTimeout(retryTimer);
          retryTimer = null;
        }
        dropSocket();
        set({ conn: 'loading', socket: false });
      }
    };
  }, [enabled]);
}

export function useMiosAi(): AiSnapshot {
  return useSyncExternalStore(subscribe, () => snap);
}
