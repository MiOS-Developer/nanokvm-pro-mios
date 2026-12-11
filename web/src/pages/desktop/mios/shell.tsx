import { useEffect } from 'react';
import { useAtom } from 'jotai';
import { PinIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useMediaQuery } from 'react-responsive';

import { fitPanelWidth, MiosPanelSide, pinnedPanelWidths } from '@/lib/mios-theme.ts';
import { miosLayoutAtom } from '@/jotai/layout.ts';

import { Menu } from '../menu';
import { Screen } from '../screen';
import { VirtualKeyboard } from '../virtual-keyboard';
import { Panel } from './panel.tsx';
import { SignalPanel } from './signal-panel.tsx';
import { ToolsPanel } from './tools-panel.tsx';
import { useWindowWidth } from './use-window-width.ts';

import '@/assets/styles/mios.css';

// The MiOS desktop view of the KVM.
//   PINNED   the MiOS Portal browser layout: tool panel left, signal panel right, the glass toolbar,
//            the KVM video in the centre and the on-screen keyboard docked under it.
//   UNPINNED the KVM video fills the window; the toolbar, the panels and the keyboard float over it.
// The video element stays mounted across both modes (only CSS changes), so the stream is kept.
// Small screens keep the original NanoKVM view: floating menu, no side panels, keyboard drawer.
export const MiosShell = () => {
  const { t } = useTranslation();
  const isBigScreen = useMediaQuery({ minWidth: 850 });
  const windowWidth = useWindowWidth();

  const [layout, setLayout] = useAtom(miosLayoutAtom);

  const mode = isBigScreen ? layout.mode : 'unpinned';
  const showPanels = isBigScreen;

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

  function setPanel(side: MiosPanelSide, patch: Partial<{ open: boolean; width: number | null }>) {
    setLayout((prev) => ({ ...prev, [side]: { ...prev[side], ...patch } }));
  }

  function fitter(side: MiosPanelSide) {
    const other = mode === 'pinned' ? (side === 'left' ? rightWidth : leftWidth) : 0;
    return (requested: number) => fitPanelWidth(side, requested, windowWidth, other);
  }

  function togglePinned() {
    setLayout((prev) => ({ ...prev, mode: prev.mode === 'pinned' ? 'unpinned' : 'pinned' }));
  }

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

  return (
    <div className="mios-shell" data-mode={mode}>
      <div className="mios-stage">
        <Screen />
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
          actions={pin}
        >
          <ToolsPanel />
        </Panel>
      )}

      {isOpen('right') && (
        <Panel
          side="right"
          title={t('mios.signal.title')}
          width={rightWidth}
          fitWidth={fitter('right')}
          onResize={(width) => setPanel('right', { width })}
          onResetSize={() => setPanel('right', { width: null })}
          onClose={() => setPanel('right', { open: false })}
          actions={pin}
        >
          <SignalPanel />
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
