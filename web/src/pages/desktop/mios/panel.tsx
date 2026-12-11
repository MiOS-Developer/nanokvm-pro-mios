import { PointerEvent, ReactNode, useRef, useState } from 'react';
import clsx from 'clsx';
import { XIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { clampOffset } from '@/lib/mios-panel.ts';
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
  // floating panels: dragged by the top row; the offset from the docked place (null = docked)
  movable?: boolean;
  offset?: { x: number; y: number } | null;
  onMove?: (offset: { x: number; y: number } | null) => void;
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
  movable = false,
  offset = null,
  onMove,
  children
}: PanelProps) => {
  const { t } = useTranslation();

  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const dragRef = useRef<{ x: number; width: number; current: number } | null>(null);

  const [dragOffset, setDragOffset] = useState<{ x: number; y: number } | null>(null);
  const moveRef = useRef<{ x: number; y: number; base: { x: number; y: number }; current: { x: number; y: number } } | null>(
    null
  );

  // A press anywhere in the top row (tabs included, not the pin/close buttons) becomes a move once the pointer has
  // travelled MOVE_SLOP px; a shorter press stays a click, so the tabs still switch.
  const MOVE_SLOP = 4;
  const pendingRef = useRef<{ x: number; y: number; id: number } | null>(null);

  function onHeadPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (!movable || e.button !== 0) return;
    if ((e.target as HTMLElement).closest('.mios-icon-btn, a, input, select, textarea')) return;
    pendingRef.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
  }

  function startMove(e: PointerEvent<HTMLDivElement>, from: { x: number; y: number }) {
    e.currentTarget.setPointerCapture(e.pointerId);
    const base = offset ?? { x: 0, y: 0 };
    moveRef.current = { x: from.x, y: from.y, base, current: base };
    document.body.classList.add('mios-moving');
  }

  function onHeadPointerMove(e: PointerEvent<HTMLDivElement>) {
    const pending = pendingRef.current;
    if (pending && !moveRef.current) {
      if (Math.hypot(e.clientX - pending.x, e.clientY - pending.y) < MOVE_SLOP) return;
      pendingRef.current = null;
      startMove(e, pending);
    }
    const move = moveRef.current;
    if (!move) return;
    e.preventDefault();
    const aside = e.currentTarget.parentElement;
    const wanted = { x: move.base.x + e.clientX - move.x, y: move.base.y + e.clientY - move.y };
    move.current = aside
      ? clampOffset(wanted, aside.getBoundingClientRect(), dragOffset ?? move.base, {
          width: window.innerWidth,
          height: window.innerHeight
        })
      : wanted;
    setDragOffset(move.current);
  }

  function onHeadPointerUp(e: PointerEvent<HTMLDivElement>) {
    pendingRef.current = null;
    const move = moveRef.current;
    if (!move) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    moveRef.current = null;
    document.body.classList.remove('mios-moving');
    // the click that ends a drag must not switch a tab
    const swallow = (ev: Event) => {
      ev.stopPropagation();
      ev.preventDefault();
    };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
    if (move.current.x !== move.base.x || move.current.y !== move.base.y) onMove?.(move.current);
    setDragOffset(null);
  }

  const shown = movable ? (dragOffset ?? offset) : null;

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
      style={{ width: dragWidth ?? width, translate: shown ? `${shown.x}px ${shown.y}px` : undefined }}
      aria-label={title}
      data-kvm-keys="local"
      data-moved={shown ? 'true' : undefined}
    >
      <div
        className={clsx('mios-phead', movable && 'mios-phead-move')}
        title={movable ? t('mios.layout.move') : undefined}
        onPointerDown={onHeadPointerDown}
        onPointerMove={onHeadPointerMove}
        onPointerUp={onHeadPointerUp}
        onPointerCancel={onHeadPointerUp}
        onDoubleClick={(e) => {
          if (movable && offset && !(e.target as HTMLElement).closest('.mios-icon-btn')) onMove?.(null);
        }}
      >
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
