import { useEffect } from 'react';
import { atom, useAtom } from 'jotai';

import { applyMiosTheme, MIOS_SSOT_DEFAULTS, MiosTheme, resolveMiosTheme } from '@/lib/mios-theme.ts';

// The MiOS theme of the desktop view: GET /api/mios/theme (the device's rendered
// /etc/mios/nanokvm-ai.json, from mios.toml), else the compiled-in SSOT defaults. Applied as custom
// properties on <html>, which src/assets/styles/mios.css reads.
export const miosThemeAtom = atom<MiosTheme>(MIOS_SSOT_DEFAULTS);

let loaded: Promise<MiosTheme> | null = null;

function loadTheme(): Promise<MiosTheme> {
  if (!loaded) {
    loaded = fetch('/api/mios/theme', {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    })
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
      .then((body) => resolveMiosTheme(body));
  }
  return loaded;
}

// hyprglass' frost is a sigma in DEVICE px: a CSS px is devicePixelRatio of them.
function setDevicePx() {
  const dpr = window.devicePixelRatio || 1;
  document.documentElement.style.setProperty('--mios-device-px', `${1 / dpr}px`);
}

export function useMiosTheme() {
  const [theme, setTheme] = useAtom(miosThemeAtom);

  useEffect(() => {
    let live = true;
    setDevicePx();
    void loadTheme().then((t) => {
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
  }, [setTheme]);

  return theme;
}
