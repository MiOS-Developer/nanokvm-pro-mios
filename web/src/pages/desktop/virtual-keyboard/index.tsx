import { useEffect, useRef, useState } from 'react';
import { AppleOutlined, WindowsOutlined } from '@ant-design/icons';
import clsx from 'clsx';
import { useAtom } from 'jotai';
import { XIcon } from 'lucide-react';
import { KeyboardReact as Keyboard, KeyboardButtonTheme } from 'react-simple-keyboard';
import { Drawer } from 'vaul';

import 'react-simple-keyboard/build/css/index.css';
import '@/assets/styles/keyboard.css';

import { ConfigProvider, Segmented, Select, theme } from 'antd';
import { useTranslation } from 'react-i18next';
import { useMediaQuery } from 'react-responsive';

import { getKeycode, getModifierBit } from '@/lib/keymap.ts';
import * as storage from '@/lib/localstorage.ts';
import { comboReports, KEY_COMBOS, KeyCombo } from '@/lib/mios-firmware.ts';
import { client, MessageEvent } from '@/lib/websocket.ts';
import { isKeyboardOpenAtom } from '@/jotai/keyboard.ts';

import {
  doubleKeys,
  keyboardArrowsOptions,
  keyboardControlPadOptions,
  keyboardOptions,
  modifierKeys,
  specialKeyMap
} from './virtual-keys.ts';

// '{controlleft}' -> 'Ctrl', for the sticky-modifier chips
function stickyLabel(key: string) {
  const name = key.replace(/[{}]/g, '').replace(/(left|right)$/, '');
  const labels: Record<string, string> = {
    control: 'Ctrl',
    shift: 'Shift',
    alt: 'Alt',
    meta: 'Meta',
    win: 'Win'
  };
  return labels[name] ?? name;
}

type VirtualKeyboardProps = {
  // docked: the full keyboard sits under the video in the MiOS layout (no drawer)
  docked?: boolean;
};

