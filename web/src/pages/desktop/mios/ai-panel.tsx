import { FormEvent, KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import {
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

import { AiItem, AiStep, composerAction } from '@/lib/mios-ai.ts';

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
    return (
      <section className="mios-bubble mios-bubble-ai" aria-label={t('mios.ai.agentReply')}>
        <div className="mios-ai-run-head" role="status">
          <span
            className={clsx(
              'mios-ind',
              item.finished ? (item.status === 'done' ? 'ok' : 'warn') : item.status === 'paused' ? 'warn' : 'run'
            )}
            aria-hidden="true"
          />
          <span>{t(`mios.ai.run.${item.status}`)}</span>
          <span className="mios-ai-run-count">
            {item.steps.length > 0 && t('mios.ai.steps', { count: item.steps.length })}
          </span>
        </div>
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

  // an Ask turn: Thinking (reasoning + tool / agent steps), then the answer
  const seconds = Math.max(1, Math.round(((item.endedAt ?? Date.now()) - item.startedAt) / 1000));
  const tasks = (item.answer.match(/^\s*OPERATE:\s*(.+)$/gim) ?? [])
    .map((l) => l.replace(/^\s*OPERATE:\s*/i, '').trim())
    .filter(Boolean);
  const prose = tasks.length ? item.answer.replace(/^\s*OPERATE:.*$/gim, '').trim() : item.answer;
  const live = !item.finished ? [...item.steps].reverse().find((s) => s.state === 'run') : undefined;

  return (
    <section className="mios-bubble mios-bubble-ai mios-ai-turn" aria-label={t('mios.ai.agentReply')}>
      {(item.reasoning || item.steps.length > 0 || !item.finished) && (
        <details className="mios-ai-think" open={!item.finished || item.failed}>
          <summary>
            <span className={clsx('mios-ind', item.finished ? (item.failed ? 'warn' : 'ok') : 'run')} aria-hidden="true" />
            <span>
              {item.finished
                ? t(item.failed ? 'mios.ai.stoppedAfter' : 'mios.ai.thoughtFor', { seconds })
                : t('mios.ai.thinking')}
              {item.steps.length > 0 && ` · ${t('mios.ai.steps', { count: item.steps.length })}`}
            </span>
            {live && <span className="mios-ai-think-now">{live.label}</span>}
          </summary>
          <div className="mios-ai-trace">
            {item.reasoning && <div className="mios-ai-thought">{item.reasoning}</div>}
            {item.steps.length > 0 && (
              <ol className="mios-ai-steps">
                {item.steps.map((s, i) => (
                  <Step key={i} step={s} />
                ))}
              </ol>
            )}
          </div>
        </details>
      )}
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

  // keep the newest message in view
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [state.items]);

  if (ai.conn !== 'online') {
    return <AiOffline conn={ai.conn} reason={ai.reason} />;
  }

  function primary() {
    const value = text.trim();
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

      <div ref={listRef} className="mios-ai-list" aria-live="polite" aria-label={t('mios.ai.conversation')}>
        {state.items.length === 0 && (
          <div className="mios-ai-empty">
            <SparklesIcon size={20} />
            <span>{t('mios.ai.empty')}</span>
          </div>
        )}
        {state.items.map((item) => (
          <Item key={item.id} item={item} onOperate={operate} />
        ))}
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
            <PlayIcon size={12} /> {t('mios.ai.resume')}
          </button>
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
