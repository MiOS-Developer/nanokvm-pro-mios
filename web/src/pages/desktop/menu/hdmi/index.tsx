import { Divider } from 'antd';
import { useAtomValue } from 'jotai';
import { MonitorCogIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { hdmiPassthroughAtom, hdmiRecoveryAtom } from '@/jotai/hdmi.ts';
import { MenuItem } from '@/components/menu-item.tsx';

import { HdmiPassthroughSwitch, HdmiRecoverySwitch } from './switches.tsx';

export const Hdmi = () => {
  const { t } = useTranslation();

  const recovery = useAtomValue(hdmiRecoveryAtom);
  const passthrough = useAtomValue(hdmiPassthroughAtom);
  const isUnavailable = recovery.supported === false && passthrough.supported === false;

  const content = (
    <div className="flex w-[300px] flex-col">
      <div className="flex items-center justify-between px-1">
        <span className="text-base font-bold text-neutral-300">{t('mios.hdmi.title')}</span>
      </div>

      <Divider style={{ margin: '10px 0 12px 0' }} />

      <div className="flex flex-col space-y-4 px-1">
        <HdmiRecoverySwitch />
        <HdmiPassthroughSwitch />
        {isUnavailable && (
          <span className="text-xs text-neutral-400">{t('mios.hdmi.unavailable')}</span>
        )}
      </div>
    </div>
  );

  return (
    <MenuItem title={t('mios.hdmi.title')} icon={<MonitorCogIcon size={18} />} content={content} />
  );
};