export const VirtualKeyboard = ({ docked = false }: VirtualKeyboardProps) => {
  const { t } = useTranslation();
  const isBigScreen = useMediaQuery({ minWidth: 850 });

  const [isKeyboardOpen, setIsKeyboardOpen] = useAtom(isKeyboardOpenAtom);

  const [keyboardLayout, setKeyboardLayout] = useState('default');
  const [keyboardSystem, setKeyboardSystem] = useState('win');
  const [keyboardLanguage, setKeyboardLanguage] = useState('en');
  const [activeModifierKeys, setActiveModifierKeys] = useState<string[]>([]);

  const keyboardRef = useRef<any>(null);

  const systems = [
    { value: 'win', icon: <WindowsOutlined /> },
    { value: 'mac', icon: <AppleOutlined /> }
  ];

  const languages = [
    { value: 'en', label: 'English' },
    { value: 'fr', label: 'French' },
    { value: 'ru', label: 'Russian' }
  ];

  useEffect(() => {
    const system = storage.getKeyboardSystem();
    if (system && ['win', 'mac'].includes(system)) {
      setKeyboardSystem(system);
    }

    const language = storage.getKeyboardLanguage();
    if (language && languages.some((lng) => lng.value === language)) {
      setKeyboardLanguage(language);
    }
  }, []);

  useEffect(() => {
    const layoutMap = new Map([
      ['en', 'default'],
      ['ru', 'rus'],
      ['fr', 'azerty']
    ]);

    if (keyboardLanguage === 'en' && keyboardSystem === 'mac') {
      setKeyboardLayout('mac');
      return;
    }

    if (layoutMap.has(keyboardLanguage)) {
      setKeyboardLayout(layoutMap.get(keyboardLanguage)!);
      return;
    }

    setKeyboardLayout('default');
  }, [keyboardSystem, keyboardLanguage]);

  // Press key
  function onKeyPress(key: string) {
    if (modifierKeys.includes(key)) {
      if (activeModifierKeys.includes(key)) {
        sendModifierKeyDown();
        sendModifierKeyUp();
      } else {
        setActiveModifierKeys([...activeModifierKeys, key]);
      }
      return;
    }

    sendKeydown(key);
  }

  // Release key
  function onKeyReleased(key: string) {
    if (modifierKeys.includes(key)) {
      return;
    }

    sendKeyup();
  }

  // Send all keys
  function sendKeydown(key: string) {
    const code = getKeyboardCode(key);
    if (!code) {
      console.log('unknown code: ', key);
      return;
    }

    const modifier = sendModifierKeyDown();

    send(modifier, code);
  }

  function getKeyboardCode(key: string) {
    // AZERTY: swap A↔Q and Z↔W on French physical positions
    if (keyboardLanguage === 'fr' && key.endsWith('_azerty')) {
      const base = key.replace('_azerty', '');
      if (base === 'KeyA') return getKeycode('KeyQ');
      if (base === 'KeyQ') return getKeycode('KeyA');
      if (base === 'KeyZ') return getKeycode('KeyW');
      if (base === 'KeyW') return getKeycode('KeyZ');
      // all other labels use their own code
      return getKeycode(base);
    }

    // Russian: Key*_rus use same physical positions as QWERTY → strip _rus and use base code
    if (keyboardLanguage === 'ru' && key.endsWith('_rus')) {
      const base = key.replace('_rus', '');
      return getKeycode(base);
    }

    const specialKey = specialKeyMap.get(key);
    if (specialKey) {
      return getKeycode(specialKey);
    }

    return getKeycode(key);
  }

  // Release all keys
  function sendKeyup() {
    sendModifierKeyUp();
    send(0, 0);
  }

  // Send modifier keys
  function sendModifierKeyDown() {
    let modifier = 0;

    activeModifierKeys.forEach((modifierKey) => {
      const key = specialKeyMap.get(modifierKey)!;

      modifier |= getModifierBit(key)!;
      const code = getKeycode(key)!;

      send(modifier, code);
    });

    return modifier;
  }

  // Release modifier keys
  function sendModifierKeyUp() {
    if (activeModifierKeys.length === 0) return;

    activeModifierKeys.forEach(() => {
      send(0, 0);
    });

    setActiveModifierKeys([]);
  }

  function send(modifier: number, code: number) {
    const data = new Uint8Array([MessageEvent.Keyboard, modifier, 0, code, 0, 0, 0, 0, 0]);
    client.send(data);
  }

  // A combo from the combos row: its reports go out over the same keyboard path, spaced so the
  // host sees the modifiers held while the key is tapped. Latched (sticky) modifiers stay latched.
  function sendCombo(combo: KeyCombo) {
    let at = 0;
    comboReports(combo).forEach((report) => {
      at += report.delayMs;
      setTimeout(() => send(report.modifier, report.code), at);
    });
  }

  // Drop the latched (sticky) modifiers without sending a key.
  function releaseModifiers() {
    setActiveModifierKeys([]);
    send(0, 0);
  }

  function selectSystem(system: string) {
    setKeyboardSystem(system);
    storage.setKeyboardSystem(system);
  }

  function selectLanguage(language: string) {
    setKeyboardLanguage(language);
    storage.setKeyboardLanguage(language);
  }

  function getButtonTheme(): KeyboardButtonTheme[] {
    const theme = [{ class: 'hg-double', buttons: doubleKeys.join(' ') }];

    if (activeModifierKeys.length > 0) {
      const buttons = activeModifierKeys.join(' ');
      theme.push({ class: 'hg-highlight', buttons });
    }

    return theme;
  }

  const keyboards = (
    <div data-vaul-no-drag className="keyboardContainer w-full">
      {/* main keyboard */}
      <Keyboard
        buttonTheme={getButtonTheme()}
        keyboardRef={(r) => (keyboardRef.current = r)}
        onKeyPress={onKeyPress}
        onKeyReleased={onKeyReleased}
        layoutName={keyboardLayout}
        {...keyboardOptions}
      />

      {/* control keyboard */}
      {isBigScreen && (
        <div className="controlArrows">
          <Keyboard
            onKeyPress={onKeyPress}
            onKeyReleased={onKeyReleased}
            {...keyboardControlPadOptions}
          />

          <Keyboard
            onKeyPress={onKeyPress}
            onKeyReleased={onKeyReleased}
            {...keyboardArrowsOptions}
          />
        </div>
      )}
    </div>
  );

  const selectors = (
    <div className="flex items-center space-x-5">
      <Select
        size="small"
        style={{ minWidth: 90 }}
        defaultValue={keyboardLanguage}
        options={languages}
        onChange={selectLanguage}
      />

      {keyboardLanguage === 'en' && (
        <Segmented size="small" options={systems} value={keyboardSystem} onChange={selectSystem} />
      )}
    </div>
  );

  if (docked) {
    if (!isKeyboardOpen) return null;

    return (
      <div className="mios-keyboard-dock mios-glass" role="region" aria-label={t('keyboard.virtual')}>
        <div className="mios-phead">
          <span className="mios-title">{t('keyboard.virtual')}</span>
          {selectors}
          <button
            type="button"
            className="mios-icon-btn"
            aria-label={t('mios.keyboard.close')}
            onClick={() => setIsKeyboardOpen(false)}
          >
            <XIcon size={16} />
          </button>
        </div>

        <div className="mios-combos" role="toolbar" aria-label={t('mios.keyboard.combos')}>
          {KEY_COMBOS.map((combo) => (
            <button
              key={combo.id}
              type="button"
              className="mios-combo"
              title={t('mios.keyboard.sendCombo', { combo: combo.label })}
              onClick={() => sendCombo(combo)}
            >
              {combo.label}
            </button>
          ))}
          <span className="mios-combos-sticky" role="status">
            {activeModifierKeys.length > 0 ? (
              <>
                <span>{t('mios.keyboard.sticky')}</span>
                {activeModifierKeys.map((key) => (
                  <span key={key} className="mios-chip" data-tone="warn">
                    {stickyLabel(key)}
                  </span>
                ))}
                <button type="button" className="mios-combo" onClick={releaseModifiers}>
                  {t('mios.keyboard.release')}
                </button>
              </>
            ) : (
              <span className="text-neutral-400">{t('mios.keyboard.stickyHint')}</span>
            )}
          </span>
        </div>

        {keyboards}
      </div>
    );
  }

  return (
    <Drawer.Root open={isKeyboardOpen} onOpenChange={setIsKeyboardOpen} modal={false}>
      <Drawer.Portal>
        <Drawer.Content
          className={clsx(
            'fixed bottom-0 left-0 right-0 z-[999] mx-auto overflow-hidden rounded bg-white outline-none',
            isBigScreen ? 'w-[820px]' : 'w-[650px]'
          )}
        >
          <Drawer.Title className="m-0">
            <div className="flex items-center justify-between px-3 py-2">
              <ConfigProvider
                theme={{
                  algorithm: theme.defaultAlgorithm
                }}
              >
                {selectors}
              </ConfigProvider>

              <div className="flex w-[100px] items-center justify-end">
                <div
                  className="flex h-[20px] w-[20px] cursor-pointer items-center justify-center rounded text-neutral-600 hover:bg-neutral-300 hover:text-white"
                  onClick={() => setIsKeyboardOpen(false)}
                >
                  <XIcon size={18} />
                </div>
              </div>
            </div>
          </Drawer.Title>

          <div className="h-px flex-shrink-0 border-b bg-neutral-300" />

          {keyboards}
        </Drawer.Content>
        <Drawer.Overlay />
      </Drawer.Portal>
    </Drawer.Root>
  );
};
