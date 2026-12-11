import { useCallback, useEffect, useRef } from 'react';
import { isAxiosError } from 'axios';
import { PrimitiveAtom, useAtom } from 'jotai';

import * as api from '@/api/vm.ts';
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

function isNotFound(err: unknown) {
  return isAxiosError(err) && err.response?.status === 404;
}

// A HDMI switch shared by the HUD and the side panel. A 404 marks the endpoint unsupported (the
// caller hides the switch); any other error leaves it shown with its last known state.
export function useHdmiToggle(kind: 'recovery' | 'passthrough') {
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
        setState({ supported: true, enabled: !!rsp.data?.enabled, loading: false });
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

  const toggle = useCallback(() => {
    if (state.loading) return;
    const next = !state.enabled;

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
  }, [state.enabled, state.loading, endpoint, setState]);

  return { ...state, refresh, toggle };
}
