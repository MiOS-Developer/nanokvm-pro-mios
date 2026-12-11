/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      // MiOS theme layer: the values are CSS variables set in src/assets/styles/mios.css
      // from the MiOS design SSOT (mios.toml [colors], [theme.shell], [desktop.portal.*]).
      colors: {
        mios: {
          bg: 'var(--mios-bg)',
          fg: 'var(--mios-fg)',
          accent: 'var(--mios-accent)',
          'accent-bright': 'var(--mios-accent-bright)',
          cursor: 'var(--mios-cursor)',
          success: 'var(--mios-success)',
          warning: 'var(--mios-warning)',
          error: 'var(--mios-error)',
          muted: 'var(--mios-muted)',
          subtle: 'var(--mios-subtle)',
          surface: 'var(--mios-surface)',
          glass: 'var(--mios-glass-fill)',
          hover: 'var(--mios-hover-fill)',
          select: 'var(--mios-select-fill)'
        }
      },
      borderRadius: {
        'mios-window': 'var(--mios-corner-window)',
        'mios-pinned': 'var(--mios-corner-pinned)',
        'mios-panel': 'var(--mios-panel-radius)',
        'mios-inner': 'var(--mios-corner-inner)',
        'mios-bar': 'var(--mios-corner-bar)'
      },
      spacing: {
        'mios-bar': 'var(--mios-bar)',
        'mios-control': 'var(--mios-control)',
        'mios-inset': 'var(--mios-inset)',
        'mios-gap': 'var(--mios-gap)'
      },
      backdropBlur: {
        mios: 'var(--mios-blur)'
      },
      transitionDuration: {
        'mios-panel': 'var(--mios-panel-ms)',
        'mios-popup': 'var(--mios-popup-ms)'
      },
      transitionTimingFunction: {
        mios: 'var(--mios-ease)'
      }
    }
  },
  plugins: [],
  corePlugins: {
    preflight: false
  }
};
