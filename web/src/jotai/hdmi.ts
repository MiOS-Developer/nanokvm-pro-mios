import { atom } from 'jotai';

export type HdmiToggleState = {
  // null = not asked yet; false = the server has no such endpoint (404)
  supported: boolean | null;
  enabled: boolean;
  loading: boolean;
};

const initial: HdmiToggleState = { supported: null, enabled: false, loading: false };

// HDMI signal recovery (GET/POST /api/vm/hdmi/recovery)
export const hdmiRecoveryAtom = atom<HdmiToggleState>(initial);

// HDMI passthrough (GET/POST /api/vm/hdmi/passthrough)
export const hdmiPassthroughAtom = atom<HdmiToggleState>(initial);
