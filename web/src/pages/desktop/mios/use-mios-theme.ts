import { useEffect } from 'react';
import { atom, useAtom } from 'jotai';

import {
  applyMiosTheme,
  MIOS_SSOT_DEFAULTS,
  MiosTheme,
  resolveMiosTheme
} from '@/lib/mios-theme.ts';

// The MiOS theme of the desktop view: GET /api/mios/theme (the device's rendered
// /etc/mios/nanokvm-ai.json, from mios.toml), else the compiled-in SSOT defaults. Applied as custom
// properties on <html>, which src/assets/styles/mios.css reads.
export const miosThemeAtom = atom<MiosTheme>(MIOS_SSOT_DEFAULTS);

// GET /api/mios/theme needs the NanoKVM login; the login page reads /api/mios/theme/public (the same
// filtered render, served without a login).
export const MIOS_THEME_URL = '/api/mios/theme';
export const MIOS_THEME_PUBLIC_URL = '/api/mios/theme/public';

const loaded = new Map<string, Promise<MiosTheme>>();

function loadTheme(url: string): Promise<MiosTheme> {
  let p = loaded.get(url);
  if (!p) {
    p = fetch(url, {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    })
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
      .then((body) => resolveMiosTheme(body));
    loaded.set(url, p);
  }
  return p;
}

// hyprglass' frost is a sigma in DEVICE px: a CSS px is devicePixelRatio of them.
function setDevicePx() {
  const dpr = window.devicePixelRatio || 1;
  document.documentElement.style.setProperty('--mios-device-px', `${1 / dpr}px`);
}

// The Portal's shared glass (MiOS #223, /portal/glass.css): imported into a cascade LAYER, so its
// --mh-* properties reach the page while its own rules lose to this page's unlayered ones. Once its
// glass properties resolve, <html data-portal-glass="on"> switches mios.css to the Portal glass; if the
// Portal can't be reached the compiled-in glass stays.
export const PORTAL_GLASS_STYLE_ID = 'mios-portal-glass';

export function loadPortalGlass(href: string, doc: Document = document): void {
  const root = doc.documentElement;
  const old = doc.getElementById(PORTAL_GLASS_STYLE_ID);
  if (!href) {
    old?.remove();
    delete root.dataset.portalGlass;
    return;
  }
  if (old && old.dataset.href === href) return;
  old?.remove();
  const style = doc.createElement('style');
  style.id = PORTAL_GLASS_STYLE_ID;
  style.dataset.href = href;
  style.textContent = `@import url("${href}") layer(mios-portal);`;
  const check = () => {
    const ok = getComputedStyle(root).getPropertyValue('--mh-g-filter').trim() !== '';
    if (ok) root.dataset.portalGlass = 'on';
    else delete root.dataset.portalGlass;
  };
  style.addEventListener('load', check);
  style.addEventListener('error', check);
  doc.head.appendChild(style);
  window.setTimeout(check, 4000); // a browser that fires no load for an @import
}

export function useMiosTheme(url: string = MIOS_THEME_URL) {
  const [theme, setTheme] = useAtom(miosThemeAtom);

  useEffect(() => {
    let live = true;
    setDevicePx();
    void loadTheme(url).then((t) => {
      if (!live) return;
      applyMiosTheme(document.documentElement.style, t);
      loadPortalGlass(t.portalGlassCss);
      document.documentElement.dataset.miosTheme = t.source;
      if (t.missing.length) {
        console.warn(
          'MiOS theme: keys missing from the SSOT render, defaults used:',
          t.missing.join(', ')
        );
      }
      setTheme(t);
    });

    const dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    dprQuery.addEventListener?.('change', setDevicePx);
    window.addEventListener('resize', setDevicePx);
    return () => {
      live = false;
      dprQuery.removeEventListener?.('change', setDevicePx);
      window.removeEventListener('resize', setDevicePx);
    };
  }, [setTheme, url]);

  return theme;
}
