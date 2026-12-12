// MiOS design tokens for the NanoKVM desktop view.
//
// Source of truth: MiOS usr/share/mios/mios.toml, as `mios-nanokvm-render` renders it into the
// device's /etc/mios/nanokvm-ai.json (the AI Mode site config). The server serves that file at
// GET /api/mios/theme; resolveMiosTheme() reads it, and every value it lacks (or that does not
// parse) falls back to MIOS_SSOT_DEFAULTS below, which hold the mios.toml values the render produced
// (site-rendered.json of 2026-12-11). Each default names the mios.toml key it comes from.
//
// Keys the render does not emit yet (marked RENDER-GAP below) are read when present and otherwise
// come from mios.toml directly: hyprglass specular / fresnel strengths, the fresnel colour, the edge
// pass width and [theme.web].raised_tint_pct.
//
// No imports: this file is loaded by the node unit tests as well as by the app.

export type MiosBezier = [number, number, number, number];

export type MiosMotion = { ms: number; bezier: MiosBezier; style: string; scaleFrom: number };

export type MiosTheme = {
  colors: {
    bg: string;
    fg: string;
    accent: string;
    accentBright: string;
    cursor: string;
    success: string;
    warning: string;
    error: string;
    info: string;
    muted: string;
    subtle: string;
  };
  design: {
    barPx: number;
    insetPx: number;
    gapPx: number;
    controlPx: number;
    radiusPx: number;
    panelRadiusPx: number;
    panelPadPx: number;
    hairlinePx: number;
    cornerPower: number;
  };
  glass: {
    fillPct: number;
    outlinePct: number;
    focusedPct: number;
    tiledPct: number;
    maximizedPct: number;
    fullscreenPct: number;
    decoBlurPx: number;
    saturate: number;
    brightness: number;
    contrast: number;
    shadowPx: number;
    hoverPct: number;
    selectionPct: number;
    surfacePct: number;
  };
  panelGlass: {
    roundingPx: number;
    blurStrength: number;
    blurIterations: number;
    frostPx: number;
    pageBlurPx: number;
    tintColor: string;
    tintPct: number;
    bevelColor: string;
    bevelAlpha: number;
    bevelSizePx: number;
    bevelStrength: number;
    bevelShadow: number;
    bevelAngle: number;
    specularAngle: number;
    specularStrength: number;
    fresnelStrength: number;
    fresnelColor: string;
    fresnelAlpha: number;
    edgePass: number;
    edgePassWidthPx: number;
    shadowColor: string;
    shadowSpreadPx: number;
    shadowBlurPx: number;
  };
  font: { family: string; sizePx: number; titleStepPx: number };
  motion: {
    popupMs: number;
    open: MiosMotion;
    close: MiosMotion;
    fadeIn: MiosMotion;
    fadeOut: MiosMotion;
  };
  portal: {
    tabsMinWidthPx: number;
    chatMinWidthPx: number;
    panelTransitionMs: number;
    pinnedGapPx: number;
    pageMinPx: number;
    pageLightPct: number;
    termShare: number;
    termMinHeightPx: number;
    termEnabled: boolean;
    previewIntervalMs: number;
  };
  web: { raisedTintPct: number };
  // [nanokvm.ai_mode.agent_glow]: the gradient ring round the KVM frame while the agent holds input
  glow: {
    enabled: boolean;
    colors: string[];
    widthPx: number;
    periodMs: number;
    bloomPx: number;
    pausedAlphaPct: number;
  };
  // [nanokvm.ai_mode].portal_glass: the Portal's shared glass stylesheet (https://portal.<tailnet>/portal/glass.css,
  // MiOS #223), '' = none. When it loads, every glass surface draws the Portal's own --mh-* glass.
  portalGlassCss: string;
  title: string;
  // 'ssot' when GET /api/mios/theme answered with a render, 'defaults' when it did not
  source: 'ssot' | 'defaults';
  // rendered keys that were absent or did not parse (the compiled-in default was used)
  missing: string[];
};

// Hyprland's built-in "default" bezier and "linear" (mios-nanokvm-render _HYPR_CURVES).
const HYPR_DEFAULT: MiosBezier = [0, 0.75, 0.15, 1];
const HYPR_LINEAR: MiosBezier = [0, 0, 1, 1];

// hyprglass' frost: blur_iterations passes of a kernel blur_strength x 12 device px wide (sigma a third
// of it) are one gaussian of sigma 4 x blur_strength x sqrt(blur_iterations) DEVICE px.
export function hyprglassFrostPx(blurStrength: number, blurIterations: number) {
  return Math.round(4 * blurStrength * Math.sqrt(blurIterations) * 1e6) / 1e6;
}

