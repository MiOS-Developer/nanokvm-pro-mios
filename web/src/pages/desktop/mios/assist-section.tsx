import { useState } from 'react';
import { Switch, Tooltip } from 'antd';
import { CircleAlertIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import * as api from '@/api/vm.ts';
import { AssistState, assistSavedText, formatClock, parseAssistState } from '@/lib/mios-firmware.ts';
import { sectionVisible } from '@/lib/mios-poller.ts';

import { usePolledEndpoint } from './use-polled-endpoint.ts';

const ACTIVE_POLL_MS = 1500;
const IDLE_POLL_MS = 4000;

// Capture assist: while the host shows no usable picture (firmware / POST) the server switches the
// receiver to a firmware-friendly EDID and loop-out, and restores the saved ones once a stable
// picture is back. The switch, the saved values and the live transition log. Hidden on a 404.
export const AssistSection = () => {
  const { t } = useTranslation();

  const assist = usePolledEndpoint<AssistState>(api.getHdmiAssist, parseAssistState, (s) =>
    s?.enabled ? ACTIVE_POLL_MS : IDLE_POLL_MS
  );

  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  if (!sectionVisible(assist.supported, assist.data) || !assist.data) return null;
  const state = assist.data;

  async function toggle() {
    if (saving) return;
    setSaving(true);
    setMessage(null);
    try {
      const rsp = await api.setHdmiAssist(!state.enabled);
      if (rsp.code !== 0) setMessage(rsp.msg || t('mios.assist.failed'));
    } catch (err) {
      setMessage(err instanceof Error ? err.message : t('mios.assist.failed'));
    } finally {
      await assist.refresh();
      setSaving(false);
    }
  }

  // only while the assist holds a saved state to restore (never "- · loop-out off" when idle)
  const savedText = assistSavedText(state, {
    loopout: t('mios.assist.loopout'),
    on: t('mios.assist.on'),
    off: t('mios.assist.off')
  });

  return (
    <>
      <div className="mios-section-title">{t('mios.assist.title')}</div>
      <div className="mios-card">
        <div className="flex items-center justify-between space-x-4">
          <div className="flex min-w-0 flex-col space-y-0.5">
            <div className="flex items-center space-x-2">
              <span>{t('mios.assist.switch')}</span>
              <Tooltip
                title={t('mios.assist.tip')}
                className="cursor-pointer text-neutral-500"
                styles={{ root: { maxWidth: '360px' } }}
              >
                <CircleAlertIcon size={14} />
              </Tooltip>
            </div>
            <span className="text-xs text-neutral-400">{t('mios.assist.desc')}</span>
          </div>
          <Switch
            checked={state.enabled}
            loading={saving}
            onChange={toggle}
            aria-label={t('mios.assist.switch')}
          />
        </div>

        {state.enabled && (
          <div className="flex items-center justify-between">
            <span className="text-neutral-300">{t('mios.assist.state')}</span>
            <span className="mios-chip" data-tone={state.active ? 'warn' : 'ok'} role="status">
              {state.active ? t('mios.assist.active') : t('mios.assist.idle')}
            </span>
          </div>
        )}

        {savedText !== null && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-neutral-300">{t('mios.assist.saved')}</span>
            <span className="mios-chip mios-truncate" title={savedText}>
              {savedText}
            </span>
          </div>
        )}

        {(message || assist.error) && (
          <div className="mios-note" data-tone="error">
            {message ?? assist.error}
          </div>
        )}
      </div>

      <div className="mios-section-title">{t('mios.assist.log')}</div>
      <div className="mios-card mios-log" role="log" aria-live="polite">
        {state.log.length === 0 ? (
          <span className="text-xs text-neutral-400">{t('mios.assist.logEmpty')}</span>
        ) : (
          state.log.map((entry, i) => (
            <div key={`${entry.at}-${i}`} className="mios-log-row">
              <span className="mios-log-at">{formatClock(entry.at)}</span>
              <span className="mios-log-reason">{entry.reason}</span>
              {entry.detail && <span className="mios-log-detail">{entry.detail}</span>}
            </div>
          ))
        )}
      </div>
    </>
  );
};
