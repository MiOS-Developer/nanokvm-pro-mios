import { lazy, Suspense, useEffect } from 'react';
import { useAtom } from 'jotai';
import { ActivityIcon, PinIcon, SparklesIcon, TerminalSquareIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useMediaQuery } from 'react-responsive';

import { fitPanelWidth, MiosPanelSide, pinnedPanelWidths } from '@/lib/mios-theme.ts';
import { miosLayoutAtom, MiosPanelState, MiosRightTab } from '@/jotai/layout.ts';

import { Menu } from '../menu';
import { Screen } from '../screen';
import { VirtualKeyboard } from '../virtual-keyboard';
import { useMiosAiConnection, useMiosAi } from './ai-client.ts';
import { AiPanel } from './ai-panel.tsx';
import { Ground } from './ground.tsx';
import { Panel } from './panel.tsx';
import { SignalPanel } from './signal-panel.tsx';
import { ToolsPanel } from './tools-panel.tsx';
import { useMiosTheme } from './use-mios-theme.ts';
import { useWindowWidth } from './use-window-width.ts';

import '@/assets/styles/mios.css';

// the terminal (xterm.js) loads when its tab is first opened
const TermTab = lazy(() => import('./term-tab.tsx').then((m) => ({ default: m.TermTab })));
// mocked mode only: a colourful test picture on the stage (dead code in a real build)
const MockDesktop =
  import.meta.env.MODE === 'mocked'
    ? lazy(() => import('./mock-desktop.tsx').then((m) => ({ default: m.MockDesktop })))
    : null;

const TABS: { id: MiosRightTab; label: string; icon: typeof SparklesIcon }[] = [
  { id: 'ai', label: 'mios.ai.tab', icon: SparklesIcon },
  { id: 'signal', label: 'mios.signal.title', icon: ActivityIcon },
  { id: 'term', label: 'mios.term.tab', icon: TerminalSquareIcon }
];