export const MIOS_SSOT_DEFAULTS: MiosTheme = {
  colors: {
    bg: '#282262', // [colors].bg
    fg: '#E7DFD3', // [colors].fg
    accent: '#1A407F', // [colors].accent
    accentBright: '#3D6BA8', // [colors].ansi_12_bright_blue (the accent where it must read on dark glass)
    cursor: '#F35C15', // [colors].cursor
    success: '#3E7765', // [colors].success
    warning: '#F35C15', // [colors].warning
    error: '#DC271B', // [colors].error
    info: '#1A407F', // [colors].info
    muted: '#948E8E', // [colors].muted
    subtle: '#B7C9D7' // [colors].subtle
  },
  glow: {
    enabled: true, // [nanokvm.ai_mode.agent_glow].enabled
    // palette ["cursor", "ansi_12_bright_blue", "accent"] resolved in [colors]
    colors: ['#F35C15', '#3D6BA8', '#1A407F'],
    widthPx: 4, // [desktop.dock.capture.border_glow].width_px
    periodMs: 2400, // [desktop.dock.capture.border_glow].period_ms
    bloomPx: 12, // bloom_px 0 = 3 x width_px
    pausedAlphaPct: 45 // [nanokvm.ai_mode.agent_glow].paused_alpha_pct
  },
  design: {
    barPx: 28, // [theme.shell].top_height_px
    insetPx: 6, // [theme.shell].inset_px
    gapPx: 8, // [theme.shell].edge_margin_px
    controlPx: 16, // bar - 2 x inset (design language)
    radiusPx: 28, // [desktop.hyprland.config.decoration].rounding
    panelRadiusPx: 20, // min(rounding, bar / 2 + inset)
    panelPadPx: 14, // max(inset, rounding - bar / 2)
    hairlinePx: 1, // the design language's hairline
    cornerPower: 2 // [theme.shell].corner_power
  },
  glass: {
    fillPct: 22, // [theme.shell].fill_opacity_pct
    outlinePct: 14, // [theme.shell].outline_opacity_pct
    focusedPct: 22, // [theme.shell.glass_states].focused_pct  (a floating panel)
    tiledPct: 22, // [theme.shell.glass_states].tiled_pct      (a pinned panel)
    maximizedPct: 22, // [theme.shell.glass_states].maximized_pct (menus and popovers)
    fullscreenPct: 22, // [theme.shell.glass_states].fullscreen_pct (the HUD over the full-window video)
    decoBlurPx: 20, // [desktop.hyprland.config.decoration.blur] size x passes / 2
    saturate: 1.25, // 1 + [desktop.hyprland.config.decoration.blur].vibrancy
    brightness: 0.88, // [desktop.hyprland.config.decoration.blur].brightness
    contrast: 1.08, // [desktop.hyprland.config.decoration.blur].contrast
    shadowPx: 36, // [desktop.hyprland.config.decoration.shadow].range
    hoverPct: 50, // [theme.shell].hover_opacity_pct
    selectionPct: 65, // [theme.shell].selection_opacity_pct
    surfacePct: 55 // [desktop.portal].surface_opacity_pct
  },
  panelGlass: {
    roundingPx: 28, // [desktop.hyprland.config.decoration].rounding
    blurStrength: 0.25, // [desktop.hyprland.hyprglass.presets.mios].blur_strength
    blurIterations: 2, // [desktop.hyprland.hyprglass.presets.mios].blur_iterations
    frostPx: hyprglassFrostPx(0.25, 2), // 4 x blur_strength x sqrt(blur_iterations), device px
    pageBlurPx: 20, // decoration.blur.size x presets.mios.blur_iterations (the Portal's pageBlur)
    tintColor: '#282262', // [colors].<presets.mios.dark.palette_tint = "bg">
    tintPct: 8, // 100 x [desktop.hyprland.hyprglass.presets.mios.dark].tint_alpha
    bevelColor: '#E7DFD3', // [colors].<presets.mios.dark.palette_bevel = "fg">
    bevelAlpha: 1, // [desktop.hyprland.hyprglass.presets.mios.dark].bevel_alpha
    bevelSizePx: 10, // [desktop.hyprland.hyprglass.presets.mios].bevel_size
    bevelStrength: 0.12, // [desktop.hyprland.hyprglass.presets.mios].bevel_strength
    bevelShadow: 0.12, // [desktop.hyprland.hyprglass.presets.mios].bevel_shadow
    bevelAngle: 0, // [desktop.hyprland.hyprglass.presets.mios].bevel_angle
    specularAngle: 0, // [desktop.hyprland.hyprglass.presets.mios].specular_angle
    specularStrength: 0.25, // RENDER-GAP [desktop.hyprland.hyprglass.presets.mios].specular_strength
    fresnelStrength: 0.18, // RENDER-GAP [desktop.hyprland.hyprglass.presets.mios].fresnel_strength
    fresnelColor: '#B7C9D7', // RENDER-GAP [colors].<presets.mios.dark.palette_fresnel = "subtle">
    fresnelAlpha: 1, // RENDER-GAP [desktop.hyprland.hyprglass.presets.mios.dark].fresnel_alpha
    edgePass: 1, // [desktop.hyprland.hyprglass.config].edge_pass
    edgePassWidthPx: 8, // RENDER-GAP [desktop.hyprland.hyprglass.config].edge_pass_width
    shadowColor: '#0A0A0A33', // [desktop.hyprland.config.decoration.shadow].color_inactive
    shadowSpreadPx: 10.08, // 0.28 x decoration.shadow.range
    shadowBlurPx: 20.16 // 2 x the spread
  },
  font: {
    family: 'GeistMono Nerd Font Mono', // [theme.font].family
    sizePx: 12, // [theme.font].size
    titleStepPx: 4 // [theme.shell].title_font_step_px
  },
  motion: {
    popupMs: 200, // [desktop.topbar].popup_ms
    // [desktop.hyprland].animations windowsIn: speed 4.5 (x 100 ms), bezier "default", popin 100%
    open: { ms: 450, bezier: HYPR_DEFAULT, style: 'popin', scaleFrom: 1 },
    // windowsOut: speed 5.5, bezier "linear", popin 100%
    close: { ms: 550, bezier: HYPR_LINEAR, style: 'popin', scaleFrom: 1 },
    // fadeIn: speed 4.5, bezier "default"
    fadeIn: { ms: 450, bezier: HYPR_DEFAULT, style: 'fade', scaleFrom: 1 },
    // fadeOut: speed 7.0, bezier "linear"
    fadeOut: { ms: 700, bezier: HYPR_LINEAR, style: 'fade', scaleFrom: 1 }
  },
  portal: {
    tabsMinWidthPx: 200, // [desktop.portal.gecko.layout].tabs_min_width_px
    chatMinWidthPx: 300, // [desktop.portal.gecko.layout].chat_min_width_px
    panelTransitionMs: 220, // [desktop.portal.gecko.layout].panel_transition_ms
    pinnedGapPx: 2, // [desktop.portal.gecko.layout].panel_pinned_gap_px
    pageMinPx: 400, // [desktop.portal.gecko.layout].panel_page_min_px
    pageLightPct: 45, // [desktop.portal.gecko.layout].panel_page_light_pct
    termShare: 0.382, // [desktop.portal.gecko.layout].term_share
    termMinHeightPx: 160, // [desktop.portal.gecko.layout].term_min_height_px
    termEnabled: true, // [desktop.portal.gecko.layout].term_enabled
    previewIntervalMs: 1000 // [nanokvm.ai_mode.layout].preview_interval_ms (how often the ground is re-drawn)
  },
  web: {
    raisedTintPct: 8 // RENDER-GAP [theme.web].raised_tint_pct
  },
  portalGlassCss: '', // RENDER-GAP [nanokvm.ai_mode].portal_glass (the renderer gives the tailnet URL)
  title: 'MiOS AI Mode', // [nanokvm.ai_mode].title
  source: 'defaults',
  missing: []
};

