import { useCallback, useEffect, useRef } from 'react';
import { isAxiosError } from 'axios';
import { PrimitiveAtom, useAtom } from 'jotai';

import * as api from '@/api/vm.ts';
import { parseHdmiToggle } from '@/lib/mios-firmware.ts';
import { hdmiPassthroughAtom, hdmiRecoveryAtom, HdmiToggleState } from '@/jotai/hdmi.ts';

type Response = Awaited<ReturnType<typeof api.getHdmiPassthrough>>;

type Endpoint = {
  atom: PrimitiveAtom<HdmiToggleState>;
  get: () => Promise<Response>;
  set: (enabled: boolean) => Promise<Response>;
};

const endpoints: Record<'recovery' | 'passthrough', Endpoint> = {
  recovery: {
    atom: hdmiRecoveryAtom,
    get: api.getHdmiRecovery,
    set: api.setHdmiRecovery
  },
  passthrough: {
    atom: hdmiPassthroughAtom,
    get: api.getHdmiPassthrough,
    set: api.setHdmiPassthrough
  }
};

// one request in flight per endpoint, shared by every component that shows the toggle
const pending = new Map<string, Promise<void>>();
// toggles started per endpoint: a background re-read that began before the latest toggle is stale
const toggles: Record<'recovery' | 'passthrough', number> = { recovery: 0, passthrough: 0 };

function isNotFound(err: unknown) {
  return isAxiosError(err) && err.response?.status === 404;
}

// A HDMI switch shared by the HUD and the side panel. A 404 marks the endpoint unsupported (the
// caller hides the switch); any other error leaves it shown with its last known state.
// pollMs > 0 re-reads the state while mounted: the capture assist switches loop-out by itself
// (off while engaged, the saved value on restore), so a value read once goes stale.
export function useHdmiToggle(kind: 'recovery' | 'passthrough', pollMs = 0) {
  const endpoint = endpoints[kind];
  const [state, setState] = useAtom(endpoint.atom);

  const refresh = useCallback(() => {
    const running = pending.get(kind);
    if (running) return running;

    setState((s) => ({ ...s, loading: true }));

    const request = endpoint
      .get()
      .then((rsp) => {
        if (rsp.code !== 0) {
          console.log(rsp.msg);
          setState((s) => ({ ...s, supported: true, loading: false }));
          return;
        }
        setState({ supported: true, enabled: parseHdmiToggle(rsp.data), loading: false });
      })
      .catch((err) => {
        setState((s) => ({
          ...s,
          supported: isNotFound(err) ? false : s.supported,
          loading: false
        }));
      })
      .finally(() => {
        pending.delete(kind);
      });

    pending.set(kind, request);
    return request;
  }, [kind, endpoint, setState]);

  // ask once per mounted component, and only while nobody has an answer yet
  const askedRef = useRef(false);
  useEffect(() => {
    if (askedRef.current || state.supported !== null) return;
    askedRef.current = true;
    refresh();
  }, [state.supported, refresh]);

  // A background re-read: no loading state (the switch would show its spinner every pollMs), and
  // its answer is dropped when a toggle started after it or is still in flight, so a GET that read
  // the old value never overwrites the operator's choice.
  const poll = useCallback(() => {
    if (pending.get(kind)) return;
    const startedAt = toggles[kind];
    const request = endpoint
      .get()
      .then((rsp) => {
        if (rsp.code !== 0 || toggles[kind] !== startedAt) return;
        const enabled = parseHdmiToggle(rsp.data);
        setState((s) => (s.loading || toggles[kind] !== startedAt ? s : { ...s, supported: true, enabled }));
      })
      .catch((err) => {
        if (isNotFound(err)) setState((s) => ({ ...s, supported: false }));
      })
      .finally(() => {
        pending.delete(kind);
      });
    pending.set(kind, request);
  }, [kind, endpoint, setState]);

  const loadingRef = useRef(state.loading);
  useEffect(() => {
    loadingRef.current = state.loading;
  }, [state.loading]);
  useEffect(() => {
    if (!pollMs || state.supported === false) return;
    const timer = window.setInterval(() => {
      if (!document.hidden && !loadingRef.current) poll();
    }, pollMs);
    return () => window.clearInterval(timer);
  }, [pollMs, state.supported, poll]);

  const toggle = useCallback(() => {
    if (state.loading) return;
    const next = !state.enabled;
    toggles[kind] += 1;

    setState((s) => ({ ...s, loading: true }));

    endpoint
      .set(next)
      .then((rsp) => {
        if (rsp.code !== 0) {
          console.log(rsp.msg);
          setState((s) => ({ ...s, loading: false }));
          return;
        }
        setState((s) => ({ ...s, enabled: next, loading: false }));
      })
      .catch((err) => {
        setState((s) => ({
          ...s,
          supported: isNotFound(err) ? false : s.supported,
          loading: false
        }));
      });
  }, [kind, state.enabled, state.loading, endpoint, setState]);

  return { ...state, refresh, toggle };
}
