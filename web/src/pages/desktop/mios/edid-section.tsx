import { useEffect, useState } from 'react';
import { CheckIcon, LoaderCircleIcon, TriangleAlertIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import * as api from '@/api/vm.ts';
import { sectionVisible } from '@/lib/mios-poller.ts';

import { usePolledEndpoint } from './use-polled-endpoint.ts';

// The presets the server knows (server/service/vm/edid.go EDIDMap + edid_presets). The DVI preset
// is the firmware-friendly one: 1080p60, no audio / HDMI extensions.
const PRESETS = [
  { key: 'nanokvm-pro-1920x1080-60-dvi', label: '1920 × 1080 · 60 Hz', badge: 'DVI · BIOS' },
  { key: 'nanokvm-pro-1920x1080-60', label: '1920 × 1080 · 60 Hz' },
  { key: 'nanokvm-pro-2560x1440-60', label: '2560 × 1440 · 60 Hz' },
  { key: 'nanokvm-pro-3440x1440-60', label: '3440 × 1440 · 60 Hz' },
  { key: 'nanokvm-pro-3840x2160-30', label: '3840 × 2160 · 30 Hz' },
  { key: 'nanokvm-pro-3840x2160-39', label: '3840 × 2160 · 39 Hz' }
];

const POLL_MS = 5000;

type EdidState = { edid: string; loopoutOn: boolean; note: string };

function parseEdid(data: unknown): EdidState {
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  return {
    edid: typeof d.edid === 'string' ? d.edid : '',
    loopoutOn: d.loopoutOn === true,
    note: typeof d.note === 'string' ? d.note : ''
  };
}

// EDID presets and custom EDIDs, with the server's loop-out merge warning. Hidden on a 404.
export const EdidSection = () => {
  const { t } = useTranslation();

  const current = usePolledEndpoint<EdidState>(api.getEdid, parseEdid, () => POLL_MS);

  const [custom, setCustom] = useState<string[]>([]);
  const [switching, setSwitching] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    api
      .getCustomEdidList()
      .then((rsp) => {
        if (rsp.code === 0 && Array.isArray(rsp.data?.edidList)) setCustom(rsp.data.edidList);
      })
      .catch(() => {});
  }, []);

  if (!sectionVisible(current.supported, current.data) || !current.data) return null;
  const state = current.data;

  async function select(key: string) {
    if (switching || key === state.edid) return;
    setSwitching(key);
    setMessage(null);
    try {
      const rsp = await api.updateEdid(key);
      if (rsp.code !== 0) setMessage(rsp.msg || t('mios.edid.failed'));
    } catch (err) {
      setMessage(err instanceof Error ? err.message : t('mios.edid.failed'));
    } finally {
      await current.refresh();
      setSwitching(null);
    }
  }

  const rows = [
    ...PRESETS,
    ...custom.map((file) => ({ key: file, label: file.replace(/\.bin$/i, ''), badge: 'custom' }))
  ];

  return (
    <>
      <div className="mios-section-title">{t('mios.edid.title')}</div>
      <div className="mios-list" role="radiogroup" aria-label={t('mios.edid.title')}>
        {rows.map((row) => {
          const selected = row.key === state.edid;
          return (
            <button
              key={row.key}
              type="button"
              role="radio"
              aria-checked={selected}
              className="mios-row"
              disabled={!!switching}
              title={row.key}
              onClick={() => select(row.key)}
            >
              <span className="mios-ico">
                {switching === row.key ? (
                  <LoaderCircleIcon size={14} className="animate-spin" />
                ) : (
                  selected && <CheckIcon size={14} />
                )}
              </span>
              <span className="mios-label">{row.label}</span>
              {'badge' in row && row.badge && <span className="mios-hint">{row.badge}</span>}
            </button>
          );
        })}
      </div>

      {state.edid && !rows.some((r) => r.key === state.edid) && (
        <div className="mios-note">{t('mios.edid.current', { edid: state.edid })}</div>
      )}

      {state.loopoutOn && (
        <div className="mios-note" data-tone="warn" role="alert">
          <TriangleAlertIcon size={14} />
          <span>{state.note || t('mios.edid.loopoutWarning')}</span>
        </div>
      )}

      {message && (
        <div className="mios-note" data-tone="error">
          {message}
        </div>
      )}
    </>
  );
};
