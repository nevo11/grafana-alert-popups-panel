import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { css } from '@emotion/css';
import { Toaster, toast, ExternalToast } from 'sonner';
import { GrafanaTheme2, PanelProps, dateTimeFormatTimeAgo } from '@grafana/data';
import { Alert, Badge, BadgeColor, useStyles2, useTheme2 } from '@grafana/ui';
import { fetchAlerts } from '../api';
import { PollerRegistry } from '../poller';
import {
  LARGE_RESULT_WARNING,
  MAX_INDIVIDUAL_TOASTS,
  MAX_LIST_ROWS,
  alertName,
  alertSummary,
  diffAlerts,
  listNames,
  pollIntervalMs,
  safeUrl,
  severityKind,
  severityLabel,
  sortNewestFirst,
  toastDurationMs,
} from '../logic';
import { AmAlert, AlertPopupsOptions } from '../types';

type Props = PanelProps<AlertPopupsOptions>;

// Toast ids are shared by every panel on the page, so two panels watching the same alert show one toast.
const firingId = (a: AmAlert) => `alert-popups-firing-${a.fingerprint}`;
const resolvedId = (a: AmAlert) => `alert-popups-resolved-${a.fingerprint}`;

// One registry per browser tab: panels with the same label filter share one request,
// and nothing is requested while the tab is hidden.
const registry = new PollerRegistry({
  fetch: fetchAlerts,
  isHidden: () => document.hidden,
  onVisible: (cb) => {
    const handler = () => {
      if (!document.hidden) {
        cb();
      }
    };
    document.addEventListener('visibilitychange', handler);
    return () => document.removeEventListener('visibilitychange', handler);
  },
  setTimeout: (cb, ms) => window.setTimeout(cb, ms),
  clearTimeout: (h) => window.clearTimeout(h as number),
  now: () => performance.now(),
});

const BADGE_COLORS: Record<string, BadgeColor> = { error: 'red', warning: 'orange', info: 'blue' };

function showStarted(alerts: AmAlert[], opts: AlertPopupsOptions, toasterId: string) {
  const base: ExternalToast = { toasterId, duration: toastDurationMs(opts.toastDurationSeconds), closeButton: true };

  if (alerts.length > MAX_INDIVIDUAL_TOASTS) {
    const kinds = alerts.map(severityKind);
    const show = kinds.includes('error') ? toast.error : kinds.includes('warning') ? toast.warning : toast.info;
    show(`${alerts.length} alerts started firing`, {
      ...base,
      id: 'alert-popups-burst-firing',
      description: listNames(alerts),
    });
    return;
  }

  for (const a of alerts) {
    const url = safeUrl(a.generatorURL);
    const options: ExternalToast = {
      ...base,
      id: firingId(a),
      description: alertSummary(a),
      action: url ? { label: 'View', onClick: () => window.location.assign(url) } : undefined,
    };
    const title = `Firing: ${alertName(a)}`;
    const kind = severityKind(a);
    if (kind === 'warning') {
      toast.warning(title, options);
    } else if (kind === 'info') {
      toast.info(title, options);
    } else {
      toast.error(title, options);
    }
  }
}

function showResolved(alerts: AmAlert[], opts: AlertPopupsOptions, toasterId: string) {
  const base: ExternalToast = { toasterId, duration: toastDurationMs(opts.toastDurationSeconds), closeButton: true };
  if (alerts.length > MAX_INDIVIDUAL_TOASTS) {
    toast.success(`${alerts.length} alerts resolved`, {
      ...base,
      id: 'alert-popups-burst-resolved',
      description: listNames(alerts),
    });
    return;
  }
  for (const a of alerts) {
    toast.success(`Resolved: ${alertName(a)}`, { ...base, id: resolvedId(a), description: alertSummary(a) });
  }
}

