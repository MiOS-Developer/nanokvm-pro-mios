import { useEffect } from 'react';
import { atom, useAtom } from 'jotai';

import { applyMiosTheme, MIOS_SSOT_DEFAULTS, MiosTheme, resolveMiosTheme } from '@/lib/mios-theme.ts';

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

export function useMiosTheme(url: string = MIOS_THEME_URL) {
  const [theme, setTheme] = useAtom(miosThemeAtom);

  useEffect(() => {
    let live = true;
    setDevicePx();
    void loadTheme(url).then((t) => {
      if (!live) return;
      applyMiosTheme(document.documentElement.style, t);
      document.documentElement.dataset.miosTheme = t.source;
      if (t.missing.length) {
        console.warn('MiOS theme: keys missing from the SSOT render, defaults used:', t.missing.join(', '));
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
