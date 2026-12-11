import { useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { TerminalSquareIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import '@xterm/xterm/css/xterm.css';

import { miosAi, useMiosAi } from './ai-client.ts';

// The KVM terminal of AI Mode (mios_term.py): a thin client to a MiOS node's sign-in, over the AI
// Mode socket. The page sees node names only; the address, login and key stay on the device. Nothing
// reconnects by itself: a closed session waits for Enter (or the Connect button), so a refused key
// never hammers a node.
export const TermTab = () => {
  const { t } = useTranslation();
  const ai = useMiosAi();
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const [node, setNode] = useState(0);

  const nodes = ai.session?.terminal?.nodes ?? [];
  const ready = ai.conn === 'online' && nodes.length > 0;
  const open = ai.term.state === 'open';

  // the xterm, in the MiOS palette and font
  useEffect(() => {
    if (!ready || !host.current) return;
    const css = getComputedStyle(document.documentElement);
    const v = (n: string) => css.getPropertyValue(n).trim();
    const xt = new Terminal({
      cursorBlink: true,
      scrollback: 2000,
      fontFamily: v('--mios-font-family') || 'monospace',
      fontSize: parseFloat(v('--mios-font-size')) || 12,
      allowTransparency: true,
      theme: {
        background: 'rgba(0, 0, 0, 0)',
        foreground: v('--mios-fg'),
        cursor: v('--mios-cursor'),
        selectionBackground: v('--mios-accent')
      }
    });
    const f = new FitAddon();
    xt.loadAddon(f);
    xt.open(host.current);
    term.current = xt;
    fit.current = f;

    const offData = miosAi.onTermData((d) => xt.write(d));
    const input = xt.onData((d) => miosAi.termInput(d));
    const ro = new ResizeObserver(() => {
      try {
        f.fit();
        miosAi.termResize(xt.cols, xt.rows);
      } catch {
        /* hidden */
      }
    });
    ro.observe(host.current);

    return () => {
      ro.disconnect();
      input.dispose();
      offData();
      xt.dispose();
      term.current = null;
      fit.current = null;
    };
  }, [ready]);

  // Enter on a closed session reconnects
  useEffect(() => {
    const xt = term.current;
    if (!xt) return;
    const sub = xt.onKey(({ domEvent }) => {
      if (!open && domEvent.key === 'Enter') connect();
    });
    return () => sub.dispose();
  });

  function connect() {
    const xt = term.current;
    xt?.reset();
    miosAi.termOpen(node, xt ? { cols: xt.cols, rows: xt.rows } : undefined);
  }

  if (!ready) {
    return (
      <div className="mios-ai-offline" role="status">
        <TerminalSquareIcon size={28} />
        <div className="mios-ai-offline-title">{t('mios.term.title')}</div>
        <div className="mios-ai-offline-text">
          {ai.conn === 'online' ? t('mios.term.notConfigured') : t('mios.term.offline')}
        </div>
      </div>
    );
  }

  const stateText =
    ai.term.state === 'open'
      ? t('mios.term.signedIn', { node: ai.term.node })
      : ai.term.state === 'connecting'
        ? t('mios.term.connecting', { node: ai.term.node })
        : ai.term.state === 'closed'
          ? t('mios.term.closed', { reason: ai.term.reason })
          : t('mios.term.ready');

  return (
    <div className="mios-term">
      <div className="mios-ai-row">
        {nodes.length > 1 && (
          <select
            className="mios-term-node"
            aria-label={t('mios.term.node')}
            value={node}
            onChange={(e) => setNode(Number(e.target.value) || 0)}
          >
            {nodes.map((n, i) => (
              <option key={n} value={i}>
                {n}
              </option>
            ))}
          </select>
        )}
        <span className="mios-term-state" data-state={ai.term.state} role="status">
          {stateText}
        </span>
        <span className="mios-grow" />
        {open ? (
          <button type="button" className="mios-ctl mios-ctl-outline" onClick={() => miosAi.termClose()}>
            {t('mios.term.disconnect')}
          </button>
        ) : (
          <button
            type="button"
            className="mios-ctl mios-ctl-primary"
            disabled={!ai.socket || ai.term.state === 'connecting'}
            onClick={connect}
          >
            {t('mios.term.connect', { node: nodes[node] })}
          </button>
        )}
      </div>
      <div ref={host} className="mios-term-screen" />
    </div>
  );
};