export const AlertPopupsPanel: React.FC<Props> = ({ options, width, height }) => {
  const theme = useTheme2();
  const styles = useStyles2(getStyles);
  // Unique per mounted panel. Using the panel id would show every toast twice when Grafana
  // mounts the same panel twice (panel edit, "View panel").
  const toasterId = `alert-popups-${useId()}`;

  const [alerts, setAlerts] = useState<AmAlert[]>([]);
  const [error, setError] = useState<string>();
  const [loaded, setLoaded] = useState(false);

  // Latest options, read inside the polling loop without restarting it.
  const optsRef = useRef(options);
  useEffect(() => {
    optsRef.current = options;
  }, [options]);

  useEffect(() => {
    let prev: Map<string, AmAlert> | null = null; // what was firing at the last check; null = first check

    const unsubscribe = registry.subscribe(options.labelFilter, {
      intervalMs: () => pollIntervalMs(optsRef.current.pollIntervalSeconds),
      onResult: (all) => {
        const opts = optsRef.current;
        const diff = diffAlerts(prev, all);

        // Silenced/inhibited or resolved: its "Firing" toast is no longer true.
        [...diff.suppressed, ...diff.resolved].forEach((a) => toast.dismiss(firingId(a)));

        if (prev !== null || opts.notifyOnLoad) {
          // A re-firing alert must not keep its old "Resolved" toast on screen.
          diff.started.forEach((a) => toast.dismiss(resolvedId(a)));
          showStarted(diff.started, opts, toasterId);
        }
        if (prev !== null && opts.notifyResolved) {
          showResolved(diff.resolved, opts, toasterId);
        }

        prev = diff.firing;
        setAlerts([...diff.firing.values()]);
        setError(undefined);
        setLoaded(true);
      },
      onError: (message) => {
        setError(message);
        setLoaded(true);
      },
    });
    return unsubscribe;
    // A new filter starts fresh (prev = null), so alerts that merely match the new filter
    // aren't announced as "started firing". The interval is read on every check.
  }, [options.labelFilter, toasterId]);

  return (
    <div className={styles.wrapper} style={{ width, height }}>
      {/* Grafana panels sit inside CSS transforms, which would trap Sonner's position:fixed
          inside the panel. Rendering into <body> puts the toasts in the screen corner. */}
      {createPortal(
        <Toaster
          id={toasterId}
          position={options.position}
          theme={theme.isDark ? 'dark' : 'light'}
          richColors={options.richColors}
          visibleToasts={5}
        />,
        document.body
      )}

      {error && (
        <Alert severity="error" title="Could not load alerts">
          {error}
        </Alert>
      )}

      {options.showList && (loaded || !error) && (
        <>
          <div className={styles.header}>{loaded ? `${alerts.length} firing` : 'Loading...'}</div>
          {loaded && !error && alerts.length === 0 && (
            <div className={styles.empty}>All clear: no alerts are firing.</div>
          )}
          {alerts.length > LARGE_RESULT_WARNING && (
            <Alert severity="warning" title={`${alerts.length} alerts are firing`}>
              Checking this many alerts puts load on Grafana. Add a label filter in the panel options to watch fewer.
            </Alert>
          )}
          <ul className={styles.list}>
            {sortNewestFirst(alerts)
              .slice(0, MAX_LIST_ROWS)
              .map((a) => {
                const severity = severityLabel(a);
                const summary = alertSummary(a);
                const url = safeUrl(a.generatorURL);
                return (
                  <li key={a.fingerprint} className={styles.item}>
                    <Badge text={severity || 'firing'} color={BADGE_COLORS[severityKind(a)]} />
                    <div className={styles.text}>
                      {url ? (
                        <a className={styles.name} href={url}>
                          {alertName(a)}
                        </a>
                      ) : (
                        <span className={styles.name}>{alertName(a)}</span>
                      )}
                      {summary && <span className={styles.summary}>{summary}</span>}
                    </div>
                    <span className={styles.since} title={a.startsAt}>
                      {a.startsAt ? dateTimeFormatTimeAgo(a.startsAt) : ''}
                    </span>
                  </li>
                );
              })}
          </ul>
          {alerts.length > MAX_LIST_ROWS && (
            <div className={styles.header}>
              Showing the newest {MAX_LIST_ROWS} of {alerts.length}
            </div>
          )}
        </>
      )}
    </div>
  );
};

const getStyles = (theme: GrafanaTheme2) => ({
  wrapper: css({ overflow: 'auto', display: 'flex', flexDirection: 'column', gap: theme.spacing(1) }),
  header: css({ color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }),
  empty: css({ color: theme.colors.success.text, padding: theme.spacing(1, 0) }),
  list: css({ listStyle: 'none', margin: 0, padding: 0 }),
  item: css({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    padding: theme.spacing(0.75, 0),
    borderBottom: `1px solid ${theme.colors.border.weak}`,
  }),
  text: css({ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }),
  name: css({
    fontWeight: theme.typography.fontWeightMedium,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  }),
  summary: css({
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  }),
  since: css({
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
    whiteSpace: 'nowrap',
  }),
});