// ---------------------------------------------------------------- the panel layout numbers

export const MIOS = {
  tabsMinWidthPx: MIOS_SSOT_DEFAULTS.portal.tabsMinWidthPx,
  chatMinWidthPx: MIOS_SSOT_DEFAULTS.portal.chatMinWidthPx,
  pageMinPx: MIOS_SSOT_DEFAULTS.portal.pageMinPx,
  edgeMarginPx: MIOS_SSOT_DEFAULTS.design.gapPx,
  // the golden split ([desktop.portal.gecko.layout].term_share = 0.382)
  golden: MIOS_SSOT_DEFAULTS.portal.termShare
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

// ---------------------------------------------------------------- reading the render

type Obj = Record<string, unknown>;

function obj(v: unknown): Obj {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
}

function numOf(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return undefined;
}

// #RGB, #RRGGBB or #RRGGBBAA only: a rendered colour goes into CSS, so nothing else is let through.
const COLOUR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function colourOf(v: unknown): string | undefined {
  return typeof v === 'string' && COLOUR.test(v.trim()) ? v.trim() : undefined;
}

// The body of GET /api/mios/theme: the render itself, or the NanoKVM envelope {code, data}.
export function unwrapThemePayload(raw: unknown): Obj | null {
  const body = obj(raw);
  if (body.ui || body.theme) return body;
  const data = obj(body.data);
  if (data.ui || data.theme) return data;
  return null;
}

// The Portal glass stylesheet URL: https only (the viewer is https; http would be blocked as mixed
// content), a plain host, a path ending in glass.css, nothing that could break out of a CSS url("").
export function portalGlassUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return /^https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?\/[A-Za-z0-9._/-]*glass\.css$/.test(raw)
    ? raw
    : '';
}

