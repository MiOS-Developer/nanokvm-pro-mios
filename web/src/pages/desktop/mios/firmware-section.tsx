import { useEffect, useState } from 'react';
import { InputNumber, Modal } from 'antd';
import { CpuIcon, LoaderCircleIcon, RotateCcwIcon, SquareIcon, TimerIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import * as api from '@/api/hid.ts';
import {
  FIRMWARE_ACTIONS,
  FirmwareAction,
  firmwareRequest,
  FirmwareStatus,
  HOLD_S,
  INTERVAL_MS,
  keyLabel,
  parseFirmwareStatus,
  planFirmwareRun,
  remainingSeconds
} from '@/lib/mios-firmware.ts';

import { usePolledEndpoint } from './use-polled-endpoint.ts';

// poll fast while a macro runs (count-down), slowly while idle
const RUNNING_POLL_MS = 1000;
const IDLE_POLL_MS = 5000;

// The "Firmware / BIOS" tools: reset the host and hold the firmware setup / boot-menu key through
// POST, or hold a key without resetting. Hidden when the server has no firmware macro (404).
export const FirmwareSection = () => {
  const { t } = useTranslation();
  const [modal, modalContext] = Modal.useModal();

  const status = usePolledEndpoint<FirmwareStatus>(
    api.getFirmwareMacro,
    parseFirmwareStatus,
    (s) => (s?.running ? RUNNING_POLL_MS : IDLE_POLL_MS)
  );

  const [holdSeconds, setHoldSeconds] = useState<number>(HOLD_S.default);
  const [intervalMs, setIntervalMs] = useState<number>(INTERVAL_MS.default);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  const running = status.data?.running === true;

  // a local clock for the count-down between polls
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [running]);

  if (status.supported !== true) return null;

  async function start(action: FirmwareAction) {
    setBusy(true);
    setMessage(null);
    try {
      const rsp = await api.startFirmwareMacro(firmwareRequest(action, holdSeconds, intervalMs));
      if (rsp.code !== 0) setMessage(rsp.msg || t('mios.firmware.failed'));
    } catch (err) {
      setMessage(err instanceof Error ? err.message : t('mios.firmware.failed'));
    } finally {
      setBusy(false);
      status.refresh();
    }
  }

  function run(action: FirmwareAction) {
    const plan = planFirmwareRun(action, { busy, running });
    if (plan === 'ignore') return;
    if (plan === 'start') {
      start(action);
      return;
    }

    const key = keyLabel(action.key);
    modal.confirm({
      title: t('mios.firmware.confirmTitle'),
      content: t('mios.firmware.confirmBody', { key, seconds: holdSeconds }),
      okText: t('mios.firmware.confirmOk'),
      okButtonProps: { danger: true },
      cancelText: t('mios.firmware.cancel'),
      onOk: () => start(action)
    });
  }

  async function cancel() {
    setBusy(true);
    try {
      const rsp = await api.cancelFirmwareMacro();
      if (rsp.code !== 0) setMessage(rsp.msg || t('mios.firmware.failed'));
    } catch (err) {
      setMessage(err instanceof Error ? err.message : t('mios.firmware.failed'));
    } finally {
      setBusy(false);
      status.refresh();
    }
  }

  const left = status.data ? remainingSeconds(status.data, now) : null;

  return (
    <div className="mios-list" aria-label={t('mios.firmware.title')}>
      {modalContext}
      <div className="mios-section-title">{t('mios.firmware.title')}</div>

      <div className="mios-fw-inputs">
        <label>
          <span>{t('mios.firmware.hold')}</span>
          <InputNumber
            size="small"
            min={HOLD_S.min}
            max={HOLD_S.max}
            value={holdSeconds}
            disabled={running}
            onChange={(v) => setHoldSeconds(v ?? HOLD_S.default)}
            addonAfter="s"
            aria-label={t('mios.firmware.hold')}
          />
        </label>
        <label>
          <span>{t('mios.firmware.interval')}</span>
          <InputNumber
            size="small"
            min={INTERVAL_MS.min}
            max={INTERVAL_MS.max}
            step={10}
            value={intervalMs}
            disabled={running}
            onChange={(v) => setIntervalMs(v ?? INTERVAL_MS.default)}
            addonAfter="ms"
            aria-label={t('mios.firmware.interval')}
          />
        </label>
      </div>

      {FIRMWARE_ACTIONS.map((action) => {
        const active = running && status.data?.key === action.key;
        return (
          <button
            key={action.id}
            type="button"
            className="mios-row"
            aria-pressed={active}
            disabled={busy || running}
            onClick={() => run(action)}
          >
            <span className="mios-ico">
              {action.reset ? <RotateCcwIcon size={16} /> : <CpuIcon size={16} />}
            </span>
            <span className="mios-label">{t(action.label)}</span>
            {action.reset && <span className="mios-hint">{t('mios.firmware.resets')}</span>}
          </button>
        );
      })}

      {running && status.data && (
        <div className="mios-card mios-fw-running" role="status">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5">
              <LoaderCircleIcon size={14} className="animate-spin" />
              {t('mios.firmware.holding', { key: keyLabel(status.data.key) })}
            </span>
            {left !== null && (
              <span className="mios-chip" data-tone="warn">
                <TimerIcon size={12} />
                {t('mios.firmware.left', { seconds: left })}
              </span>
            )}
          </div>
          {status.data.holdS > 0 && left !== null && (
            <div className="mios-meter" aria-hidden>
              <div style={{ width: `${100 - (left / status.data.holdS) * 100}%` }} />
            </div>
          )}
          <button type="button" className="mios-row mios-danger" disabled={busy} onClick={cancel}>
            <span className="mios-ico">
              <SquareIcon size={14} />
            </span>
            <span className="mios-label">{t('mios.firmware.cancelMacro')}</span>
          </button>
        </div>
      )}

      {(message || status.error) && (
        <div className="mios-note" data-tone="error">
          {message ?? status.error}
        </div>
      )}
    </div>
  );
};
