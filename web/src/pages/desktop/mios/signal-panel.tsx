import { useAtomValue } from 'jotai';
import { useTranslation } from 'react-i18next';

import { VideoStatus } from '@/types';
import { videoModeAtom, videoParametersAtom, videoStatusAtom } from '@/jotai/screen.ts';

import { HdmiPassthroughSwitch, HdmiRecoverySwitch } from '../menu/hdmi/switches.tsx';
import { HdmiCapture } from '../menu/settings/device/hdmi-capture.tsx';
import { AssistSection } from './assist-section.tsx';
import { EdidSection } from './edid-section.tsx';
import { RecoveryStatus } from './recovery-status.tsx';

// loop-out follows the capture assist (off while engaged, restored after), so the switch re-reads it
const PASSTHROUGH_POLL_MS = 4000;

function statusOf(status: VideoStatus): { key: string; tone: 'ok' | 'warn' | 'error' } {
  switch (status) {
    case VideoStatus.Normal:
      return { key: 'mios.signal.normal', tone: 'ok' };
    case VideoStatus.NoImage:
      return { key: 'mios.signal.noImage', tone: 'warn' };
    case VideoStatus.VencError:
      return { key: 'mios.signal.vencError', tone: 'error' };
    case VideoStatus.ImageBufferFull:
      return { key: 'mios.signal.bufferFull', tone: 'warn' };
    case VideoStatus.InconsistentVideoMode:
      return { key: 'mios.signal.inconsistent', tone: 'warn' };
    default:
      return { key: 'mios.signal.unknown', tone: 'warn' };
  }
}

// The right-hand panel: what the HDMI receiver sees, the HDMI switches, the recovery watchdog's
// status, capture assist with its transition log, and the EDID presets.
export const SignalPanel = () => {
  const { t } = useTranslation();

  const videoStatus = useAtomValue(videoStatusAtom);
  const videoMode = useAtomValue(videoModeAtom);
  const videoParameters = useAtomValue(videoParametersAtom);

  const status = statusOf(videoStatus);

  return (
    <>
      <div className="mios-card">
        <div className="flex items-center justify-between">
          <span className="text-neutral-300">{t('mios.signal.status')}</span>
          <span className="mios-chip" data-tone={status.tone} role="status">
            {t(status.key)}
          </span>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-neutral-300">{t('mios.signal.mode')}</span>
          <span className="mios-chip">{videoMode ?? '-'}</span>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-neutral-300">{t('mios.signal.rotation')}</span>
          <span className="mios-chip">
            {videoParameters.rotation}° · ×{videoParameters.scale}
          </span>
        </div>
      </div>

      <div className="mios-section-title">{t('mios.hdmi.title')}</div>
      <div className="mios-card">
        <HdmiRecoverySwitch />
        <HdmiPassthroughSwitch pollMs={PASSTHROUGH_POLL_MS} />
        <HdmiCapture />
      </div>

      <RecoveryStatus />

      <AssistSection />

      <EdidSection />

      {videoStatus !== VideoStatus.Normal && (
        <div className="mios-card text-xs text-neutral-300">{t('mios.signal.noSignalHint')}</div>
      )}
    </>
  );
};
