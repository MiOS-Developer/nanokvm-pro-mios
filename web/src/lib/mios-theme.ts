// MiOS design tokens the layout code needs as numbers.
// Source of truth: MiOS usr/share/mios/mios.toml. The CSS side of the same tokens is
// src/assets/styles/mios.css; keep the two in step.

export const MIOS = {
  // [desktop.portal.gecko.layout]
  tabsMinWidthPx: 200, // tabs_min_width_px: the left (tab / tool) panel
  chatMinWidthPx: 300, // chat_min_width_px: the right panel
  pageMinPx: 400, // panel_page_min_px: the KVM video keeps at least this width between pinned panels
  // [theme.shell]
  edgeMarginPx: 8, // edge_margin_px
  // the golden split ([desktop.portal.gecko.layout].term_share = 0.382)
  golden: 0.382
} as const;

// Snap distance for a resized panel: 2 x edge_margin_px (as panel_resizable describes).
export const MIOS_SNAP_PX = 2 * MIOS.edgeMarginPx;

export type MiosPanelSide = 'left' | 'right';

// The panel's golden width in a window `width` wide: the left (tab) panel takes the golden share of
// the golden share, the right panel the larger part of it; never under the panel's own minimum.
export function goldenPanelWidth(side: MiosPanelSide, width: number) {
  const g = MIOS.golden;
  if (side === 'left') {
    return Math.max(MIOS.tabsMinWidthPx, Math.round(width * g * g));
  }
  return Math.max(MIOS.chatMinWidthPx, Math.round(width * g * (1 - g)));
}

export function minPanelWidth(side: MiosPanelSide) {
  return side === 'left' ? MIOS.tabsMinWidthPx : MIOS.chatMinWidthPx;
}

// Clamp a requested width: at least the panel's minimum, and the page keeps pageMinPx beside the
// other pinned panel. Within MIOS_SNAP_PX of the golden width it snaps to it.
export function fitPanelWidth(
  side: MiosPanelSide,
  requested: number,
  windowWidth: number,
  otherWidth: number
) {
  const min = minPanelWidth(side);
  const max = Math.max(min, windowWidth - otherWidth - MIOS.pageMinPx);
  const width = Math.min(max, Math.max(min, Math.round(requested)));

  const golden = goldenPanelWidth(side, windowWidth);
  if (Math.abs(width - golden) <= MIOS_SNAP_PX && golden <= max) {
    return golden;
  }

  return width;
}

type PanelSizes = Record<MiosPanelSide, { open: boolean; width: number | null }>;

// The widths of the open panels (0 when closed): the saved size, or the golden split, fitted to the
// window. Pinned, the left panel leaves room for the right panel's minimum and the right panel is
// fitted beside the left, so the video keeps pageMinPx even when a width saved on a wider window is
// replayed on a narrower one. Floating panels do not take space from each other.
export function pinnedPanelWidths(panels: PanelSizes, windowWidth: number, pinned: boolean) {
  const sizeOf = (side: MiosPanelSide, other: number) =>
    fitPanelWidth(
      side,
      panels[side].width ?? goldenPanelWidth(side, windowWidth),
      windowWidth,
      pinned ? other : 0
    );

  const left = panels.left.open
    ? sizeOf('left', panels.right.open ? minPanelWidth('right') : 0)
    : 0;
  const right = panels.right.open ? sizeOf('right', left) : 0;

  return { left, right };
}
