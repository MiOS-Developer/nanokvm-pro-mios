// The AI panel's client of MiOS AI Mode: the URL guard (never the app root, never a stream), the
// proxy session, the Socket.IO long-polling client against a scripted Engine.IO server, and the
// conversation reducer fed with engine payloads in the shapes cua_engine.step() / cua_webapp.py
// v4.1 emit (written from that source; no captured device transcript exists yet).
// Run: node --test tests/mios-ai.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  aiUrl,
  composerAction,
  createMiosSocket,
  decodeSio,
  initialAiState,
  parseAiSession,
  reduceAi,
  splitNdjson,
  type AiEvent,
  type AiState,
  type SocketFetch
} from '../src/lib/mios-ai.ts';

const run = (events: AiEvent[], from: AiState = initialAiState) => events.reduce(reduceAi, from);
const tick = () => new Promise((r) => setTimeout(r, 0));

test('aiUrl: the app root and any stream are refused, the routes pass', () => {
  for (const bad of ['/', '', '/?x=1', '/index.html', '/api/stream/mjpeg', '/stream', '/mios/stream?x', 'mjpeg']) {
    assert.throws(() => aiUrl(bad), /never/, bad);
  }
  assert.equal(aiUrl('/get_status'), '/api/mios/ai/get_status');
  assert.equal(aiUrl('mios/health'), '/api/mios/ai/mios/health');
  assert.equal(aiUrl('/mios/ask_stream'), '/api/mios/ai/mios/ask_stream');
});

test('parseAiSession: bare or enveloped, token names, a missing token under auth is no session', () => {
  assert.deepEqual(parseAiSession({ token: 't1', auth: true, ui: { title: 'X', terminal: { nodes: ['a', 3, 'b'] } } }), {
    token: 't1',
    auth: true,
    terminal: { nodes: ['a', 'b'] },
    title: 'X'
  });
  assert.equal(parseAiSession({ code: 0, data: { auth_token: 't2' } })?.token, 't2');
  assert.deepEqual(parseAiSession({ auth: false }), { token: null, auth: false, terminal: null, title: null });
  assert.equal(parseAiSession({ auth: true }), null);
  assert.equal(parseAiSession(null), null);
  assert.equal(parseAiSession({ token: 't', terminal: { nodes: [] } })?.terminal, null);
});

test('decodeSio: connect, events (with ack ids), other namespaces ignored', () => {
  assert.deepEqual(decodeSio('0{"sid":"x"}'), { kind: 'connect' });
  assert.deepEqual(decodeSio('2["task_update",{"status":"running"}]'), {
    kind: 'event',
    name: 'task_update',
    args: [{ status: 'running' }]
  });
  assert.deepEqual(decodeSio('212["a",1]'), { kind: 'event', name: 'a', args: [1] });
  assert.equal(decodeSio('2/admin,["a"]'), null);
  assert.deepEqual(decodeSio('2/,["a"]'), { kind: 'event', name: 'a', args: [] });
  assert.equal(decodeSio('2not json'), null);
});

// A scripted Engine.IO v4 polling server: handshake, then one GET answer per script entry.
function server(script: string[]) {
  const seen: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
  const posts: string[] = [];
  let polls = 0;
  let hang: (() => void) | null = null;
  const fetch: SocketFetch = async (url, init) => {
    seen.push({ url, method: init.method, headers: init.headers, body: init.body });
    if (init.method === 'POST') {
      posts.push(init.body ?? '');
      return { ok: true, status: 200, text: async () => 'ok' };
    }
    if (!url.includes('sid=')) {
      return { ok: true, status: 200, text: async () => '0{"sid":"s1","pingInterval":25000,"pingTimeout":20000}' };
    }
    const answer = script[polls++];
    if (answer === undefined) {
      await new Promise<void>((r) => (hang = r));
      return { ok: false, status: 400, text: async () => '' };
    }
    if (answer === 'HTTP 400') return { ok: false, status: 400, text: async () => '' };
    return { ok: true, status: 200, text: async () => answer };
  };
  return { fetch, seen, posts, release: () => hang?.() };
}

