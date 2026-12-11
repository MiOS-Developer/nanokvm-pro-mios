// The poll loop behind the MiOS panels' usePolledEndpoint hook, without React or axios, so the
// hide-on-404 rule can be tested with node:test (see web/tests/mios-poller.test.ts).

export type PollResponse = { code: number; msg: string; data: unknown };

export type PollSnapshot<T> = {
  // null = not answered yet; false = the server has no such endpoint (HTTP 404): hide its UI
  supported: boolean | null;
  data: T | null;
  // the last server message of a failed request (code != 0 or a non-404 error)
  error: string | null;
};

export type PollerOptions<T> = {
  get: () => Promise<PollResponse>;
  parse: (data: unknown) => T;
  delayMs: (data: T | null) => number;
  onChange: (snapshot: PollSnapshot<T>) => void;
  // HTTP status of a rejected request (undefined when it has none, e.g. a network error)
  statusOf: (err: unknown) => number | undefined;
  isHidden?: () => boolean;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

export type Poller = {
  start: () => void;
  stop: () => void;
  refresh: () => Promise<void>;
};

// A section is shown only once its GET has answered with data; a 404 hides it for good.
export function sectionVisible(supported: boolean | null, data: unknown): boolean {
  return supported === true && data !== null && data !== undefined;
}

// Polls a GET endpoint. The delay is asked again after every answer. An HTTP 404 marks the
// endpoint unsupported and stops the loop; any other failure keeps polling. Paused while hidden.
export function createPoller<T>(opts: PollerOptions<T>): Poller {
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const isHidden = opts.isHidden ?? (() => false);

  const snap: PollSnapshot<T> = { supported: null, data: null, error: null };
  let alive = false;
  let timer: unknown = null;

  const emit = () => opts.onChange({ ...snap });

  const refresh = async () => {
    try {
      const rsp = await opts.get();
      if (!alive) return;
      snap.supported = true;
      if (rsp.code !== 0) {
        snap.error = rsp.msg || `code ${rsp.code}`;
      } else {
        snap.data = opts.parse(rsp.data);
        snap.error = null;
      }
    } catch (err) {
      if (!alive) return;
      if (opts.statusOf(err) === 404) {
        snap.supported = false;
      } else {
        snap.error = err instanceof Error ? err.message : String(err);
      }
    }
    emit();
  };

  const schedule = () => {
    if (!alive || snap.supported === false) return;
    timer = setTimer(tick, opts.delayMs(snap.data));
  };

  const tick = async () => {
    timer = null;
    if (!isHidden()) await refresh();
    schedule();
  };

  return {
    start() {
      if (alive) return;
      alive = true;
      void tick();
    },
    stop() {
      alive = false;
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
    refresh
  };
}
