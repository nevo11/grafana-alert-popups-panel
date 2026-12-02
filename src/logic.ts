// Pure logic with no Grafana/React imports, so it can be unit-tested with plain Node.
import type { AmAlert } from './types';

/** Above this many changes in one check, show one summary toast instead of one toast per alert. */
export const MAX_INDIVIDUAL_TOASTS = 5;
export const MIN_POLL_SECONDS = 5;
export const DEFAULT_POLL_SECONDS = 15;
/** Longest wait between checks while Grafana is failing or slow. */
export const MAX_BACKOFF_MS = 60_000;
/** Above this many matching alerts, the panel suggests a label filter. */
export const LARGE_RESULT_WARNING = 2000;
/** The panel list draws at most this many rows. */
export const MAX_LIST_ROWS = 200;

/** Splits `a="1", b=~"x,y"` into matchers, ignoring commas inside quotes (and escaped quotes). */
export function parseMatchers(filter: string | undefined | null): string[] {
  if (!filter) {
    return [];
  }
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < filter.length; i++) {
    const ch = filter[i];
    if (ch === '\\' && inQuotes && i + 1 < filter.length) {
      cur += ch + filter[i + 1];
      i++;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
    }
    if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((m) => m.trim()).filter(Boolean);
}

/** Firing = active and not silenced or inhibited. */
export function isFiring(a: AmAlert): boolean {
  return a.status?.state === 'active';
}

export function alertName(a: AmAlert): string {
  return a.labels?.alertname || a.fingerprint;
}

export function alertSummary(a: AmAlert): string | undefined {
  return a.annotations?.summary || a.annotations?.description || undefined;
}

export type SeverityKind = 'error' | 'warning' | 'info';

export function severityLabel(a: AmAlert): string {
  return String(a.labels?.severity ?? '')
    .trim()
    .toLowerCase();
}

export function severityKind(a: AmAlert): SeverityKind {
  const s = severityLabel(a);
  if (s === 'warning' || s === 'warn' || s === 'medium') {
    return 'warning';
  }
  if (s === 'info' || s === 'low' || s === 'none') {
    return 'info';
  }
  return 'error'; // critical, error, high, unknown or missing: treat as the most serious
}

/** Only http(s) links, so a crafted URL can't run script when clicked. */
export function safeUrl(url: string | undefined): string | undefined {
  if (!url) {
    return undefined;
  }
  try {
    const u = new URL(url, 'http://placeholder.invalid');
    return u.protocol === 'http:' || u.protocol === 'https:' ? url : undefined;
  } catch {
    return undefined;
  }
}

export function pollIntervalMs(seconds: number | undefined): number {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s <= 0) {
    return DEFAULT_POLL_SECONDS * 1000;
  }
  return Math.max(MIN_POLL_SECONDS, s) * 1000;
}

/** Toast duration in ms; 0, negative or invalid means "stay until closed". */
export function toastDurationMs(seconds: number | undefined): number {
  const s = Number(seconds);
  return Number.isFinite(s) && s > 0 ? s * 1000 : Infinity;
}

export interface AlertDiff {
  /** Started firing since the last check (or, on the first check, everything firing). */
  started: AmAlert[];
  /** Were firing, and are now gone from Alertmanager entirely. */
  resolved: AmAlert[];
  /** Were firing, and are now silenced or inhibited (not a resolution). */
  suppressed: AmAlert[];
  /** Everything firing now, keyed by fingerprint. Pass back as `prev` next time. */
  firing: Map<string, AmAlert>;
}

/**
 * Compares the alerts Grafana returned now with what was firing at the previous check.
 * `prev === null` means this is the first check.
 */
export function diffAlerts(prev: Map<string, AmAlert> | null, all: AmAlert[]): AlertDiff {
  const firing = new Map<string, AmAlert>();
  const present = new Set<string>();
  for (const a of all) {
    if (!a || !a.fingerprint) {
      continue;
    }
    present.add(a.fingerprint);
    if (isFiring(a)) {
      firing.set(a.fingerprint, a);
    }
  }

  const started: AmAlert[] = [];
  firing.forEach((a, fp) => {
    if (!prev || !prev.has(fp)) {
      started.push(a);
    }
  });

  const resolved: AmAlert[] = [];
  const suppressed: AmAlert[] = [];
  prev?.forEach((a, fp) => {
    if (firing.has(fp)) {
      return;
    }
    if (present.has(fp)) {
      suppressed.push(a);
    } else {
      resolved.push(a);
    }
  });

  return { started, resolved, suppressed, firing };
}

/** Newest first; invalid dates last. */
export function sortNewestFirst(alerts: AmAlert[]): AmAlert[] {
  const t = (a: AmAlert) => {
    const v = Date.parse(a.startsAt);
    return Number.isNaN(v) ? -Infinity : v;
  };
  return [...alerts].sort((a, b) => t(b) - t(a));
}

/** "Disk full, CPU high and 3 more" */
export function listNames(alerts: AmAlert[], max = 3): string {
  const names = alerts.slice(0, max).map(alertName);
  const rest = alerts.length - names.length;
  return rest > 0 ? `${names.join(', ')} and ${rest} more` : names.join(', ');
}

/**
 * How long to wait before the next check.
 * - Normal: the configured interval.
 * - Grafana slow: at least 2x the last response time, so a struggling Grafana isn't hit back-to-back.
 * - Grafana failing: the interval doubles per consecutive failure (5s, 10s, 20s...).
 * Never more than MAX_BACKOFF_MS (unless the configured interval itself is longer).
 */
export function nextDelayMs(baseMs: number, lastDurationMs: number, consecutiveErrors: number): number {
  const cap = Math.max(baseMs, MAX_BACKOFF_MS);
  if (consecutiveErrors > 0) {
    return Math.min(cap, baseMs * 2 ** Math.min(consecutiveErrors, 10));
  }
  return Math.min(cap, Math.max(baseMs, 2 * Math.max(0, lastDurationMs || 0)));
}

/** Same filter written differently (spaces, empty parts) still shares one poller. */
export function filterKey(filter: string | undefined | null): string {
  return parseMatchers(filter).join(',');
}