// Merge a rendered /etc/mios/nanokvm-ai.json over the compiled-in defaults, key by key.
export function resolveMiosTheme(raw: unknown): MiosTheme {
  const site = unwrapThemePayload(raw);
  if (!site) {
    return { ...MIOS_SSOT_DEFAULTS, missing: [] };
  }

  const missing: string[] = [];
  const D = MIOS_SSOT_DEFAULTS;
  const num = (from: Obj, key: string, path: string, fallback: number, min = -Infinity) => {
    const v = numOf(from[key]);
    if (v === undefined || v < min) {
      missing.push(path);
      return fallback;
    }
    return v;
  };
  // RENDER-GAP keys: read when present, never reported missing
  const optNum = (from: Obj, key: string, fallback: number, min = -Infinity) => {
    const v = numOf(from[key]);
    return v === undefined || v < min ? fallback : v;
  };
  const colour = (from: Obj, key: string, path: string, fallback: string) => {
    const v = colourOf(from[key]);
    if (v === undefined) missing.push(path);
    return v ?? fallback;
  };
  const motion = (from: Obj, key: string, fallback: MiosMotion): MiosMotion => {
    const m = obj(from[key]);
    const ms = numOf(m.ms);
    const bz = Array.isArray(m.bezier) ? m.bezier.map(numOf) : [];
    const bezierOk = bz.length === 4 && bz.every((x) => x !== undefined);
    if (ms === undefined || !bezierOk) missing.push('ui.motion.' + key);
    return {
      ms: ms !== undefined && ms >= 0 ? ms : fallback.ms,
      bezier: bezierOk ? (bz as MiosBezier) : fallback.bezier,
      style: typeof m.style === 'string' && m.style ? m.style : fallback.style,
      scaleFrom: optNum(m, 'scale_from', fallback.scaleFrom, 0)
    };
  };

  const theme = obj(site.theme);
  const ui = obj(site.ui);
  const d = obj(ui.design);
  const g = obj(ui.glass);
  const st = obj(g.states);
  const pg = obj(ui.panel_glass);
  const f = obj(ui.font);
  const m = obj(ui.motion);
  const pl = obj(ui.portal_layout);
  const web = obj(ui.web);
  const gl = obj(ui.agent_glow);

  const fillPct = num(g, 'fill_opacity_pct', 'ui.glass.fill_opacity_pct', D.glass.fillPct, 0);
  const blurStrength = num(
    pg,
    'blur_strength',
    'ui.panel_glass.blur_strength',
    D.panelGlass.blurStrength,
    0
  );
  const blurIterations = num(
    pg,
    'blur_iterations',
    'ui.panel_glass.blur_iterations',
    D.panelGlass.blurIterations,
    0
  );
  // the rendered frost when present, else the hyprglass formula on the rendered preset
  const frostPx = optNum(pg, 'blur_px', hyprglassFrostPx(blurStrength, blurIterations), 0);

  const barPx = num(d, 'bar_px', 'ui.design.bar_px', D.design.barPx, 1);
  const insetPx = num(d, 'inset_px', 'ui.design.inset_px', D.design.insetPx, 0);

  return {
    colors: {
      bg: colour(theme, 'bg', 'theme.bg', D.colors.bg),
      fg: colour(theme, 'fg', 'theme.fg', D.colors.fg),
      accent: colour(theme, 'accent', 'theme.accent', D.colors.accent),
      accentBright: colourOf(theme.accent_bright) ?? D.colors.accentBright,
      cursor: colour(theme, 'cursor', 'theme.cursor', D.colors.cursor),
      success: colour(theme, 'success', 'theme.success', D.colors.success),
      warning: colour(theme, 'warning', 'theme.warning', D.colors.warning),
      error: colour(theme, 'error', 'theme.error', D.colors.error),
      info: colour(theme, 'info', 'theme.info', D.colors.info),
      muted: colour(theme, 'muted', 'theme.muted', D.colors.muted),
      subtle: colour(theme, 'subtle', 'theme.subtle', D.colors.subtle)
    },
    design: {
      barPx,
      insetPx,
      gapPx: num(d, 'gap_px', 'ui.design.gap_px', D.design.gapPx, 0),
      controlPx: optNum(d, 'control_px', barPx - 2 * insetPx, 1),
      radiusPx: num(d, 'radius_px', 'ui.design.radius_px', D.design.radiusPx, 0),
      panelRadiusPx: num(
        d,
        'panel_radius_px',
        'ui.design.panel_radius_px',
        D.design.panelRadiusPx,
        0
      ),
      panelPadPx: num(d, 'panel_pad_px', 'ui.design.panel_pad_px', D.design.panelPadPx, 0),
      hairlinePx: num(d, 'hairline_px', 'ui.design.hairline_px', D.design.hairlinePx, 0),
      cornerPower: num(d, 'corner_power', 'ui.design.corner_power', D.design.cornerPower, 2)
    },
    glass: {
      fillPct,
      outlinePct: num(
        g,
        'outline_opacity_pct',
        'ui.glass.outline_opacity_pct',
        D.glass.outlinePct,
        0
      ),
      focusedPct: optNum(st, 'focused_pct', fillPct, 0),
      tiledPct: optNum(st, 'tiled_pct', fillPct, 0),
      maximizedPct: optNum(st, 'maximized_pct', fillPct, 0),
      fullscreenPct: optNum(st, 'fullscreen_pct', fillPct, 0),
      decoBlurPx: num(g, 'blur_px', 'ui.glass.blur_px', D.glass.decoBlurPx, 0),
      saturate: num(g, 'saturate', 'ui.glass.saturate', D.glass.saturate, 0),
      brightness: num(g, 'brightness', 'ui.glass.brightness', D.glass.brightness, 0),
      contrast: num(g, 'contrast', 'ui.glass.contrast', D.glass.contrast, 0),
      shadowPx: num(g, 'shadow_px', 'ui.glass.shadow_px', D.glass.shadowPx, 0),
      hoverPct: num(g, 'hover_opacity_pct', 'ui.glass.hover_opacity_pct', D.glass.hoverPct, 0),
      selectionPct: num(
        g,
        'selection_opacity_pct',
        'ui.glass.selection_opacity_pct',
        D.glass.selectionPct,
        0
      ),
      surfacePct: num(
        g,
        'surface_opacity_pct',
        'ui.glass.surface_opacity_pct',
        D.glass.surfacePct,
        0
      )
    },
    panelGlass: {
      roundingPx: num(pg, 'rounding_px', 'ui.panel_glass.rounding_px', D.panelGlass.roundingPx, 0),
      blurStrength,
      blurIterations,
      frostPx,
      pageBlurPx: num(
        pg,
        'page_blur_px',
        'ui.panel_glass.page_blur_px',
        D.panelGlass.pageBlurPx,
        0
      ),
      tintColor: colour(pg, 'tint_color', 'ui.panel_glass.tint_color', D.panelGlass.tintColor),
      tintPct: num(pg, 'tint_pct', 'ui.panel_glass.tint_pct', D.panelGlass.tintPct, 0),
      bevelColor: colour(pg, 'bevel_color', 'ui.panel_glass.bevel_color', D.panelGlass.bevelColor),
      bevelAlpha: num(pg, 'bevel_alpha', 'ui.panel_glass.bevel_alpha', D.panelGlass.bevelAlpha, 0),
      bevelSizePx: num(
        pg,
        'bevel_size_px',
        'ui.panel_glass.bevel_size_px',
        D.panelGlass.bevelSizePx,
        0
      ),
      bevelStrength: num(
        pg,
        'bevel_strength',
        'ui.panel_glass.bevel_strength',
        D.panelGlass.bevelStrength,
        0
      ),
      bevelShadow: num(
        pg,
        'bevel_shadow',
        'ui.panel_glass.bevel_shadow',
        D.panelGlass.bevelShadow,
        0
      ),
      bevelAngle: num(pg, 'bevel_angle', 'ui.panel_glass.bevel_angle', D.panelGlass.bevelAngle),
      specularAngle: num(
        pg,
        'specular_angle',
        'ui.panel_glass.specular_angle',
        D.panelGlass.specularAngle
      ),
      specularStrength: optNum(pg, 'specular_strength', D.panelGlass.specularStrength, 0),
      fresnelStrength: optNum(pg, 'fresnel_strength', D.panelGlass.fresnelStrength, 0),
      fresnelColor: colourOf(pg.fresnel_color) ?? D.panelGlass.fresnelColor,
      fresnelAlpha: optNum(pg, 'fresnel_alpha', D.panelGlass.fresnelAlpha, 0),
      edgePass: num(pg, 'edge_pass', 'ui.panel_glass.edge_pass', D.panelGlass.edgePass, 0),
      edgePassWidthPx: optNum(pg, 'edge_pass_width_px', D.panelGlass.edgePassWidthPx, 0),
      shadowColor: colour(
        pg,
        'shadow_color',
        'ui.panel_glass.shadow_color',
        D.panelGlass.shadowColor
      ),
      shadowSpreadPx: num(
        pg,
        'shadow_spread_px',
        'ui.panel_glass.shadow_spread_px',
        D.panelGlass.shadowSpreadPx,
        0
      ),
      shadowBlurPx: num(
        pg,
        'shadow_blur_px',
        'ui.panel_glass.shadow_blur_px',
        D.panelGlass.shadowBlurPx,
        0
      )
    },
    font: {
      family:
        typeof f.family === 'string' && f.family.trim() && !/[;{}<>'"\\]/.test(f.family)
          ? f.family.trim()
          : (missing.push('ui.font.family'), D.font.family),
      sizePx: num(f, 'size_px', 'ui.font.size_px', D.font.sizePx, 1),
      titleStepPx: num(f, 'title_step_px', 'ui.font.title_step_px', D.font.titleStepPx, 0)
    },
    motion: {
      popupMs: num(m, 'popup_ms', 'ui.motion.popup_ms', D.motion.popupMs, 0),
      open: motion(m, 'open', D.motion.open),
      close: motion(m, 'close', D.motion.close),
      fadeIn: motion(m, 'fade_in', D.motion.fadeIn),
      fadeOut: motion(m, 'fade_out', D.motion.fadeOut)
    },
    portal: {
      tabsMinWidthPx: num(
        pl,
        'tabs_min_width_px',
        'ui.portal_layout.tabs_min_width_px',
        D.portal.tabsMinWidthPx,
        0
      ),
      chatMinWidthPx: num(
        pl,
        'chat_min_width_px',
        'ui.portal_layout.chat_min_width_px',
        D.portal.chatMinWidthPx,
        0
      ),
      panelTransitionMs: num(
        pl,
        'panel_transition_ms',
        'ui.portal_layout.panel_transition_ms',
        D.portal.panelTransitionMs,
        0
      ),
      pinnedGapPx: num(
        pl,
        'panel_pinned_gap_px',
        'ui.portal_layout.panel_pinned_gap_px',
        D.portal.pinnedGapPx,
        0
      ),
      pageMinPx: num(
        pl,
        'panel_page_min_px',
        'ui.portal_layout.panel_page_min_px',
        D.portal.pageMinPx,
        0
      ),
      pageLightPct: num(
        pl,
        'panel_page_light_pct',
        'ui.portal_layout.panel_page_light_pct',
        D.portal.pageLightPct,
        1
      ),
      termShare: optNum(pl, 'term_share', D.portal.termShare, 0),
      termMinHeightPx: optNum(pl, 'term_min_height_px', D.portal.termMinHeightPx, 0),
      termEnabled: pl.term_enabled !== false,
      previewIntervalMs: optNum(
        obj(ui.layout),
        'preview_interval_ms',
        D.portal.previewIntervalMs,
        100
      )
    },
    web: {
      raisedTintPct: optNum(web, 'raised_tint_pct', D.web.raisedTintPct, 0)
    },
    glow: (() => {
      // RENDER-GAP: a render from before agent_glow existed draws the ring from this theme's own palette
      const cs = Array.isArray(gl.colors) ? gl.colors.map(colourOf) : [];
      const palette =
        cs.length >= 2 && cs.every((x) => x !== undefined) ? (cs as string[]) : undefined;
      const width = optNum(gl, 'width_px', D.glow.widthPx, 0.5);
      return {
        enabled: gl.enabled !== false,
        colors: palette ?? [
          colourOf(theme.cursor) ?? D.colors.cursor,
          colourOf(theme.accent_bright) ?? D.colors.accentBright,
          colourOf(theme.accent) ?? D.colors.accent
        ],
        widthPx: width,
        periodMs: optNum(gl, 'period_ms', D.glow.periodMs, 100),
        bloomPx: optNum(gl, 'bloom_px', 3 * width, 0),
        pausedAlphaPct: Math.min(100, optNum(gl, 'paused_alpha_pct', D.glow.pausedAlphaPct, 0))
      };
    })(),
    portalGlassCss: portalGlassUrl(ui.portal_glass_css),
    title: typeof site.title === 'string' && site.title.trim() ? site.title.trim() : D.title,
    source: 'ssot',
    missing
  };
}

// ---------------------------------------------------------------- the glass, as CSS

const px = (v: number) => `${round(v)}px`;
const pct = (v: number) => `${round(v)}%`;
const ms = (v: number) => `${round(v)}ms`;

function round(v: number) {
  return Math.round(v * 1e4) / 1e4;
}

export function cssBezier(b: MiosBezier) {
  return `cubic-bezier(${b.map(round).join(', ')})`;
}

// #RRGGBBAA (Hyprland's rgba) as a CSS colour every engine takes.
export function cssColour(hex: string) {
  const h = hex.replace('#', '');
  if (h.length !== 8) return hex;
  const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
  return `rgba(${n(0)}, ${n(2)}, ${n(4)}, ${round(n(6) / 255)})`;
}

// The light along the edge of a window (the hyprglass bevel ring), as the Portal's miosEdgeLight and
// the MiOS AI Mode page draw it: a soft ring bevel_size wide, lit from bevel_angle (clockwise from the
// top) in the bevel colour at bevel_strength x bevel_alpha and shaded opposite at bevel_shadow; drawn
// twice when the edge pass is on (once in the glass, once over the window's content). A circle whose
// quarters are the corners; border-image nine-slices it at the rounding.
export function edgeLightSvg(g: MiosTheme['panelGlass']) {
  const radius = g.roundingPx;
  const size = g.bevelSizePx;
  if (!(radius > 0) || !(size > 0)) return '';
  const passes = 1 + g.edgePass;
  const side = 2 * radius + 1;
  const ease = (part: number) => (part >= 1 ? 1 : part * part * (3 - 2 * part));
  const ring = Array.from({ length: Math.round(size) + 1 }, (_, at) => {
    const offset = round(1 - (size - at) / (side / 2));
    const opacity = round(ease((4 * (size - at)) / size) * ease(at / (0.75 * size)));
    return `<stop offset="${offset}" stop-opacity="${opacity}"/>`;
  });
  const turn = g.bevelAngle ? ` gradientTransform="rotate(${round(g.bevelAngle)} 0.5 0.5)"` : '';
  const layer = (name: string, strength: number, colour: string, ends: [number, number]) =>
    `<linearGradient id="${name}" x2="0" y2="1"${turn}>${ends
      .map(
        (end, at) =>
          `<stop offset="${at}" ${colour} stop-opacity="${round(end * passes * strength)}"/>`
      )
      .join('')}</linearGradient><rect width="${side}" height="${side}" fill="url(#${name})"/>`;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}">` +
    `<radialGradient id="ring">${ring.join('')}</radialGradient>` +
    `<mask id="edge" mask-type="alpha"><rect width="${side}" height="${side}" fill="url(#ring)"/></mask>` +
    `<g mask="url(#edge)">` +
    layer('shade', g.bevelShadow, '', [0, 1]) +
    layer('light', g.bevelStrength * g.bevelAlpha, `stop-color="${g.bevelColor}"`, [1, 0]) +
    `</g></svg>`;
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}