test('socket: handshake, connect, events, ping answered, the token on every request', async () => {
  const srv = server(['40{"sid":"n1"}', '2\x1e42["task_update",{"status":"running"}]\x1e42["mios_handoff",{"owner":"agent"}]']);
  const s = createMiosSocket({ path: '/api/mios/ai/socket.io/', headers: () => ({ 'X-Auth-Token': 'tok' }), fetch: srv.fetch });
  const got: unknown[] = [];
  let connects = 0;
  s.on('connect', () => connects++);
  s.on('task_update', (d) => got.push(['task', d]));
  s.on('mios_handoff', (d) => got.push(['handoff', d]));
  s.open();
  for (let i = 0; i < 20; i++) await tick();

  assert.equal(connects, 1);
  assert.equal(s.connected, true);
  assert.deepEqual(got, [
    ['task', { status: 'running' }],
    ['handoff', { owner: 'agent' }]
  ]);
  assert.ok(srv.posts.includes('40'), 'namespace connect sent');
  assert.ok(srv.posts.includes('3'), 'ping answered with pong');
  assert.ok(srv.seen.length >= 4);
  for (const r of srv.seen) {
    assert.equal(r.headers['X-Auth-Token'], 'tok');
    assert.ok(r.url.startsWith('/api/mios/ai/socket.io/?EIO=4&transport=polling'), r.url);
    assert.ok(!r.url.includes('mjpeg'));
  }
  assert.deepEqual(s.goodbye()?.body, '41\x1e1');
  s.close();
  srv.release();
});

test('socket: emitText merges a burst into one packet; nothing is sent before connect', async () => {
  const srv = server(['40{"sid":"n1"}']);
  const s = createMiosSocket({ path: '/sio/', headers: () => ({}), fetch: srv.fetch });
  s.emit('mios_term_open', { node: 0 });
  s.emitText('mios_term_in', 'x');
  assert.equal(srv.seen.length, 0);
  s.open();
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(s.connected, true);
  // a POST in flight: the next packets queue, and text for the same event merges
  s.emit('mios_term_open', { node: 1 });
  s.emitText('mios_term_in', 'l');
  s.emitText('mios_term_in', 's');
  s.emitText('mios_term_in', '\r');
  for (let i = 0; i < 10; i++) await tick();
  const all = srv.posts.join('\x1e').split('\x1e');
  assert.ok(all.includes('42["mios_term_open",{"node":1}]'));
  assert.ok(all.includes('42["mios_term_in","ls\\r"]'), all.join(' | '));
  assert.ok(!all.some((p) => p.includes('"node":0')), 'nothing from before the connect');
  s.close();
  srv.release();
});

test('socket: a failed poll disconnects once; a refused namespace is connect_error, not disconnect', async () => {
  const srv = server(['40{"sid":"n1"}', 'HTTP 400']);
  const s = createMiosSocket({ path: '/sio/', headers: () => ({}), fetch: srv.fetch });
  const seen: string[] = [];
  s.on('connect', () => seen.push('connect'));
  s.on('disconnect', () => seen.push('disconnect'));
  s.open();
  for (let i = 0; i < 20; i++) await tick();
  assert.deepEqual(seen, ['connect', 'disconnect']);
  assert.equal(s.connected, false);

  const refused = server(['44{"message":"not authorized"}']);
  const r = createMiosSocket({ path: '/sio/', headers: () => ({}), fetch: refused.fetch });
  const rs: unknown[] = [];
  r.on('connect_error', (d) => rs.push(['error', d]));
  r.on('disconnect', () => rs.push('disconnect'));
  r.open();
  for (let i = 0; i < 20; i++) await tick();
  assert.deepEqual(rs, [['error', { message: 'not authorized' }]]);
});

