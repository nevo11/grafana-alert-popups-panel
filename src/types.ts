export type ToastPosition = 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right';

export interface AlertPopupsOptions {
  /** How often to ask Grafana for the current alerts, in seconds. */
  pollIntervalSeconds: number;
  /** Optional Alertmanager label matchers, comma separated, e.g. severity="critical", team=~"db.*" */
  labelFilter: string;
  position: ToastPosition;
  /** 0 = toast stays until closed. */
  toastDurationSeconds: number;
  richColors: boolean;
  /** Also toast alerts that were already firing when the dashboard was opened. */
  notifyOnLoad: boolean;
  notifyResolved: boolean;
  showList: boolean;
}

/** An alert as returned by Grafana's built-in Alertmanager (GET /api/alertmanager/grafana/api/v2/alerts). */
export interface AmAlert {
  fingerprint: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  startsAt: string;
  endsAt: string;
  updatedAt: string;
  generatorURL?: string;
  status: { state: string; silencedBy: string[]; inhibitedBy: string[] };
}
