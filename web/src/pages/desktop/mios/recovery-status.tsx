import { useTranslation } from 'react-i18next';

import * as api from '@/api/vm.ts';
import {
  classificationTone,
  parseRecoveryStatus,
  pulsesText,
  resolutionText,
  RecoveryStatus as Status
} from '@/lib/mios-firmware.ts';
import { sectionVisible } from '@/lib/mios-poller.ts';

import { usePolledEndpoint } from './use-polled-endpoint.ts';

const POLL_MS = 2000;

// The HDMI recovery watchdog's view of the input: classification, resolution and the hot-plug
// pulses spent. Hidden on a 404 and on servers that only report `enabled`.
export const RecoveryStatus = () => {
  const { t } = useTranslation();

  const recovery = usePolledEndpoint<Status | null>(
    api.getHdmiRecovery,
    parseRecoveryStatus,
    () => POLL_MS
  );

  const s = recovery.data;
  if (!sectionVisible(recovery.supported, s) || !s) return null;

  return (
    <div className="mios-card" aria-label={t('mios.recovery.title')}>
      <div className="flex items-center justify-between">
        <span className="text-neutral-300">{t('mios.recovery.classification')}</span>
        <span className="mios-chip" data-tone={classificationTone(s.classification)} role="status">
          {t(`mios.recovery.class.${s.classification}`)}
        </span>
      </div>
      <div className="flex items-center justify-between">
        <span className="text-neutral-300">{t('mios.recovery.input')}</span>
        <span className="mios-chip">{resolutionText(s.width, s.height)}</span>
      </div>
      <div className="flex items-center justify-between">
        <span className="text-neutral-300">{t('mios.recovery.episode')}</span>
        <span
          className="mios-chip"
          data-tone={
            s.maxPulsesPerEpisode > 0 && s.episodePulses >= s.maxPulsesPerEpisode
              ? 'error'
              : undefined
          }
        >
          {pulsesText(s)}
        </span>
      </div>
      <div className="flex items-center justify-between">
        <span className="text-neutral-300">{t('mios.recovery.total')}</span>
        <span className="mios-chip">{s.totalPulses}</span>
      </div>
      {!s.enabled && <span className="text-xs text-neutral-400">{t('mios.recovery.off')}</span>}
    </div>
  );
};
