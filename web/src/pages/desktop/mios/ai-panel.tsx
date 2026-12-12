import { FormEvent, KeyboardEvent, ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import {
  ArrowDownIcon,
  CloudOffIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  SendIcon,
  SettingsIcon,
  SparklesIcon,
  XIcon
} from 'lucide-react';
import { useAtom } from 'jotai';
import { useTranslation } from 'react-i18next';

import { miosAiModeAtom, miosAiScreenAtom } from '@/jotai/layout.ts';

import { agentCommandTask, AI_ACCESS, AI_EFFORT, AiAccess, AiEffort, AiItem, AiStep, AiToolUse, composerAction, parseSlash, SLASH_HELP, waitingAsk } from '@/lib/mios-ai.ts';

import { miosAi, useMiosAi } from './ai-client.ts';


const Step = ({ step }: { step: AiStep }) => (
  <li className="mios-ai-step">
    <span className={clsx('mios-ind', step.state)} aria-hidden="true" />
    <span className="mios-ai-step-label">{step.label}</span>
    {step.detail && <span className="mios-ai-step-detail">{step.detail}</span>}
  </li>
);

const Item = ({ item, onOperate }: { item: AiItem; onOperate: (task: string) => void }) => {
  const { t } = useTranslation();

  if (item.kind === 'user') {
    return <div className="mios-bubble mios-bubble-user">{item.text}</div>;
  }

  if (item.kind === 'note') {
    return (
      <div className="mios-note" data-tone={item.tone === 'info' ? undefined : item.tone} role="status">
        {item.text}
      </div>
    );
  }

  if (item.kind === 'run') {
    const runLive = !item.finished && item.status !== 'paused';
    const lastStep = item.steps.length ? item.steps[item.steps.length - 1] : undefined;
    const runEmit =
      lastLine(item.thinking) || (item.thoughts.length ? item.thoughts[item.thoughts.length - 1] : '') || lastStep?.label || '';
    const hasTrace = !!item.thinking || item.thoughts.length > 0 || item.steps.length > 0;
    return (
      <section className="mios-bubble mios-bubble-ai mios-ai-turn" aria-label={t('mios.ai.agentReply')}>
        <div className="mios-ai-run-head" role="status">
          <span
            className={clsx(
              'mios-ind',
              item.finished ? (item.status === 'done' ? 'ok' : 'warn') : item.status === 'paused' ? 'warn' : 'run'
            )}
            aria-hidden="true"
          />
          <span>{t(`mios.ai.run.${item.status}`)}</span>
        </div>
        {hasTrace && (
          <Banner
            live={runLive}
            state={item.finished ? (item.status === 'done' ? 'ok' : 'warn') : runLive ? 'run' : 'warn'}
            title={
              (runLive ? t('mios.ai.thinking') : t('mios.ai.thought')) +
              (item.steps.length > 0 ? ` · ${t('mios.ai.steps', { count: item.steps.length })}` : '')
            }
            emit={runEmit}
            follow={(item.thinking?.length ?? 0) + item.thoughts.length + item.steps.length}
          >
            {item.thinking && <div className="mios-ai-thought">{item.thinking}</div>}
            {item.thoughts.length > 0 && (
              <ul className="mios-ai-thoughts">
                {item.thoughts.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            )}
            {item.steps.length > 0 && (
              <ol className="mios-ai-steps" aria-label={t('mios.ai.progress')}>
                {item.steps.map((s, i) => (
                  <Step key={i} step={s} />
                ))}
              </ol>
            )}
          </Banner>
        )}
        <ToolsUsed tools={item.tools} live={runLive} />
        {item.question && (
          <div className="mios-ai-question">
            <strong>{t('mios.ai.question')}</strong> {item.question}
          </div>
        )}
        {item.answer && (
          <div className="mios-ai-answer" aria-live="polite">
            {item.answer}
          </div>
        )}
      </section>
    );
  }

  // an Ask turn: a Thinking banner (reasoning + agent steps), a Tools banner, then the answer
  const seconds = Math.max(1, Math.round(((item.endedAt ?? Date.now()) - item.startedAt) / 1000));
  const tasks = (item.answer.match(/^\s*OPERATE:\s*(.+)$/gim) ?? [])
    .map((l) => l.replace(/^\s*OPERATE:\s*/i, '').trim())
    .filter(Boolean);
  const prose = tasks.length ? item.answer.replace(/^\s*OPERATE:.*$/gim, '').trim() : item.answer;
  const live = !item.finished ? [...item.steps].reverse().find((s) => s.state === 'run') : undefined;
  const askEmit = lastLine(item.reasoning) || live?.label || '';

  return (
    <section className="mios-bubble mios-bubble-ai mios-ai-turn" aria-label={t('mios.ai.agentReply')}>
      {(item.reasoning || item.steps.length > 0 || !item.finished) && (
        <Banner
          live={!item.finished}
          state={item.finished ? (item.failed ? 'warn' : 'ok') : 'run'}
          startOpen={item.failed}
          title={
            (item.finished
              ? t(item.failed ? 'mios.ai.stoppedAfter' : 'mios.ai.thoughtFor', { seconds })
              : t('mios.ai.thinking')) + (item.steps.length > 0 ? ` · ${t('mios.ai.steps', { count: item.steps.length })}` : '')
          }
          emit={askEmit}
          follow={item.reasoning.length + item.steps.length}
        >
          {item.reasoning && <div className="mios-ai-thought">{item.reasoning}</div>}
          {item.steps.length > 0 && (
            <ol className="mios-ai-steps">
              {item.steps.map((s, i) => (
                <Step key={i} step={s} />
              ))}
            </ol>
          )}
        </Banner>
      )}
      <ToolsUsed tools={item.tools} live={!item.finished} startOpen={!!item.confirm} />
      {item.confirm && <AskConfirm confirm={item.confirm} />}
      {prose && <div className="mios-ai-answer">{prose}</div>}
      {item.finished && !item.failed && !item.answer && <div className="mios-ai-answer">{t('mios.ai.noAnswer')}</div>}
      {item.model && (
        <div className={clsx('mios-ai-model', /TEMPORARY/i.test(item.model) && 'mios-ai-model-fallback')}>{item.model}</div>
      )}
      {tasks.length > 0 && (
        <div className="mios-ai-operate">
          {tasks.map((task) => (
            <button key={task} type="button" className="mios-chip mios-chip-btn" title={task} onClick={() => onOperate(task)}>
              <PlayIcon size={12} /> {t('mios.ai.operate')}: {task.length > 60 ? task.slice(0, 60) + '…' : task}
            </button>
          ))}
        </div>
      )}
    </section>
  );
};

// The newest non-empty line of streaming text: what a collapsed banner shows live
function lastLine(text?: string): string {
  if (!text) return '';
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i].trim();
    if (l) return l;
  }
  return '';
}

