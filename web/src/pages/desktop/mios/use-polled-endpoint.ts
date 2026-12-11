import { useCallback, useEffect, useRef, useState } from 'react';
import { isAxiosError } from 'axios';

import { createPoller, Poller, PollResponse, PollSnapshot } from '@/lib/mios-poller.ts';

export type PolledEndpoint<T> = PollSnapshot<T> & {
  refresh: () => Promise<void>;
};

function httpStatus(err: unknown) {
  return isAxiosError(err) ? err.response?.status : undefined;
}

// Polls a GET endpoint of the MiOS panels (loop: lib/mios-poller.ts). The delay is asked again
// after every answer, so a caller can poll fast while something runs and slowly while idle. A 404
// stops the polling and marks the endpoint unsupported. Polling pauses while the tab is hidden.
export function usePolledEndpoint<T>(
  get: () => Promise<PollResponse>,
  parse: (data: unknown) => T,
  delayMs: (data: T | null) => number
): PolledEndpoint<T> {
  const [snapshot, setSnapshot] = useState<PollSnapshot<T>>({
    supported: null,
    data: null,
    error: null
  });

  // the latest callbacks, so the poll loop does not restart on every render
  const fns = useRef({ get, parse, delayMs });
  useEffect(() => {
    fns.current = { get, parse, delayMs };
  });

  const poller = useRef<Poller | null>(null);

  useEffect(() => {
    const p = createPoller<T>({
      get: () => fns.current.get(),
      parse: (data) => fns.current.parse(data),
      delayMs: (data) => fns.current.delayMs(data),
      onChange: setSnapshot,
      statusOf: httpStatus,
      isHidden: () => document.hidden
    });
    poller.current = p;
    p.start();
    return () => {
      p.stop();
      poller.current = null;
    };
  }, []);

  const refresh = useCallback(async () => {
    await poller.current?.refresh();
  }, []);

  return { ...snapshot, refresh };
}
