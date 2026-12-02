import { lastValueFrom } from 'rxjs';
import { getBackendSrv } from '@grafana/runtime';
import { AmAlert } from './types';
import { parseMatchers } from './logic';

// No leading slash on purpose: Grafana resolves it against its own base URL,
// so it also works when Grafana is served from a sub path (e.g. https://host/grafana/).
const ALERTS_URL = 'api/alertmanager/grafana/api/v2/alerts';

/**
 * Returns every active alert, including silenced and inhibited ones, so the panel can
 * tell "resolved" apart from "silenced". Use isFiring() to get the firing ones.
 */
export async function fetchAlerts(labelFilter: string): Promise<AmAlert[]> {
  const params = new URLSearchParams({ active: 'true', silenced: 'true', inhibited: 'true' });
  for (const m of parseMatchers(labelFilter)) {
    params.append('filter', m);
  }
  const res = await lastValueFrom(
    getBackendSrv().fetch<AmAlert[]>({
      url: `${ALERTS_URL}?${params.toString()}`,
      method: 'GET',
      showErrorAlert: false, // errors are shown inside the panel, not as Grafana's global banner
      showSuccessAlert: false,
    })
  );
  return Array.isArray(res.data) ? res.data : [];
}