// Every custom property of the MiOS glass, from one resolved theme. src/assets/styles/mios.css holds
// the same properties with the compiled-in defaults (tests/mios-theme.test.ts keeps the two equal);
// the shell sets these on <html> once GET /api/mios/theme has answered.
export function miosCssVars(t: MiosTheme): Record<string, string> {
  const c = t.colors;
  const d = t.design;
  const g = t.glass;
  const pg = t.panelGlass;
  const mo = t.motion;
  const light = pg.specularAngle; // one light: the specular streak
  return {
    // [colors]
    '--mios-bg': c.bg,
    '--mios-fg': c.fg,
    '--mios-accent': c.accent,
    '--mios-accent-bright': c.accentBright,
    '--mios-cursor': c.cursor,
    '--mios-success': c.success,
    '--mios-warning': c.warning,
    '--mios-error': c.error,
    '--mios-info': c.info,
    '--mios-muted': c.muted,
    '--mios-subtle': c.subtle,

    // [theme.shell] geometry, [desktop.hyprland.config.decoration].rounding
    '--mios-bar': px(d.barPx),
    '--mios-inset': px(d.insetPx),
    '--mios-gap': px(d.gapPx),
    '--mios-control': px(d.controlPx),
    '--mios-radius': px(d.radiusPx),
    '--mios-panel-radius': px(d.panelRadiusPx),
    '--mios-panel-pad': px(d.panelPadPx),
    '--mios-hairline': px(d.hairlinePx),
    // corner_power n as corner-shape superellipse(log2 n): 2 (circular) is superellipse(1)
    '--mios-corner-k': String(round(Math.log2(d.cornerPower))),

    // [theme.font] (the device does not ship the font: the browser falls back to its own monospace)
    '--mios-font-family': `'${t.font.family}', 'Geist Mono', ui-monospace, monospace`,
    '--mios-font-size': px(t.font.sizePx),
    '--mios-title-size': px(t.font.sizePx + t.font.titleStepPx),

    // [desktop.portal.gecko.layout]
    '--mios-pinned-gap': px(t.portal.pinnedGapPx),
    '--mios-panel-ms': ms(t.portal.panelTransitionMs),
    '--mios-page-light': String(round(t.portal.pageLightPct / 100)),
    '--mios-page-light-inv': String(round(100 / t.portal.pageLightPct)),

    // motion: [desktop.topbar].popup_ms and the [desktop.hyprland] window animations
    '--mios-popup-ms': ms(mo.popupMs),
    '--mios-ease': cssBezier(mo.open.bezier),
    '--mios-open-ms': ms(mo.open.ms),
    '--mios-open-scale': String(round(mo.open.scaleFrom)),
    '--mios-close-ms': ms(mo.close.ms),
    '--mios-close-ease': cssBezier(mo.close.bezier),
    '--mios-fade-in-ms': ms(mo.fadeIn.ms),
    '--mios-fade-in-ease': cssBezier(mo.fadeIn.bezier),
    '--mios-fade-out-ms': ms(mo.fadeOut.ms),
    '--mios-fade-out-ease': cssBezier(mo.fadeOut.bezier),

    // [theme.shell] alphas + [theme.shell.glass_states] + [desktop.portal] + [theme.web]
    '--mios-fill-pct': pct(g.fillPct),
    '--mios-focused-pct': pct(g.focusedPct),
    '--mios-tiled-pct': pct(g.tiledPct),
    '--mios-maximized-pct': pct(g.maximizedPct),
    '--mios-fullscreen-pct': pct(g.fullscreenPct),
    '--mios-outline-pct': pct(g.outlinePct),
    '--mios-hover-pct': pct(g.hoverPct),
    '--mios-selection-pct': pct(g.selectionPct),
    '--mios-surface-pct': pct(g.surfacePct),
    '--mios-raised-pct': pct(t.web.raisedTintPct),
    '--mios-deco-blur': px(g.decoBlurPx),
    '--mios-saturate': String(round(g.saturate)),
    '--mios-brightness': String(round(g.brightness)),
    '--mios-contrast': String(round(g.contrast)),

    // [desktop.hyprland.hyprglass] "mios" preset: frost, tint, light, edge pass; decoration shadow
    '--mios-frost': String(round(pg.frostPx)),
    '--mios-page-blur': px(pg.pageBlurPx),
    '--mios-tint': `color-mix(in srgb, ${pg.tintColor} ${pct(pg.tintPct)}, transparent)`,
    '--mios-specular-angle': `${round(light)}deg`,
    // the pane and the edge pass each draw the term: strength x (1 + edge_pass), as the bevel ring
    '--mios-specular-alpha': pct(100 * pg.specularStrength * (1 + pg.edgePass)),
    '--mios-specular-color': pg.bevelColor,
    '--mios-fresnel-color': `color-mix(in srgb, ${pg.fresnelColor} ${pct(
      100 * pg.fresnelStrength * pg.fresnelAlpha * (1 + pg.edgePass)
    )}, transparent)`,
    '--mios-edge-width': px(pg.edgePassWidthPx),
    '--mios-bevel-size': px(pg.bevelSizePx),
    '--mios-bevel-shade': `rgba(0, 0, 0, ${round(pg.bevelShadow * (1 + pg.edgePass))})`,
    '--mios-light-x': String(round(Math.sin((pg.bevelAngle * Math.PI) / 180))),
    '--mios-light-y': String(round(-Math.cos((pg.bevelAngle * Math.PI) / 180))),
    '--mios-shadow-color': cssColour(pg.shadowColor),
    '--mios-shadow-spread': px(pg.shadowSpreadPx),
    '--mios-shadow-blur': px(pg.shadowBlurPx),
    '--mios-edge-slice': String(round(pg.roundingPx)),
    '--mios-edge-light': `url("${edgeLightSvg(pg)}")`,

    // [nanokvm.ai_mode.agent_glow]: the ring cycles the palette round the frame once per period
    // the stops alone: the stage builds the conic-gradient where its angle animates (a var() inside a custom
    // property resolves where it is declared, so a gradient declared here would never turn)
    '--mios-glow-stops': [...t.glow.colors, t.glow.colors[0]].join(', '),
    '--mios-glow-width': px(t.glow.widthPx),
    '--mios-glow-bloom': px(t.glow.bloomPx),
    '--mios-glow-ms': ms(t.glow.periodMs),
    '--mios-glow-on': t.glow.enabled ? '1' : '0',
    '--mios-glow-paused': String(round(t.glow.pausedAlphaPct / 100))
  };
}

// Apply a resolved theme to a style declaration (document.documentElement.style).
export function applyMiosTheme(
  style: { setProperty: (k: string, v: string) => void },
  t: MiosTheme
) {
  for (const [k, v] of Object.entries(miosCssVars(t))) {
    style.setProperty(k, v);
  }
}