test('reducer: an Operate run from start to the operator question to done', () => {
  let s = run([{ type: 'user', text: 'Check whether sshd runs' }, { type: 'run-start' }]);
  assert.equal(s.running, true);
  assert.equal(s.owner, 'agent');
  assert.equal(s.phase, 'agent');

  s = run(
    [
      { type: 'activity', data: { action: 'model', state: 'started' } },
      {
        type: 'task_update',
        data: {
          status: 'running',
          screenshot_base64: 'AAAA',
          llm_thoughts: ['A terminal is open.', 'I will click into it.'],
          executed_command: 'mouse 1390 400 1',
          log: '=== Round 0\nExecuted: mouse 1390 400 1 -> ok'
        }
      },
      { type: 'activity', data: { action: 'mouse', state: 'succeeded' } },
      {
        type: 'task_update',
        data: {
          status: 'running',
          llm_thoughts: ['Typing the query.'],
          executed_command: 'typestr systemctl status sshd\nkeyboard enter',
          error_message: 'Command excute error: keyboard timeout'
        }
      }
    ],
    s
  );
  const r1 = s.items[1];
  assert.equal(r1.kind, 'run');
  if (r1.kind !== 'run') return;
  assert.deepEqual(r1.thoughts, ['A terminal is open.', 'I will click into it.', 'Typing the query.']);
  assert.deepEqual(
    r1.steps.map((x) => [x.label, x.state]),
    [
      ['Reviewing the desktop', 'ok'],
      ['mouse 1390 400 1', 'ok'],
      ['Pointer', 'ok'],
      ['typestr systemctl status sshd · keyboard enter', 'warn']
    ]
  );
  assert.equal(s.log.length, 1, 'only payloads with a log line are logged');

  s = reduceAi(s, {
    type: 'task_update',
    data: { status: 'waiting_for_user', llm_thoughts: ['sshd is active.'], notify_input: 'Enable it at boot?' }
  });
  const r2 = s.items[1];
  assert.ok(r2.kind === 'run' && r2.status === 'awaiting_operator' && r2.question === 'Enable it at boot?');
  assert.equal(s.phase, 'paused');
  assert.equal(s.owner, 'human');
  assert.equal(composerAction(s, 'operate', '', false), 'none');
  assert.equal(composerAction(s, 'operate', 'yes', false), 'answer');

  s = reduceAi(s, { type: 'resumed', text: 'yes' });
  assert.equal(s.items[2].kind, 'user');
  assert.equal(s.owner, 'agent');
  assert.equal(composerAction(s, 'operate', '', false), 'pause');

  s = reduceAi(s, { type: 'task_update', data: { status: 'done', llm_thoughts: ['sshd is enabled.'], log: 'Task Completed!' } });
  const r3 = s.items[1];
  assert.ok(r3.kind === 'run' && r3.finished && r3.status === 'done' && r3.answer === 'sshd is enabled.');
  assert.ok(r3.kind === 'run' && r3.steps.every((x) => x.state !== 'run'));
  assert.equal(s.running, false);
  assert.equal(s.phase, 'idle');
  // a finished run takes no more updates; a new update opens a new run (joined task)
  s = reduceAi(s, { type: 'task_update', data: { status: 'running', llm_thoughts: ['late'] } });
  assert.equal(s.items.length, 4);
  assert.equal(s.items[3].kind, 'run');
});

test('reducer: an engine error ends the run with the reason; a refused start says why', () => {
  let s = run([{ type: 'run-start' }, { type: 'task_update', data: { status: 'error', log: 'Round 3\nLLM API Error: 502' } }]);
  const r = s.items[0];
  assert.ok(r.kind === 'run' && r.status === 'failed' && r.answer === 'LLM API Error: 502' && r.finished);
  assert.equal(s.running, false);

  s = run([{ type: 'run-start' }, { type: 'run-refused', message: 'Task is already running.' }]);
  const f = s.items[0];
  assert.ok(f.kind === 'run' && f.status === 'failed' && f.answer === 'Task is already running.');
  assert.equal(s.owner, 'human');
});

test('reducer: get_status reattaches to a running task; handoff and the socket move the phase', () => {
  let s = reduceAi(initialAiState, {
    type: 'status',
    data: {
      status: 'running',
      task_running: true,
      paused: true,
      waiting_for_user: true,
      engine: { current_round: 4, max_rounds: 20, is_paused: true },
      owner: 'human'
    }
  });
  assert.equal(s.items.length, 1);
  assert.ok(s.items[0].kind === 'run' && s.items[0].status === 'awaiting_operator');
  assert.equal(s.round, 4);
  assert.equal(s.maxRounds, 20);
  assert.equal(s.phase, 'paused');

  s = reduceAi(s, { type: 'handoff', data: { owner: 'agent', task_running: true, paused: false } });
  assert.equal(s.owner, 'agent');
  assert.equal(s.phase, 'agent');
  s = reduceAi(s, { type: 'socket', connected: false });
  assert.equal(s.phase, 'disconnected');
  s = reduceAi(s, { type: 'socket', connected: true });
  assert.equal(s.phase, 'idle');
  // junk payloads change nothing
  for (const junk of [null, 'x', 5, { status: 7 }]) {
    assert.equal(reduceAi(s, { type: 'task_update', data: junk }), s);
    assert.equal(reduceAi(s, { type: 'handoff', data: junk === null ? null : 'x' }), s);
  }
});

