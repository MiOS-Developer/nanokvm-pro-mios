import { Tooltip } from 'antd';
import { useAtom } from 'jotai';
import { PanelLeftIcon, PanelRightIcon, PinIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { miosLayoutAtom } from '@/jotai/layout.ts';

// MiOS layout controls in the HUD: the tool panel, pinned / floating panels, the signal panel.
export const Layout = () => {
  const { t } = useTranslation();
  const [layout, setLayout] = useAtom(miosLayoutAtom);

  const isPinned = layout.mode === 'pinned';

  function togglePanel(side: 'left' | 'right') {
    setLayout((prev) => ({ ...prev, [side]: { ...prev[side], open: !prev[side].open } }));
  }

  function togglePinned() {
    setLayout((prev) => ({ ...prev, mode: prev.mode === 'pinned' ? 'unpinned' : 'pinned' }));
  }

  return (
    <>
      <Tooltip title={t('mios.layout.leftPanel')} placement="bottom" mouseEnterDelay={0.6}>
        <button
          type="button"
          className="mios-icon-btn"
          aria-pressed={layout.left.open}
          aria-label={t('mios.layout.leftPanel')}
          onClick={() => togglePanel('left')}
        >
          <PanelLeftIcon size={18} />
        </button>
      </Tooltip>

      <Tooltip
        title={isPinned ? t('mios.layout.unpin') : t('mios.layout.pin')}
        placement="bottom"
        mouseEnterDelay={0.6}
      >
        <button
          type="button"
          className="mios-icon-btn mios-pin"
          aria-pressed={isPinned}
          aria-label={isPinned ? t('mios.layout.unpin') : t('mios.layout.pin')}
          onClick={togglePinned}
        >
          <PinIcon size={18} />
        </button>
      </Tooltip>

      <Tooltip title={t('mios.layout.rightPanel')} placement="bottom" mouseEnterDelay={0.6}>
        <button
          type="button"
          className="mios-icon-btn"
          aria-pressed={layout.right.open}
          aria-label={t('mios.layout.rightPanel')}
          onClick={() => togglePanel('right')}
        >
          <PanelRightIcon size={18} />
        </button>
      </Tooltip>
    </>
  );
};
