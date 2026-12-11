import { Switch, Tooltip } from 'antd';
import { CircleAlertIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useHdmiToggle } from './use-hdmi-toggle.ts';

type SwitchRowProps = {
  title: string;
  description: string;
  tip?: string;
  checked: boolean;
  loading: boolean;
  onChange: () => void;
};

const SwitchRow = ({ title, description, tip, checked, loading, onChange }: SwitchRowProps) => (
  <div className="flex items-center justify-between space-x-4">
    <div className="flex min-w-0 flex-col space-y-0.5">
      <div className="flex items-center space-x-2">
        <span>{title}</span>
        {tip && (
          <Tooltip
            title={tip}
            className="cursor-pointer text-neutral-500"
            placement="top"
            styles={{ root: { maxWidth: '360px' } }}
          >
            <CircleAlertIcon size={14} />
          </Tooltip>
        )}
      </div>
      <span className="text-xs text-neutral-400">{description}</span>
    </div>

    <Switch checked={checked} loading={loading} onChange={onChange} />
  </div>
);

// HDMI signal recovery: hidden when the server answers 404 (an older NanoKVM server).
export const HdmiRecoverySwitch = () => {
  const { t } = useTranslation();
  const recovery = useHdmiToggle('recovery');

  if (recovery.supported === false) return null;

  return (
    <SwitchRow
      title={t('mios.hdmi.recovery')}
      description={t('mios.hdmi.recoveryDesc')}
      tip={t('mios.hdmi.recoveryTip')}
      checked={recovery.enabled}
      loading={recovery.loading}
      onChange={recovery.toggle}
    />
  );
};

// pollMs > 0 keeps the switch in step with loop-out changes made by the capture assist.
export const HdmiPassthroughSwitch = ({ pollMs = 0 }: { pollMs?: number }) => {
  const { t } = useTranslation();
  const passthrough = useHdmiToggle('passthrough', pollMs);

  if (passthrough.supported === false) return null;

  return (
    <SwitchRow
      title={t('settings.device.passthrough.title')}
      description={t('settings.device.passthrough.description')}
      tip={t('settings.device.passthrough.tip')}
      checked={passthrough.enabled}
      loading={passthrough.loading}
      onChange={passthrough.toggle}
    />
  );
};