// The MiOS desktop view of the KVM, laid out like the MiOS Portal browser.
//   PINNED   tool panel left, the AI panel right (MiOS AI chat, with the signal tools and the KVM
//            terminal as tabs), the glass toolbar, the KVM video in the centre and the on-screen
//            keyboard docked under it; the desktop's own picture runs on under the glass (the ground).
//   UNPINNED the KVM video fills the window; the toolbar, the panels and the keyboard float over it.
// The video element stays mounted across both modes (only CSS changes), so the stream is kept.
// Small screens keep the original NanoKVM view: floating menu, no side panels, keyboard drawer.
export const MiosShell = () => {
  const { t } = useTranslation();
  const isBigScreen = useMediaQuery({ minWidth: 850 });
  const windowWidth = useWindowWidth();
  const theme = useMiosTheme();

  const [layout, setLayout] = useAtom(miosLayoutAtom);

  const mode = isBigScreen ? layout.mode : 'unpinned';
  const showPanels = isBigScreen;

  // one AI Mode session for the whole view: it outlives the panel and its tabs
  useMiosAiConnection(showPanels);
  const ai = useMiosAi();

  useEffect(() => {
    document.body.classList.add('mios-desktop');
    return () => document.body.classList.remove('mios-desktop');
  }, []);

  const isOpen = (side: MiosPanelSide) => showPanels && layout[side].open;

  // the width of each open panel: its saved size, or the golden split, fitted to the window
  const { left: leftWidth, right: rightWidth } = pinnedPanelWidths(
    {
      left: { open: isOpen('left'), width: layout.left.width },
      right: { open: isOpen('right'), width: layout.right.width }
    },
    windowWidth,
    mode === 'pinned'
  );

  function setPanel(side: MiosPanelSide, patch: Partial<MiosPanelState>) {
    setLayout((prev) => ({ ...prev, [side]: { ...prev[side], ...patch } }));
  }

  function fitter(side: MiosPanelSide) {
    const other = mode === 'pinned' ? (side === 'left' ? rightWidth : leftWidth) : 0;
    return (requested: number) => fitPanelWidth(side, requested, windowWidth, other);
  }

  function togglePinned() {
    setLayout((prev) => ({ ...prev, mode: prev.mode === 'pinned' ? 'unpinned' : 'pinned' }));
  }

  const tab = layout.rightTab;
  const busy = ai.ai.running ? (ai.ai.waiting ? 'paused' : 'agent') : null;

  const pin = (
    <button
      type="button"
      className="mios-icon-btn mios-pin"
      aria-pressed={mode === 'pinned'}
      aria-label={mode === 'pinned' ? t('mios.layout.unpin') : t('mios.layout.pin')}
      title={mode === 'pinned' ? t('mios.layout.unpin') : t('mios.layout.pin')}
      onClick={togglePinned}
    >
      <PinIcon size={16} />
    </button>
  );

  const tabs = (
    <div className="mios-tabs" role="tablist" aria-label={t('mios.layout.rightPanel')}>
      {TABS.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          role="tab"
          className="mios-tab"
          aria-selected={tab === id}
          onClick={() => setLayout((prev) => ({ ...prev, rightTab: id }))}
        >
          <Icon size={14} />
          <span>{t(label)}</span>
          {id === 'ai' && ai.conn !== 'online' && ai.conn !== 'loading' && (
            <span className="mios-dot" data-tone="off" title={t('mios.ai.offlineTitle')} />
          )}
          {id === 'ai' && busy && <span className="mios-dot" data-tone={busy} />}
        </button>
      ))}
    </div>
  );

  return (
    <div className="mios-shell" data-mode={mode}>
      {mode === 'pinned' && (
        <Ground pageBlurPx={theme.panelGlass.pageBlurPx} intervalMs={theme.portal.previewIntervalMs} />
      )}

      <div className="mios-stage">
        <Screen />
        <div className="mios-agent-glow" data-state={ai.ai.owner === 'agent' ? (busy ?? 'agent') : 'off'} aria-hidden>
          <i className="mios-glow-bloom" />
          <i />
        </div>
        {MockDesktop && (
          <Suspense fallback={null}>
            <MockDesktop />
          </Suspense>
        )}
      </div>

      {mode === 'pinned' ? (
        <div className="mios-slot-bar">
          <Menu docked showLayout />
        </div>
      ) : (
        <Menu showLayout={isBigScreen} />
      )}

      {isOpen('left') && (
        <Panel
          side="left"
          title={t('mios.tools.title')}
          width={leftWidth}
          fitWidth={fitter('left')}
          onResize={(width) => setPanel('left', { width })}
          onResetSize={() => setPanel('left', { width: null })}
          onClose={() => setPanel('left', { open: false })}
          movable={mode === 'unpinned'}
          offset={layout.left.offset}
          onMove={(offset) => setPanel('left', { offset })}
          actions={pin}
        >
          <ToolsPanel />
        </Panel>
      )}

      {isOpen('right') && (
        <Panel
          side="right"
          title={t('mios.layout.rightPanel')}
          header={tabs}
          width={rightWidth}
          fitWidth={fitter('right')}
          onResize={(width) => setPanel('right', { width })}
          onResetSize={() => setPanel('right', { width: null })}
          onClose={() => setPanel('right', { open: false })}
          movable={mode === 'unpinned'}
          offset={layout.right.offset}
          onMove={(offset) => setPanel('right', { offset })}
          actions={pin}
        >
          {tab === 'ai' && <AiPanel />}
          {tab === 'signal' && <SignalPanel />}
          {tab === 'term' && (
            <Suspense fallback={null}>
              <TermTab />
            </Suspense>
          )}
        </Panel>
      )}

      {isBigScreen && (
        <div className="mios-slot-kbd">
          <VirtualKeyboard docked />
        </div>
      )}
    </div>
  );
};
