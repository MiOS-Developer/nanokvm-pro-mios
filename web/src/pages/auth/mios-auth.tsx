import { ReactNode } from 'react';

import { MIOS_THEME_PUBLIC_URL, useMiosTheme } from '@/pages/desktop/mios/use-mios-theme.ts';

import '@/assets/styles/mios.css';

// The MiOS frame of the auth pages (login, change password): the Hokusai SSOT palette as the ground
// and the shell's window glass (specular streak + bevel ring) as the card. The theme comes from
// GET /api/mios/theme/public (the device's SSOT render, no login needed); without it the compiled-in
// SSOT defaults of mios.css hold. Presentation only: the pages keep their own forms and logic.
export const MiosAuthFrame = ({
  children,
  wide = false,
  onWordmarkClick
}: {
  children: ReactNode;
  wide?: boolean;
  onWordmarkClick?: (el: HTMLElement) => void;
}) => {
  useMiosTheme(MIOS_THEME_PUBLIC_URL);

  return (
    <div className="mios-auth">
      <MiosWave />
      <div className="mios-glass mios-auth-card" data-wide={wide ? 'true' : undefined}>
        <div className="mios-auth-brand">
          <span
            id="logo"
            className="mios-wordmark"
            role="img"
            aria-label="MiOS"
            onClick={(evt) => {
              evt.preventDefault();
              onWordmarkClick?.(evt.currentTarget);
            }}
          >
            MiOS
          </span>
          <span className="mios-auth-sub">KVM</span>
        </div>
        <div className="mios-auth-body">{children}</div>
      </div>
    </div>
  );
};

// The ground: the palette's indigo with two wave crests (accent, accent-bright) and the cursor sun, so the
// glass has light to frost. Decoration only.
const MiosWave = () => (
  <svg
    className="mios-auth-wave"
    viewBox="0 0 1600 1000"
    preserveAspectRatio="xMidYMid slice"
    aria-hidden="true"
  >
    <circle className="mios-auth-sun" cx="1220" cy="250" r="120" />
    <path
      className="mios-auth-crest-back"
      d="M0 690 C 180 560 330 520 470 600 C 560 650 610 560 700 520 C 860 450 1010 560 1120 640 C 1260 740 1440 640 1600 600 L1600 1000 L0 1000 Z"
    />
    <path
      className="mios-auth-crest"
      d="M0 800 C 120 700 260 640 380 700 C 470 745 520 690 560 640 C 640 600 720 610 800 640 C 880 670 980 690 1080 740 C 1220 810 1400 760 1600 720 L1600 1000 L0 1000 Z"
    />
  </svg>
);
