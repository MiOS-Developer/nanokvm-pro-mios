import { useEffect, useState } from 'react';
import { useAtom, useAtomValue } from 'jotai';
import {
  ColumnsIcon,
  KeyboardIcon,
  Maximize2Icon,
  MonitorIcon,
  PinIcon,
  SquareTerminalIcon
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { isKeyboardOpenAtom } from '@/jotai/keyboard.ts';
import { miosLayoutAtom } from '@/jotai/layout.ts';
import { videoModeAtom } from '@/jotai/screen.ts';

import { SerialPort } from '../menu/terminal/serial-port.tsx';
import { FirmwareSection } from './firmware-section.tsx';

// The Portal's tab / tool sidebar for the KVM: the session, input and terminal tools.
export const ToolsPanel = () => {
  const { t } = useTranslation();

  const [layout, setLayout] = useAtom(miosLayoutAtom);
  const [isKeyboardOpen, setIsKeyboardOpen] = useAtom(isKeyboardOpenAtom);
  const videoMode = useAtomValue(videoModeAtom);

  const [isFullscreen, setIsFullscreen] = useState(!!document.fullscreenElement);

  useEffect(() => {
    const onFullscreenChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen();
      // @ts-expect-error - https://developer.mozilla.org/en-US/docs/Web/API/Keyboard/lock
      navigator.keyboard?.lock();
    } else {
      document.exitFullscreen();
      // @ts-expect-error - https://developer.mozilla.org/en-US/docs/Web/API/Keyboard/unlock
      navigator.keyboard?.unlock();
    }
  }

  function setMode(mode: 'pinned' | 'unpinned') {
    setLayout((prev) => ({ ...prev, mode }));
  }

  return (
    <>
      <div className="mios-list" role="tablist" aria-label={t('mios.tools.session')}>
        <div className="mios-section-title">{t('mios.tools.session')}</div>
        <button type="button" role="tab" className="mios-row" aria-selected="true">
          <span className="mios-ico">
            <MonitorIcon size={16} />
          </span>
          <span className="mios-label">{t('mios.tools.desktop')}</span>
          {videoMode && <span className="mios-hint">{videoMode}</span>}
        </button>
      </div>

      <div className="mios-list">
        <div className="mios-section-title">{t('mios.tools.input')}</div>
        <button
          type="button"
          className="mios-row"
          aria-pressed={isKeyboardOpen}
          onClick={() => setIsKeyboardOpen((open) => !open)}
        >
          <span className="mios-ico">
            <KeyboardIcon size={16} />
          </span>
          <span className="mios-label">{t('mios.tools.keyboard')}</span>
        </button>
        <button
          type="button"
          className="mios-row"
          aria-pressed={isFullscreen}
          onClick={toggleFullscreen}
        >
          <span className="mios-ico">
            <Maximize2Icon size={16} />
          </span>
          <span className="mios-label">{t('fullscreen.toggle')}</span>
        </button>
      </div>

      <FirmwareSection />

      <div className="mios-list">
        <div className="mios-section-title">{t('terminal.title')}</div>
        <button
          type="button"
          className="mios-row"
          onClick={() => window.open('/#terminal', '_blank')}
        >
          <span className="mios-ico">
            <SquareTerminalIcon size={16} />
          </span>
          <span className="mios-label">{t('terminal.nanokvm')}</span>
        </button>
        <div className="mios-serial">
          <SerialPort />
        </div>
      </div>

      <div className="mt-auto" />

      <div className="mios-list">
        <div className="mios-section-title">{t('mios.layout.title')}</div>
        <button
          type="button"
          className="mios-row"
          aria-pressed={layout.mode === 'pinned'}
          onClick={() => setMode('pinned')}
        >
          <span className="mios-ico">
            <PinIcon size={16} />
          </span>
          <span className="mios-label">{t('mios.layout.pinned')}</span>
        </button>
        <button
          type="button"
          className="mios-row"
          aria-pressed={layout.mode === 'unpinned'}
          onClick={() => setMode('unpinned')}
        >
          <span className="mios-ico">
            <ColumnsIcon size={16} />
          </span>
          <span className="mios-label">{t('mios.layout.unpinned')}</span>
        </button>
      </div>
    </>
  );
};