test('reducer: an Ask turn streams status, reasoning, tool calls and the answer', () => {
  let s = run([{ type: 'ask-start', text: 'Why is the BIOS black?', at: 1000 }]);
  for (const ev of [
    { t: 'start', model: 'MiOS AI' },
    { t: 'status', emoji: '🧭', label: 'Routing', done: false },
    { t: 'reasoning', text: 'The firmware ' },
    { t: 'reasoning', text: 'reads the EDID once.' },
    { t: 'status', emoji: '🧭', label: 'Routing', done: true },
    { t: 'tool_call', index: 0, name: 'kvm.edid.current', args: '{}' },
    { t: 'content', text: 'Turn on capture assist.\n' },
    { t: 'content', text: 'OPERATE: Reboot and hold F2' },
    { t: 'ping' }
  ]) {
    s = reduceAi(s, { type: 'ask', ev });
  }
  s = reduceAi(s, { type: 'ask-end', failed: false, at: 4000 });
  const turn = s.items[1];
  assert.equal(s.items[0].kind, 'user');
  assert.ok(turn.kind === 'ask');
  if (turn.kind !== 'ask') return;
  assert.equal(turn.model, 'MiOS AI');
  assert.equal(turn.reasoning, 'The firmware reads the EDID once.');
  assert.deepEqual(
    turn.steps.map((x) => [x.label, x.state]),
    [
      ['🧭 Routing', 'ok'],
      ['Tool: kvm.edid.current', 'ok']
    ]
  );
  assert.equal(turn.answer, 'Turn on capture assist.\nOPERATE: Reboot and hold F2');
  assert.ok(turn.finished && !turn.failed && turn.endedAt === 4000);

  // an error marks the turn failed
  let e = run([{ type: 'ask-start', text: 'q', at: 0 }, { type: 'ask', ev: { t: 'error', text: 'MiOS AI unreachable' } }]);
  e = reduceAi(e, { type: 'ask-end', failed: false, at: 1 });
  const et = e.items[1];
  assert.ok(et.kind === 'ask' && et.failed && et.steps.at(-1)?.label === 'MiOS AI unreachable');
});

test('composerAction: what the primary button does', () => {
  const idle = initialAiState;
  assert.equal(composerAction(idle, 'operate', '', false), 'none');
  assert.equal(composerAction(idle, 'operate', '  ', false), 'none');
  assert.equal(composerAction(idle, 'operate', 'do it', false), 'start');
  assert.equal(composerAction(idle, 'ask', 'why', false), 'ask');
  assert.equal(composerAction(idle, 'ask', 'why', true), 'none');
  const busy = { ...idle, running: true };
  assert.equal(composerAction(busy, 'ask', 'x', false), 'pause');
});

test('text is cleaned: control characters out, long text capped', () => {
  const s = run([{ type: 'user', text: 'a\u0007b\u001bc\nd' }]);
  assert.ok(s.items[0].kind === 'user' && s.items[0].text === 'abc\nd');
  const long = run([{ type: 'user', text: 'x'.repeat(20000) }]);
  assert.ok(long.items[0].kind === 'user' && long.items[0].text.length === 12000);
  assert.equal(run([{ type: 'user', text: '\u0001\u0002' }]).items.length, 0);
});

test('splitNdjson keeps the unfinished tail and skips a broken line', () => {
  const a = splitNdjson('{"t":"start"}\n{"t":"con');
  assert.deepEqual(a.events, [{ t: 'start' }]);
  assert.equal(a.rest, '{"t":"con');
  const b = splitNdjson(a.rest + 'tent","text":"x"}\nnot json\n\n');
  assert.deepEqual(b.events, [{ t: 'content', text: 'x' }]);
  assert.equal(b.rest, '');
});
