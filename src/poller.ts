// One shared alert check per browser tab and label filter.
// - Panels with the same filter share one request instead of each sending their own.
// - No checks while the tab is hidden; one check right away when it becomes visible again.
// - Waits longer when Grafana is slow or failing (see nextDelayMs).
// No Grafana imports: the fetch function and environment are injected, so this is unit-testable.
import type { AmAlert } from './types';
import { filterKey, nextDelayMs } from './logic.ts';

export interface Subscriber {
  /** This panel's wanted interval in ms (read on every scheduling, so option changes apply). */
  intervalMs: () => number;
  onResult: (alerts: AmAlert[]) => void;
  onError: (message: string) => void;
}

export interface PollerEnv {
  fetch: (filter: string) => Promise<AmAlert[]>;
  isHidden: () => boolean;
  onVisible: (cb: () => void) => () => void; // returns an unsubscribe function
  setTimeout: (cb: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  now: () => number;
}

export function errorMessage(e: any): string {
  return e?.data?.message || e?.data?.error || e?.message || e?.statusText || 'Failed to load alerts';
}

export class Poller {
  private subs = new Set<Subscriber>();
  private timer: unknown;
  private inFlight = false;
  private waitingForVisible = false;
  private stopped = false;
  private errors = 0;
  private lastDurationMs = 0;
  private lastResult?: AmAlert[];
  private stopVisible: () => void;
  private filter: string;
  private env: PollerEnv;

  constructor(filter: string, env: PollerEnv) {
    this.filter = filter;
    this.env = env;
    this.stopVisible = env.onVisible(() => {
      if (this.waitingForVisible && !this.stopped) {
        this.waitingForVisible = false;
        this.tick();
      }
    });
  }

  subscribe(sub: Subscriber): () => void {
    this.subs.add(sub);
    if (this.subs.size === 1) {
      this.tick(); // first subscriber: check now
    } else if (this.lastResult) {
      sub.onResult(this.lastResult); // late joiner gets the latest answer without a new request
    }
    return () => {
      this.subs.delete(sub);
      if (this.subs.size === 0) {
        this.stop();
      }
    };
  }

  get size() {
    return this.subs.size;
  }

  stop() {
    this.stopped = true;
    this.env.clearTimeout(this.timer);
    this.stopVisible();
  }

  private baseMs(): number {
    let min = Infinity;
    this.subs.forEach((s) => (min = Math.min(min, s.intervalMs())));
    return Number.isFinite(min) ? min : 15000;
  }

  private schedule() {
    if (this.stopped) {
      return;
    }
    this.env.clearTimeout(this.timer);
    this.timer = this.env.setTimeout(() => this.tick(), nextDelayMs(this.baseMs(), this.lastDurationMs, this.errors));
  }

  private async tick() {
    if (this.stopped || this.inFlight) {
      return;
    }
    if (this.env.isHidden()) {
      this.waitingForVisible = true; // resume when the tab is shown again
      return;
    }
    this.inFlight = true;
    const t0 = this.env.now();
    try {
      const alerts = await this.env.fetch(this.filter);
      this.lastDurationMs = this.env.now() - t0;
      this.errors = 0;
      this.lastResult = alerts;
      if (!this.stopped) {
        this.subs.forEach((s) => s.onResult(alerts));
      }
    } catch (e) {
      this.lastDurationMs = this.env.now() - t0;
      this.errors++;
      if (!this.stopped) {
        const msg = errorMessage(e);
        this.subs.forEach((s) => s.onError(msg));
      }
    } finally {
      this.inFlight = false;
      this.schedule();
    }
  }
}

/** Keeps one Poller per filter. */
export class PollerRegistry {
  private pollers = new Map<string, Poller>();
  private env: PollerEnv;

  constructor(env: PollerEnv) {
    this.env = env;
  }

  subscribe(filter: string, sub: Subscriber): () => void {
    const key = filterKey(filter);
    let p = this.pollers.get(key);
    if (!p) {
      p = new Poller(key, this.env);
      this.pollers.set(key, p);
    }
    const poller = p;
    const unsub = poller.subscribe(sub);
    return () => {
      unsub();
      if (poller.size === 0 && this.pollers.get(key) === poller) {
        this.pollers.delete(key);
      }
    };
  }

  get count() {
    return this.pollers.size;
  }
}
