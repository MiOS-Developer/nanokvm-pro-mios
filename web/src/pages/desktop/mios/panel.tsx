import { PointerEvent, ReactNode, useRef, useState } from 'react';
import clsx from 'clsx';
import { XIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { MiosPanelSide } from '@/lib/mios-theme.ts';

type PanelProps = {
  side: MiosPanelSide;
  title: string;
  // replaces the title text in the panel's top row (the right panel's tabs)
  header?: ReactNode;
  width: number;
  // fit a requested width (min sizes, page minimum, golden snap)
  fitWidth: (requested: number) => number;
  onResize: (width: number) => void;
  onResetSize: () => void;
  onClose: () => void;
  actions?: ReactNode;
  children: ReactNode;
};

// A MiOS glass panel (the Portal's side panel; the glass itself is .mios-glass in mios.css): resized by dragging its inner edge, a double click
// gives the golden size back. Pinned or floating is decided by the shell around it.
export const Panel = ({
  side,
  title,
  header,
  width,
  fitWidth,
  onResize,
  onResetSize,
  onClose,
  actions,
  children
}: PanelProps) => {
  const { t } = useTranslation();

  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const dragRef = useRef<{ x: number; width: number; current: number } | null>(null);

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { x: e.clientX, width, current: width };
    document.body.classList.add('mios-sizing');
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;

    const delta = side === 'left' ? e.clientX - drag.x : drag.x - e.clientX;
    drag.current = fitWidth(drag.width + delta);
    setDragWidth(drag.current);
  }

  function onPointerUp(e: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;

    e.currentTarget.releasePointerCapture(e.pointerId);
    dragRef.current = null;
    document.body.classList.remove('mios-sizing');

    if (drag.current !== drag.width) {
      onResize(drag.current);
    }
    setDragWidth(null);
  }

  return (
    <aside
      className={clsx('mios-panel mios-glass', side === 'left' ? 'mios-slot-left' : 'mios-slot-right')}
      style={{ width: dragWidth ?? width }}
      aria-label={title}
    >
      <div className="mios-phead">
        {header ?? <span className="mios-title">{title}</span>}
        {actions}
        <button
          type="button"
          className="mios-icon-btn"
          aria-label={t('mios.layout.closePanel')}
          title={t('mios.layout.closePanel')}
          onClick={onClose}
        >
          <XIcon size={16} />
        </button>
      </div>

      <div className="mios-scroll">{children}</div>

      <div
        className="mios-grip"
        role="separator"
        aria-orientation="vertical"
        aria-label={t('mios.layout.resize')}
        title={t('mios.layout.resize')}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onResetSize}
      />
    </aside>
  );
};
