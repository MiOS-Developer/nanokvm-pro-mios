import { useEffect, useRef } from 'react';

// The ground under a pinned layout (the Portal's .mios-ground, the AI Mode page's #mios-ground): the
// desktop's own picture drawn under the whole window, so a pinned panel's glass frosts the desktop as
// a floating one does. The frame is drawn where the stage shows it, and beyond the stage its light
// runs on, blurred at page_blur_px. It is re-drawn once per `intervalMs` while the tab is visible;
// it reads the video element the stage already shows and never opens a stream of its own.
export const Ground = ({ pageBlurPx, intervalMs }: { pageBlurPx: number; intervalMs: number }) => {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    function source(): { el: HTMLVideoElement | HTMLCanvasElement | HTMLImageElement; w: number; h: number } | null {
      const stage = document.querySelector('.mios-stage');
      if (!stage) return null;
      for (const el of stage.querySelectorAll<HTMLVideoElement | HTMLCanvasElement | HTMLImageElement>(
        'video, canvas, img'
      )) {
        if (el instanceof HTMLVideoElement && el.videoWidth > 0 && el.readyState >= 2) {
          return { el, w: el.videoWidth, h: el.videoHeight };
        }
        if (el instanceof HTMLCanvasElement && el.width > 0 && el.height > 0) {
          return { el, w: el.width, h: el.height };
        }
        if (el instanceof HTMLImageElement && el.complete && el.naturalWidth > 0) {
          return { el, w: el.naturalWidth, h: el.naturalHeight };
        }
      }
      return null;
    }

    function draw() {
      if (!canvas || !ctx || document.hidden) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2) / 2; // a blurred ground needs no full resolution
      const W = Math.max(1, Math.round(window.innerWidth * dpr));
      const H = Math.max(1, Math.round(window.innerHeight * dpr));
      if (canvas.width !== W || canvas.height !== H) {
        canvas.width = W;
        canvas.height = H;
      }
      const src = source();
      const stage = document.querySelector('.mios-stage')?.getBoundingClientRect();
      if (!src || !stage) {
        ctx.clearRect(0, 0, W, H);
        return;
      }
      try {
        // the light runs on: the frame, covering the window, blurred twice as far
        const cover = Math.max(W / src.w, H / src.h);
        ctx.filter = `blur(${pageBlurPx * 2 * dpr}px)`;
        ctx.drawImage(src.el, (W - src.w * cover) / 2, (H - src.h * cover) / 2, src.w * cover, src.h * cover);
        // the frame where the stage shows it (object-fit: contain), blurred at page_blur_px
        const fit = Math.min(stage.width / src.w, stage.height / src.h);
        const w = src.w * fit;
        const h = src.h * fit;
        ctx.filter = `blur(${pageBlurPx * dpr}px)`;
        ctx.drawImage(
          src.el,
          (stage.left + (stage.width - w) / 2) * dpr,
          (stage.top + (stage.height - h) / 2) * dpr,
          w * dpr,
          h * dpr
        );
        ctx.filter = 'none';
      } catch {
        /* a frame that cannot be drawn leaves the last ground */
      }
    }

    draw();
    const timer = window.setInterval(draw, Math.max(250, intervalMs));
    window.addEventListener('resize', draw);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('resize', draw);
    };
  }, [pageBlurPx, intervalMs]);

  return <canvas ref={ref} className="mios-ground" aria-hidden="true" />;
};