// A collapsed-by-default strip, the way the MiOS chat shows thinking and tools: a title,
// the newest line emitted live beside it while it runs, and the full trace on click.
// Open/closed is the reader's choice; streaming never reopens or closes it.
const Banner = ({
  title,
  emit,
  live,
  state,
  follow,
  startOpen = false,
  className,
  children
}: {
  title: string;
  emit?: string;
  live: boolean;
  state: 'run' | 'ok' | 'warn';
  follow: unknown;
  startOpen?: boolean;
  className?: string;
  children: ReactNode;
}) => {
  const [open, setOpen] = useState(startOpen);
  useEffect(() => {
    if (startOpen) setOpen(true);
  }, [startOpen]);
  return (
    <details
      className={clsx('mios-ai-think', 'mios-ai-banner', live && 'live', className)}
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        <span className={clsx('mios-ind', state)} aria-hidden="true" />
        <span className="mios-ai-banner-title">{title}</span>
        {!open && emit && (
          <span className="mios-ai-think-now" aria-live={live ? 'polite' : undefined}>
            {emit}
          </span>
        )}
      </summary>
      <FollowBox className="mios-ai-trace" follow={follow}>
        {children}
      </FollowBox>
    </details>
  );
};

// A scrolling box that follows its newest content (streaming thinking) by default,
// and stops following while the reader has scrolled up in it.
const FollowBox = ({ className, follow, children }: { className: string; follow: unknown; children: ReactNode }) => {
  const ref = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  useEffect(() => {
    const el = ref.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [follow]);
  return (
    <div
      ref={ref}
      className={className}
      onScroll={(e) => {
        const el = e.currentTarget;
        stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
    >
      {children}
    </div>
  );
};

// Tools a turn used, in their own banner under the thinking: collapsed, it emits the
// tool running now (or the last one); open, every call is its own dropdown with its result
const ToolsUsed = ({ tools, live, startOpen = false }: { tools?: AiToolUse[]; live: boolean; startOpen?: boolean }) => {
  const { t } = useTranslation();
  if (!tools || tools.length === 0) return null;
  const running = [...tools].reverse().find((u) => u.state === 'waiting' || u.state === 'running');
  const last = tools[tools.length - 1];
  const failed = tools.some((u) => u.state === 'failed' || u.state === 'refused');
  const emit = running ? `${running.name}${running.args ? ' ' + running.args : ''}` : last.name;
  return (
    <Banner
      className="mios-ai-tools"
      live={live}
      state={running ? 'run' : failed ? 'warn' : 'ok'}
      startOpen={startOpen}
      title={t('mios.ai.toolsUsed', { count: tools.length })}
      emit={emit}
      follow={tools.length}
    >
      <ol className="mios-ai-steps">
        {tools.map((u, i) => (
          <li key={i} className="mios-ai-step">
            <span className={clsx('mios-ind', u.state === 'ok' ? 'ok' : u.state === 'waiting' || u.state === 'running' ? 'run' : 'warn')} aria-hidden="true" />
            <details className="mios-ai-tool">
              <summary>
                <code>{u.name}</code> {u.args && <span className="mios-ai-tool-args">{u.args}</span>} ·{' '}
                {t(`mios.ai.toolState.${u.state}`)}
              </summary>
              {u.result && <pre className="mios-ai-tool-result">{u.result}</pre>}
            </details>
          </li>
        ))}
      </ol>
    </Banner>
  );
};

// An Ask turn's tool call waiting for the operator: Run once, Always (this tool, this turn), or Deny
const AskConfirm = ({ confirm }: { confirm: { id: string; call: string } }) => {
  const { t } = useTranslation();
  return (
    <div className="mios-ai-question">
      <strong>{t('mios.ai.allowTool')}</strong> <code>{confirm.call}</code>
      <div className="mios-ai-bar">
        <button type="button" className="mios-ctl mios-ctl-primary" onClick={() => void miosAi.askResume(confirm.id, 'yes')}>
          <PlayIcon size={12} /> {t('mios.ai.runOnce')}
        </button>
        <button type="button" className="mios-ctl mios-ctl-outline" title={t('mios.ai.alwaysHint')} onClick={() => void miosAi.askResume(confirm.id, 'always')}>
          {t('mios.ai.always')}
        </button>
        <button type="button" className="mios-ctl mios-ctl-outline mios-ctl-warn" onClick={() => void miosAi.askResume(confirm.id, 'no')}>
          {t('mios.ai.deny')}
        </button>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------- settings (GET/POST /settings)

type Settings = Record<string, string | number> & { ssot_locked?: string[] };

const SETTING_FIELDS: { key: string; label: string; type: 'text' | 'number' }[] = [
  { key: 'base_url', label: 'mios.ai.settings.baseUrl', type: 'text' },
  { key: 'chat_model', label: 'mios.ai.settings.chatModel', type: 'text' },
  { key: 'model_name', label: 'mios.ai.settings.visionModel', type: 'text' },
  { key: 'max_rounds', label: 'mios.ai.settings.maxRounds', type: 'number' },
  { key: 'img_keep_n', label: 'mios.ai.settings.imgKeepN', type: 'number' }
];

// the app names some keys differently in its SSOT lock list
const SSOT_ALIASES: Record<string, string> = { vision_model: 'model_name', endpoints: 'base_url' };

const AiSettings = ({ onClose }: { onClose: () => void }) => {
  const { t } = useTranslation();
  const [values, setValues] = useState<Settings | null>(null);
  const [showTools, setShowTools] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    let live = true;
    miosAi
      .getSettings()
      .then((d) => live && setValues(d as Settings))
      .catch((e) => live && setMessage(t('mios.ai.settings.loadFailed', { error: String(e?.message ?? e) })));
    return () => {
      live = false;
    };
  }, [t]);

  const locked = useMemo(
    () => new Set((values?.ssot_locked ?? []).map((k) => SSOT_ALIASES[k] ?? k)),
    [values]
  );

  function save(e: FormEvent) {
    e.preventDefault();
    if (!values) return;
    const body: Record<string, unknown> = {};
    for (const f of SETTING_FIELDS) if (!locked.has(f.key)) body[f.key] = values[f.key];
    miosAi
      .saveSettings(body)
      .then((d) => setMessage(String(d?.message ?? t('mios.ai.settings.saved'))))
      .catch((err) => setMessage(String(err?.message ?? err)));
  }

  return (
    <form className="mios-card mios-ai-settings" onSubmit={save} aria-label={t('mios.ai.settings.title')}>
      <div className="mios-ai-settings-head">
        <span className="mios-section-title">{t('mios.ai.settings.title')}</span>
        <button type="button" className="mios-icon-btn" aria-label={t('mios.ai.settings.close')} onClick={onClose}>
          <XIcon size={14} />
        </button>
      </div>
      {values &&
        SETTING_FIELDS.map((f) => (
          <label key={f.key} className="mios-field">
            <span>
              {t(f.label)}
              {locked.has(f.key) && <span className="mios-ssot-tag">{t('mios.ai.settings.fromSsot')}</span>}
            </span>
            <input
              type={f.type}
              value={values[f.key] ?? ''}
              readOnly={locked.has(f.key)}
              title={locked.has(f.key) ? t('mios.ai.settings.lockedHint') : undefined}
              onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
            />
          </label>
        ))}
      {message && <div className="mios-note">{message}</div>}
      <button
        type="button"
        className="mios-ctl mios-ctl-outline mios-ai-tools-link"
        title={t('mios.ai.settings.toolsHint')}
        onClick={() => setShowTools(!showTools)}
      >
        {t('mios.ai.settings.tools')}
      </button>
      {showTools && (
        // In the page itself, not a new tab: a home-screen app (iPhone PWA) keeps its own cookies, so a
        // new tab would open without the NanoKVM login.
        <iframe className="mios-ai-tools-frame" src="/api/mios/ai/mios/mcp/page" title={t('mios.ai.settings.tools')} />
      )}
      {values && (
        <button type="submit" className="mios-ctl mios-ctl-outline">
          {t('mios.ai.settings.save')}
        </button>
      )}
    </form>
  );
};

// ---------------------------------------------------------------- the panel

export const AiPanel = () => {
  const { t } = useTranslation();
  const ai = useMiosAi();

  const [mode, setMode] = useAtom(miosAiModeAtom);
  const [withScreen, setWithScreen] = useAtom(miosAiScreenAtom);
  const [text, setText] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  const state = ai.ai;
  const action = composerAction(state, mode, text, ai.asking);

  // the tool-access mode and effort (Ask / Smart / Full)
  useEffect(() => {
    if (ai.conn === 'online' && !ai.access) void miosAi.loadAccess();
  }, [ai.conn, ai.access]);

  // the Portal device login that puts every Blade and Node behind MiOS AI
  useEffect(() => {
    if (ai.conn === 'online' && !ai.signin) void miosAi.loadSignin();
  }, [ai.conn, ai.signin]);

  // keep the newest message and streaming thinking in view, unless the reader scrolled up
  const stuck = useRef(true);
  // something new arrived below while the reader was scrolled up: show a "new below" marker
  const [newBelow, setNewBelow] = useState(false);
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (stuck.current) el.scrollTop = el.scrollHeight;
    else setNewBelow(true);
  }, [state.items]);
  function toNewest() {
    const el = listRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    stuck.current = true;
    setNewBelow(false);
  }

  if (ai.conn !== 'online') {
    return <AiOffline conn={ai.conn} reason={ai.reason} />;
  }

  function slash(value: string): boolean {
    const c = parseSlash(value);
    if (!c) return false;
    setText('');
    switch (c.kind) {
      case 'access':
        void miosAi.setAccess({ access: c.access });
        break;
      case 'effort':
        void miosAi.setAccess({ effort: c.effort });
        break;
      case 'run':
        if (state.confirm) void miosAi.resume('yes');
        else if (waitingAsk(state)) void miosAi.askResume(waitingAsk(state)!.id, 'yes');
        else miosAi.note('Nothing is waiting to run.', 'warn');
        break;
      case 'always':
        if (state.confirm) void miosAi.resume('always');
        else if (waitingAsk(state)) void miosAi.askResume(waitingAsk(state)!.id, 'always');
        else miosAi.note('Nothing is waiting to run.', 'warn');
        break;
      case 'deny':
        if (state.confirm) void miosAi.resume(c.text ? `no, ${c.text}` : 'no');
        else if (waitingAsk(state)) void miosAi.askResume(waitingAsk(state)!.id, c.text ? `no, ${c.text}` : 'no');
        else miosAi.note('Nothing is waiting to run.', 'warn');
        break;
      case 'pause':
        if (state.running) void miosAi.pause();
        break;
      case 'tools':
        if (state.running) miosAi.note('Wait for the task to finish, or pause it, then ask for tools.', 'warn');
        else if (mode === 'ask') void miosAi.ask(`List the MiOS tools${c.word ? ` about "${c.word}"` : ''} with mios_tools, then report them. Change nothing.`, false);
        else void miosAi.run(`List the MiOS tools${c.word ? ` about "${c.word}"` : ''} (tools ${c.word}), then report them. Change nothing.`);
        break;
      case 'help':
        miosAi.note(SLASH_HELP);
        break;
      case 'agent':
        if (state.running) void miosAi.resume(c.command);
        else if (mode === 'ask') void miosAi.ask(agentCommandTask(c.command), withScreen);
        else void miosAi.run(agentCommandTask(c.command));
        break;
      case 'bad':
        miosAi.note(c.message, 'warn');
        break;
    }
    return true;
  }

  function primary() {
    const value = text.trim();
    if (slash(value)) return;
    switch (action) {
      case 'start':
        setText('');
        void miosAi.run(value);
        break;
      case 'ask':
        setText('');
        void miosAi.ask(value, withScreen);
        break;
      case 'answer':
        setText('');
        void miosAi.resume(value);
        break;
      case 'pause':
        void miosAi.pause();
        break;
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      primary();
    }
  }

  function operate(task: string) {
    setMode('operate');
    if (!state.running) void miosAi.run(task);
  }

  const phaseText = t(`mios.ai.phase.${state.phase}`);
  const placeholder = state.waiting
    ? t('mios.ai.placeholderAnswer')
    : mode === 'ask'
      ? t('mios.ai.placeholderAsk')
      : t('mios.ai.placeholderOperate');

  return (
    <div className="mios-ai">
      <div className="mios-card mios-ai-ctl">
        <div className="mios-ai-row">
          <span className="mios-k">{t('mios.ai.input')}</span>
          <div className="mios-seg" role="group" aria-label={t('mios.ai.whoDrives')}>
            <button type="button" aria-pressed={state.owner === 'human'} onClick={() => void miosAi.handoff('human')}>
              {t('mios.ai.you')}
            </button>
            <button type="button" aria-pressed={state.owner === 'agent'} onClick={() => void miosAi.handoff('agent')}>
              {t('mios.ai.agent')}
            </button>
          </div>
          <span className="mios-grow" />
          <button
            type="button"
            className="mios-icon-btn"
            aria-pressed={showSettings}
            aria-label={t('mios.ai.settings.title')}
            title={t('mios.ai.settings.title')}
            onClick={() => setShowSettings((v) => !v)}
          >
            <SettingsIcon size={14} />
          </button>
        </div>
        <div className="mios-ai-row">
          <div className="mios-seg" role="radiogroup" aria-label={t('mios.ai.mode')}>
            <button type="button" role="radio" aria-checked={mode === 'operate'} onClick={() => setMode('operate')}>
              {t('mios.ai.operateDesktop')}
            </button>
            <button type="button" role="radio" aria-checked={mode === 'ask'} onClick={() => setMode('ask')}>
              {t('mios.ai.askMiosAi')}
            </button>
          </div>
          {mode === 'ask' && (
            <label className="mios-check">
              <input type="checkbox" checked={withScreen} onChange={(e) => setWithScreen(e.target.checked)} />
              {t('mios.ai.includeScreen')}
            </label>
          )}
        </div>
        {ai.access && (
          <div className="mios-ai-row">
            <div className="mios-seg" role="radiogroup" aria-label={t('mios.ai.access')} title={t('mios.ai.accessHint')}>
              {AI_ACCESS.map((a: AiAccess) => (
                <button
                  key={a}
                  type="button"
                  role="radio"
                  aria-checked={ai.access?.access === a}
                  onClick={() => void miosAi.setAccess({ access: a })}
                >
                  {t(`mios.ai.accessMode.${a}`)}
                </button>
              ))}
            </div>
            <select
              className="mios-select"
              aria-label={t('mios.ai.effort')}
              title={t('mios.ai.effortHint', { rounds: ai.access.maxRounds })}
              value={ai.access.effort}
              onChange={(e) => void miosAi.setAccess({ effort: e.target.value as AiEffort })}
            >
              {AI_EFFORT.map((e: AiEffort) => (
                <option key={e} value={e}>
                  {t(`mios.ai.effortLevel.${e}`)}
                </option>
              ))}
            </select>
          </div>
        )}
        {ai.signin?.service && (
          <div className="mios-ai-row mios-ai-signin" title={t('mios.ai.signinHint')}>
            {ai.signin.signedIn ? (
              <>
                <span className="mios-dot" data-tone="ok" />
                <span>{t('mios.ai.signedIn')}</span>
                <button type="button" className="mios-link" onClick={() => void miosAi.signOut()}>
                  {t('mios.ai.signOut')}
                </button>
              </>
            ) : ai.signin.number ? (
              <span role="status">
                {t('mios.ai.signinNumber', { number: `${ai.signin.number.slice(0, 3)} ${ai.signin.number.slice(3)}` })}
              </span>
            ) : (
              <>
                <span>{t('mios.ai.signedOut')}</span>
                <button type="button" className="mios-link" onClick={() => void miosAi.startSignin()}>
                  {t('mios.ai.signIn')}
                </button>
              </>
            )}
          </div>
        )}
        <div className="mios-ai-row">
          <span className="mios-ai-phase" data-phase={state.phase} role="status">
            {phaseText}
            {state.round !== null && state.maxRounds !== null && state.running
              ? ` · ${t('mios.ai.round', { round: state.round, max: state.maxRounds })}`
              : ''}
            {ai.queued.length ? ` · ${t('mios.ai.queued', { count: ai.queued.length })}` : ''}
          </span>
          <span className="mios-grow" />
          <span className="mios-ai-endpoint" data-state={ai.endpoint}>
            {t(`mios.ai.endpoint.${ai.endpoint}`)}
          </span>
        </div>
      </div>

      {showSettings && <AiSettings onClose={() => setShowSettings(false)} />}

      <div
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          if (stuck.current) setNewBelow(false);
        }}
        className="mios-ai-list" aria-live="polite" aria-label={t('mios.ai.conversation')}>
        {state.items.length === 0 && (
          <div className="mios-ai-empty">
            <SparklesIcon size={20} />
            <span>{t('mios.ai.empty')}</span>
          </div>
        )}
        {state.items.map((item) => (
          <Item key={item.id} item={item} onOperate={operate} />
        ))}
        {newBelow && (
          <button type="button" className="mios-ctl mios-ctl-outline mios-ai-new-below" onClick={toNewest}>
            <ArrowDownIcon size={12} /> {t('mios.ai.newBelow')}
          </button>
        )}
      </div>

      <div className="mios-card mios-ai-composer">
        <textarea
          rows={2}
          value={text}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className="mios-ai-bar">
          <button
            type="button"
            className="mios-ctl mios-ctl-outline"
            disabled={!state.running || state.waiting}
            onClick={() => void miosAi.pause()}
          >
            <PauseIcon size={12} /> {t('mios.ai.pause')}
          </button>
          <button
            type="button"
            className="mios-ctl mios-ctl-outline"
            disabled={!state.running || !state.waiting}
            onClick={() => {
              const v = text.trim();
              setText('');
              void miosAi.resume(v);
            }}
          >
            <PlayIcon size={12} /> {state.confirm && !text.trim() ? t('mios.ai.runOnce') : t('mios.ai.resume')}
          </button>
          {state.confirm && (
            <button
              type="button"
              className="mios-ctl mios-ctl-outline"
              title={t('mios.ai.alwaysHint')}
              onClick={() => {
                setText('');
                void miosAi.resume('always');
              }}
            >
              {t('mios.ai.always')}
            </button>
          )}
          {confirmReset ? (
            <button
              type="button"
              className="mios-ctl mios-ctl-outline mios-ctl-warn"
              onClick={() => {
                setConfirmReset(false);
                void miosAi.reset();
              }}
              onBlur={() => setConfirmReset(false)}
            >
              {t('mios.ai.confirmStop')}
            </button>
          ) : (
            <button
              type="button"
              className="mios-ctl mios-ctl-outline mios-ctl-warn"
              disabled={!state.running && state.items.length === 0}
              onClick={() => setConfirmReset(true)}
            >
              <RotateCcwIcon size={12} /> {t('mios.ai.stop')}
            </button>
          )}
          <span className="mios-grow" />
          <button
            type="button"
            className="mios-ctl mios-ctl-primary"
            disabled={action === 'none'}
            onClick={primary}
          >
            {action === 'pause' ? <PauseIcon size={12} /> : <SendIcon size={12} />}{' '}
            {t(
              action === 'pause'
                ? 'mios.ai.pause'
                : action === 'answer'
                  ? 'mios.ai.send'
                  : mode === 'ask'
                    ? 'mios.ai.ask'
                    : 'mios.ai.runTask'
            )}
          </button>
        </div>
      </div>
      <div className="mios-ai-foot">{t('mios.ai.mistakes')}</div>
    </div>
  );
};

const AiOffline = ({ conn, reason }: { conn: 'loading' | 'offline' | 'busy'; reason: string }) => {
  const { t } = useTranslation();

  if (conn === 'loading') {
    return (
      <div className="mios-ai-offline" role="status">
        <span className="mios-ind run" aria-hidden="true" />
        <span>{t('mios.ai.connecting')}</span>
      </div>
    );
  }

  return (
    <div className="mios-ai-offline" role="status">
      <CloudOffIcon size={28} />
      <div className="mios-ai-offline-title">
        {conn === 'busy' ? t('mios.ai.busyTitle') : t('mios.ai.offlineTitle')}
      </div>
      <div className="mios-ai-offline-text">{conn === 'busy' ? reason : t('mios.ai.offlineText')}</div>
      {conn === 'offline' && reason && <div className="mios-ai-offline-reason">{reason}</div>}
      <button type="button" className="mios-ctl mios-ctl-outline" onClick={() => miosAi.retry()}>
        <RotateCcwIcon size={12} /> {t('mios.ai.retry')}
      </button>
    </div>
  );
};
