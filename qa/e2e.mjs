// End-to-end QA against a running Grafana (docker compose up -d), driving real Chrome.
//   node qa/e2e.mjs                 full suite against http://localhost:3001
//   SMOKE=1 GRAFANA_URL=... node qa/e2e.mjs   quick check against another Grafana (version / sub path)
// It creates its own alert rules (label qa="1") in a "QA" folder and removes them at the end.
import puppeteer from 'puppeteer-core';

const BASE = (process.env.GRAFANA_URL || 'http://localhost:3001').replace(/\/$/, '');
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FOLDER = 'qa-folder';
const AM_PATH = 'alertmanager/grafana/api/v2/alerts';
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY, 'i') : null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------------------------------------------------------------- Grafana API helpers
async function api(method, path, body, { headers = {}, allowFail = false } = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Disable-Provenance': 'true',
      Authorization: 'Basic ' + Buffer.from(process.env.GRAFANA_ADMIN || 'admin:admin').toString('base64'),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  if (!r.ok && !allowFail) {
    throw new Error(`${method} ${path} -> ${r.status} ${text.slice(0, 300)}`);
  }
  return { status: r.status, data };
}

function rule(uid, { on = true, severity = 'critical', summary } = {}) {
  return {
    uid,
    title: uid,
    condition: 'C',
    folderUID: FOLDER,
    ruleGroup: 'qa',
    orgID: 1,
    for: '0s',
    noDataState: 'OK',
    execErrState: 'OK',
    labels: { qa: '1', severity },
    annotations: { summary: summary ?? `QA rule ${uid}` },
    data: [
      {
        refId: 'A',
        relativeTimeRange: { from: 600, to: 0 },
        datasourceUid: 'testdata',
        model: { refId: 'A', scenarioId: 'csv_metric_values', stringInput: on ? '100,100' : '0,0' },
      },
      {
        refId: 'B',
        datasourceUid: '__expr__',
        model: { refId: 'B', type: 'reduce', expression: 'A', reducer: 'last' },
      },
      {
        refId: 'C',
        datasourceUid: '__expr__',
        model: {
          refId: 'C',
          type: 'threshold',
          expression: 'B',
          conditions: [{ evaluator: { type: 'gt', params: [50] } }],
        },
      },
    ],
  };
}

/** Replaces all QA rules with `state` ({uid: options}). An empty state deletes the group
 * (Grafana ignores a PUT with an empty rule list). */
async function setRules(state) {
  if (Object.keys(state).length === 0) {
    await api('DELETE', `/api/v1/provisioning/folder/${FOLDER}/rule-groups/qa`, undefined, { allowFail: true });
    return;
  }
  await api('PUT', `/api/v1/provisioning/folder/${FOLDER}/rule-groups/qa`, {
    title: 'qa',
    folderUid: FOLDER,
    interval: 10,
    rules: Object.entries(state).map(([uid, o]) => rule(uid, o)),
  });
}

async function amAlerts() {
  const q = new URLSearchParams({ filter: 'qa="1"' });
  return (await api('GET', `/api/${AM_PATH}?${q}`)).data;
}
const activeNames = (alerts) =>
  alerts
    .filter((a) => a.status.state === 'active')
    .map((a) => a.labels.alertname)
    .sort()
    .join(',');

async function waitFor(fn, desc, timeout = 90000, every = 1000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) {
        return last;
      }
    } catch (e) {
      last = e;
    }
    await sleep(every);
  }
  throw new Error(
    `Timed out waiting for: ${desc} (last: ${last instanceof Error ? last.message : JSON.stringify(last)})`
  );
}

/** Waits until Grafana's Alertmanager has exactly these QA alerts active. */
async function waitAmActive(names, desc) {
  const want = [...names].sort().join(',');
  await waitFor(async () => activeNames(await amAlerts()) === want, desc || `Alertmanager active = [${want}]`);
}

const DEFAULTS = {
  pollIntervalSeconds: 5,
  labelFilter: 'qa="1"',
  notifyOnLoad: false,
  notifyResolved: true,
  position: 'bottom-right',
  toastDurationSeconds: 0,
  richColors: true,
  showList: true,
};

async function dashboard(uid, panels) {
  await api('POST', '/api/dashboards/db', {
    overwrite: true,
    dashboard: {
      uid,
      title: uid,
      schemaVersion: 39,
      panels: panels.map((o, i) => ({
        id: i + 1,
        type: 'tealcanary3114-alertpopups-panel',
        title: `QA panel ${i + 1}`,
        gridPos: { x: (i % 2) * 12, y: 0, w: 12, h: 10 },
        options: { ...DEFAULTS, ...o },
      })),
    },
  });
}

// ---------------------------------------------------------------- browser helpers
let browser;
const pages = [];

async function open(path, { headers, intercept } = {}) {
  const page = await browser.newPage();
  pages.push(page);
  await page.setViewport({ width: 1400, height: 800 });
  if (headers) {
    await page.setExtraHTTPHeaders(headers);
  }
  page.errors = [];
  page.am = { total: 0, inFlight: 0, maxInFlight: 0 };
  page.mode = { fail: false, delayMs: 0 };
  page.on('pageerror', (e) =>
    page.errors.push(`${e?.message || e} ${(e?.stack || '').split(/\r?\n/).slice(0, 4).join(' | ')}`)
  );
  page.on(
    'console',
    (m) => m.type() === 'error' && process.env.DEBUG && console.log('   [console.error]', m.text().slice(0, 400))
  );
  const isAm = (req) => req.url().includes(AM_PATH) && req.url().includes('silenced=true');
  page.on('request', (req) => {
    if (isAm(req)) {
      page.am.total++;
      page.am.inFlight++;
      page.am.maxInFlight = Math.max(page.am.maxInFlight, page.am.inFlight);
    }
  });
  const done = (req) => isAm(req) && page.am.inFlight--;
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  if (intercept) {
    await page.setRequestInterception(true);
    page.on('request', async (req) => {
      if (!isAm(req)) {
        return req.continue();
      }
      if (page.mode.fail) {
        return req.respond({ status: 500, contentType: 'application/json', body: '{"message":"QA simulated outage"}' });
      }
      if (page.mode.delayMs) {
        await sleep(page.mode.delayMs);
      }
      return req.continue();
    });
  }
  // Record every toast that ever appears, even ones that vanish between our checks.
  await page.evaluateOnNewDocument(() => {
    window.__toastLog = [];
    const seen = new WeakSet();
    new MutationObserver(() => {
      document.querySelectorAll('[data-sonner-toast]').forEach((li) => {
        if (!seen.has(li)) {
          seen.add(li);
          window.__toastLog.push({
            title: li.querySelector('[data-title]')?.textContent,
            type: li.getAttribute('data-type'),
          });
        }
      });
    }).observe(document, { childList: true, subtree: true });
  });
  const sep = path.includes('?') ? '&' : '?';
  await page.goto(`${BASE}${path}${sep}orgId=1&kiosk`, { waitUntil: 'networkidle2', timeout: 60000 });
  return page;
}

/** Toasts currently on screen (not animating out). */
const onScreen = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-sonner-toast]')]
      .filter((li) => li.getAttribute('data-removed') !== 'true')
      .map((li) => {
        const r = li.getBoundingClientRect();
        const toaster = li.closest('[data-sonner-toaster]');
        return {
          title: li.querySelector('[data-title]')?.textContent,
          description: li.querySelector('[data-description]')?.textContent,
          type: li.getAttribute('data-type'),
          button: li.querySelector('[data-button]')?.textContent,
          theme: toaster?.getAttribute('data-sonner-theme'),
          portalParent: toaster?.closest('section')?.parentElement?.tagName,
          rect: { right: r.right, bottom: r.bottom, left: r.left, top: r.top },
        };
      })
  );
const everShown = (page) => page.evaluate(() => window.__toastLog);
const countShown = async (page, title) => (await everShown(page)).filter((t) => t.title === title).length;
const panelText = (page) =>
  page.evaluate(() => document.querySelector('[data-viz-panel-key], .react-grid-layout, main')?.innerText ?? '');

async function waitToast(page, title, desc) {
  return waitFor(
    async () => (await onScreen(page)).find((t) => t.title === title),
    desc || `toast "${title}"`,
    60000,
    500
  );
}
async function waitText(page, text, desc) {
  return waitFor(
    async () => (await page.evaluate(() => document.body.innerText)).includes(text),
    desc || `text "${text}"`,
    60000,
    500
  );
}

// ---------------------------------------------------------------- test runner
const results = [];
function check(cond, msg) {
  if (!cond) {
    throw new Error(msg);
  }
}
async function scenario(name, fn) {
  if (ONLY && !ONLY.test(name)) {
    return;
  }
  log(`▶ ${name}`);
  const t0 = Date.now();
  try {
    if (!process.env.SMOKE) {
      // Every scenario starts from the same state: only qa-a (critical) firing.
      await setRules({ 'qa-a': {} });
      await waitAmActive(['qa-a'], 'precondition: only qa-a firing');
    }
    await fn();
    for (const p of pages) {
      check(p.errors.length === 0, `JS errors on page: ${p.errors.join(' | ')}`);
    }
    results.push({ name, ok: true, s: ((Date.now() - t0) / 1000).toFixed(0) });
    log(`  ✔ pass`);
  } catch (e) {
    results.push({ name, ok: false, s: ((Date.now() - t0) / 1000).toFixed(0), err: e.message });
    log(`  ✘ FAIL: ${e.message}`);
  } finally {
    while (pages.length) {
      await pages
        .pop()
        .close()
        .catch(() => {});
    }
  }
}

// ---------------------------------------------------------------- smoke suite (other Grafana versions / sub path)
async function smoke() {
  await scenario(`smoke ${BASE}: plugin loads, lists and toasts the demo alert`, async () => {
    const p = await open('/d/alert-popups-demo');
    await waitText(p, 'Disk almost full');
    const t = await waitToast(p, 'Firing: Disk almost full');
    check(t.type === 'error', `type ${t.type}`);
    check(t.portalParent === 'BODY', `toaster not in body: ${t.portalParent}`);
    const body = await p.evaluate(() => document.body.innerText);
    check(!body.includes('Could not load alerts'), 'panel shows a load error');
    const href = await p.evaluate(
      () => [...document.querySelectorAll('a')].find((a) => a.textContent === 'Disk almost full')?.href
    );
    check(href && href.startsWith(BASE + '/alerting/'), `bad rule link ${href}`);
  });
}

// ---------------------------------------------------------------- full suite
async function full() {
  log('setup: folder, clean rules, users');
  await api('POST', '/api/folders', { uid: FOLDER, title: 'QA' }, { allowFail: true });
  await setRules({});
  await waitAmActive([], 'no QA alerts at start');

  await scenario(
    '1. Toast on load: right corner, inside <body>, correct color, View button, list, stays (duration 0)',
    async () => {
      await setRules({ 'qa-a': { severity: 'critical' } });
      await waitAmActive(['qa-a']);
      await dashboard('qa-1', [{ notifyOnLoad: true }]);
      const p = await open('/d/qa-1');
      const t = await waitToast(p, 'Firing: qa-a');
      check(t.type === 'error', `expected red/error toast, got ${t.type}`);
      check(t.description === 'QA rule qa-a', `description "${t.description}"`);
      check(t.button === 'View', `View button missing (${t.button})`);
      check(t.portalParent === 'BODY', `toaster should be portaled to <body>, parent=${t.portalParent}`);
      check(t.rect.right > 1300 && t.rect.bottom > 700, `toast not in bottom-right corner: ${JSON.stringify(t.rect)}`);
      check(t.theme === 'dark', `theme ${t.theme}`);
      await waitText(p, '1 firing');
      const href = await p.evaluate(
        () => [...document.querySelectorAll('a')].find((a) => a.textContent === 'qa-a')?.href
      );
      check(href === `${BASE}/alerting/grafana/qa-a/view`, `list link ${href}`);
      await sleep(10000);
      check(
        (await onScreen(p)).some((x) => x.title === 'Firing: qa-a'),
        'duration 0: toast should stay on screen'
      );
      check((await countShown(p, 'Firing: qa-a')) === 1, 'same alert toasted more than once across polls');
    }
  );

  await scenario(
    '2. Already-firing alert is NOT toasted when "toast on load" is off; new alert fires then resolves',
    async () => {
      await dashboard('qa-2', [{}]);
      const p = await open('/d/qa-2');
      await waitText(p, '1 firing');
      await sleep(7000);
      check((await everShown(p)).length === 0, `unexpected toasts on load: ${JSON.stringify(await everShown(p))}`);

      await setRules({ 'qa-a': { severity: 'critical' }, 'qa-b': { severity: 'warning' } });
      const t = await waitToast(p, 'Firing: qa-b');
      check(t.type === 'warning', `expected warning toast, got ${t.type}`);
      await waitText(p, '2 firing');

      await setRules({ 'qa-a': { severity: 'critical' }, 'qa-b': { severity: 'warning', on: false } });
      const r = await waitToast(p, 'Resolved: qa-b');
      check(r.type === 'success', `resolved toast type ${r.type}`);
      await waitFor(
        async () => !(await onScreen(p)).some((x) => x.title === 'Firing: qa-b'),
        'firing toast dismissed after resolve',
        10000,
        300
      );
      await waitText(p, '1 firing');
      check((await countShown(p, 'Firing: qa-b')) === 1, 'qa-b firing toast shown more than once');
      check((await countShown(p, 'Firing: qa-a')) === 0, 'qa-a should never be toasted (already firing on load)');
    }
  );

  await scenario('3. Flapping: fires again after resolving -> new toast, old "Resolved" toast removed', async () => {
    await dashboard('qa-3', [{}]);
    const p = await open('/d/qa-3');
    await waitText(p, '1 firing');
    await setRules({ 'qa-a': {}, 'qa-b': { severity: 'warning' } });
    await waitToast(p, 'Firing: qa-b');
    await setRules({ 'qa-a': {}, 'qa-b': { severity: 'warning', on: false } });
    await waitToast(p, 'Resolved: qa-b');
    await setRules({ 'qa-a': {}, 'qa-b': { severity: 'warning' } });
    await waitFor(async () => (await countShown(p, 'Firing: qa-b')) === 2, 'second firing toast', 60000, 500);
    await waitFor(
      async () => !(await onScreen(p)).some((x) => x.title === 'Resolved: qa-b'),
      'stale Resolved toast removed',
      10000,
      300
    );
    await setRules({ 'qa-a': {} });
    await waitAmActive(['qa-a']);
  });

  await scenario(
    '4. Silencing a firing alert: firing toast removed, NO false "Resolved"; unsilence -> fires again',
    async () => {
      await dashboard('qa-4', [{ notifyOnLoad: true }]);
      const p = await open('/d/qa-4');
      await waitToast(p, 'Firing: qa-a');
      const now = Date.now();
      const { data } = await api('POST', '/api/alertmanager/grafana/api/v2/silences', {
        matchers: [{ name: 'alertname', value: 'qa-a', isRegex: false, isEqual: true }],
        startsAt: new Date(now).toISOString(),
        endsAt: new Date(now + 3600e3).toISOString(),
        createdBy: 'qa',
        comment: 'qa silence',
      });
      const silenceId = data.silenceID;
      try {
        await waitText(p, '0 firing', 'list empty after silence');
        await waitFor(
          async () => !(await onScreen(p)).some((x) => x.title === 'Firing: qa-a'),
          'firing toast removed on silence',
          15000,
          300
        );
        await sleep(6000);
        check((await countShown(p, 'Resolved: qa-a')) === 0, 'silence was wrongly announced as "Resolved"');
      } finally {
        await api('DELETE', `/api/alertmanager/grafana/api/v2/silence/${silenceId}`);
      }
      await waitFor(
        async () => (await countShown(p, 'Firing: qa-a')) === 2,
        'fires again after silence removed',
        60000,
        500
      );
    }
  );

  await scenario('5. Label filter: only matching alerts toast and list', async () => {
    await dashboard('qa-5', [{ labelFilter: 'qa="1", severity="critical"' }]);
    const p = await open('/d/qa-5');
    await waitText(p, '1 firing');
    await setRules({ 'qa-a': {}, 'qa-w': { severity: 'warning' }, 'qa-c': { severity: 'critical' } });
    await waitToast(p, 'Firing: qa-c');
    await waitAmActive(['qa-a', 'qa-c', 'qa-w']);
    await sleep(7000);
    check((await countShown(p, 'Firing: qa-w')) === 0, 'warning alert should be filtered out');
    const text = await p.evaluate(() => document.body.innerText);
    check(text.includes('2 firing') && !text.includes('qa-w'), 'list should show only critical alerts');
    await setRules({ 'qa-a': {} });
    await waitAmActive(['qa-a']);
  });

  await scenario('6. Filter with commas inside a regex value works', async () => {
    await dashboard('qa-6', [{ labelFilter: 'qa="1", alertname=~"qa-a|qa-zzz,zz"' }]);
    const p = await open('/d/qa-6');
    await waitText(p, '1 firing');
    check(!(await p.evaluate(() => document.body.innerText)).includes('Could not load'), 'error shown');
  });

  await scenario('7. Invalid filter: clear error in the panel, no crash, no toasts', async () => {
    await dashboard('qa-7', [{ labelFilter: 'severity=~"("' }]);
    const p = await open('/d/qa-7');
    await waitText(p, 'Could not load alerts');
    await sleep(6000);
    check((await everShown(p)).length === 0, 'no toasts expected');
  });

  await scenario('8. Two panels + panel edit mode: each alert toasts once, not twice', async () => {
    await dashboard('qa-8', [{}, {}]);
    const p = await open('/d/qa-8');
    await waitFor(
      async () => (await p.evaluate(() => document.body.innerText)).split('1 firing').length === 3,
      'both panels loaded',
      60000,
      500
    );
    await setRules({ 'qa-a': {}, 'qa-d': {} });
    await waitToast(p, 'Firing: qa-d');
    await sleep(6000);
    const shown = (await onScreen(p)).filter((t) => t.title === 'Firing: qa-d').length;
    check(shown === 1, `expected 1 toast for qa-d, saw ${shown}`);

    const e = await open('/d/qa-8?editPanel=1');
    await waitText(e, '2 firing');
    await setRules({ 'qa-a': {} });
    await waitToast(e, 'Resolved: qa-d');
    await sleep(6000);
    const r = (await onScreen(e)).filter((t) => t.title === 'Resolved: qa-d').length;
    check(r === 1, `edit mode: expected 1 resolved toast, saw ${r}`);
  });

  await scenario('9. Burst: 7 alerts at once -> one summary toast, not 7', async () => {
    const burst = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`qa-burst-${i}`, { severity: 'warning' }]));
    await setRules({ 'qa-a': {}, ...burst });
    await waitAmActive(['qa-a', ...Object.keys(burst)]);
    await dashboard('qa-9', [{ notifyOnLoad: true }]);
    const p = await open('/d/qa-9');
    const t = await waitToast(p, '8 alerts started firing');
    check(t.type === 'error', `burst containing a critical should be red, got ${t.type}`);
    check(/and \d+ more/.test(t.description), `summary description "${t.description}"`);
    const individual = (await everShown(p)).filter((x) => x.title.startsWith('Firing:')).length;
    check(individual === 0, `${individual} individual toasts shown`);
    await waitText(p, '8 firing');
    await setRules({ 'qa-a': {} });
    await waitToast(p, '7 alerts resolved');
    await waitText(p, '1 firing');
  });

  await scenario('10. Light theme follows Grafana', async () => {
    await dashboard('qa-10', [{ notifyOnLoad: true }]);
    const p = await open('/d/qa-10?theme=light');
    const t = await waitToast(p, 'Firing: qa-a');
    check(t.theme === 'light', `theme ${t.theme}`);
  });

  await scenario('11. Short duration: toast disappears by itself', async () => {
    await dashboard('qa-11', [{ notifyOnLoad: true, toastDurationSeconds: 2 }]);
    const p = await open('/d/qa-11');
    await waitToast(p, 'Firing: qa-a');
    await waitFor(
      async () => !(await onScreen(p)).some((x) => x.title === 'Firing: qa-a'),
      'toast auto-closes',
      8000,
      300
    );
  });

  await scenario('12. HTML in alert text is shown as text, never executed', async () => {
    const evil = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>';
    await setRules({ 'qa-a': {}, 'qa-xss': { summary: evil } });
    await waitAmActive(['qa-a', 'qa-xss']);
    await dashboard('qa-12', [{ notifyOnLoad: true }]);
    const p = await open('/d/qa-12');
    const t = await waitToast(p, 'Firing: qa-xss');
    check(t.description === evil, `description should be the raw text, got "${t.description}"`);
    await waitText(p, 'onerror');
    check((await p.evaluate(() => window.__xss)) === undefined, 'XSS executed!');
    await setRules({ 'qa-a': {} });
    await waitAmActive(['qa-a']);
  });

  await scenario(
    '13. Grafana unreachable: error in panel, recovers, alert resolved during outage is reported',
    async () => {
      await dashboard('qa-13', [{}]);
      const p = await open('/d/qa-13', { intercept: true });
      await waitText(p, '1 firing');
      p.mode.fail = true;
      await waitText(p, 'QA simulated outage');
      await setRules({ 'qa-a': { on: false } }); // qa-a resolves while the panel can't see it
      await waitAmActive([]);
      check((await everShown(p)).length === 0, 'no toasts expected during outage');
      p.mode.fail = false;
      // the panel waits longer between checks while Grafana fails (up to 60s), so allow for that
      await waitFor(
        async () => (await onScreen(p)).find((t) => t.title === 'Resolved: qa-a'),
        'Resolved: qa-a after recovery',
        120000,
        500
      );
      await waitText(p, '0 firing');
      check(
        !(await p.evaluate(() => document.body.innerText)).includes('QA simulated outage'),
        'error should clear after recovery'
      );
      check((await countShown(p, 'Firing: qa-a')) === 0, 'recovery must not re-announce alerts');
    }
  );

  await scenario('14. Slow Grafana (9s answers, 5s interval): never two checks at once', async () => {
    await setRules({ 'qa-a': {} });
    await waitAmActive(['qa-a']);
    await dashboard('qa-14', [{}]);
    const p = await open('/d/qa-14', { intercept: true });
    p.mode.delayMs = 9000;
    await sleep(30000);
    check(p.am.maxInFlight === 1, `max concurrent checks = ${p.am.maxInFlight}`);
    check((await everShown(p)).length === 0, `false toasts with slow API: ${JSON.stringify(await everShown(p))}`);
  });

  await scenario('15. Leaving the dashboard stops checking', async () => {
    await dashboard('qa-15', [{}]);
    const p = await open('/d/qa-15');
    await waitText(p, '1 firing');
    await p.evaluate(() => {
      window.history.pushState({}, '', window.location.pathname.replace(/\/d\/.*/, '/dashboards'));
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(
      async () => !(await p.evaluate(() => document.body.innerText)).includes('1 firing'),
      'navigated away',
      15000,
      500
    );
    await sleep(2000);
    const before = p.am.total;
    await sleep(12000);
    check(p.am.total === before, `still polling after leaving: ${p.am.total - before} requests`);
  });

  await scenario('16. Viewer can use the panel; a user without alert access sees a clear error', async () => {
    const pass = 'QaPassw0rd!';
    const mk = async (login) => {
      const r = await api(
        'POST',
        '/api/admin/users',
        { name: login, login, password: pass, email: `${login}@qa.local` },
        { allowFail: true }
      );
      if (r.data?.id) {
        return r.data.id;
      }
      return (await api('GET', `/api/users/lookup?loginOrEmail=${login}`)).data.id;
    };
    const viewerId = await mk('qa-viewer');
    const noneId = await mk('qa-norole');
    await api('PATCH', `/api/org/users/${viewerId}`, { role: 'Viewer' });
    await api('PATCH', `/api/org/users/${noneId}`, { role: 'None' });
    await dashboard('qa-16', [{}]);
    await api('POST', '/api/dashboards/uid/qa-16/permissions', {
      items: [
        { role: 'Viewer', permission: 1 },
        { role: 'Editor', permission: 2 },
        { userId: noneId, permission: 1 },
      ],
    });
    const auth = (u) => ({ Authorization: 'Basic ' + Buffer.from(`${u}:${pass}`).toString('base64') });

    const v = await open('/d/qa-16', { headers: auth('qa-viewer') });
    await waitText(v, '1 firing', 'viewer sees the alert');

    const n = await open('/d/qa-16', { headers: auth('qa-norole') });
    await waitText(n, 'Could not load alerts', 'no-role user gets an in-panel error');
  });
  await scenario(
    '17. Hidden browser tab: no checks while hidden; checks at once when shown and reports what changed',
    async () => {
      await dashboard('qa-17', [{}]);
      const p = await open('/d/qa-17');
      await waitText(p, '1 firing');
      await p.evaluate(() => {
        window.__hidden = true;
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__hidden });
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          get: () => (window.__hidden ? 'hidden' : 'visible'),
        });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await sleep(6000); // let a check that was already running finish
      const before = p.am.total;
      await setRules({ 'qa-a': {}, 'qa-h': { severity: 'warning' } }); // starts firing while the tab is hidden
      await waitAmActive(['qa-a', 'qa-h']);
      await sleep(15000);
      check(p.am.total === before, `checked ${p.am.total - before} times while hidden`);
      check((await countShown(p, 'Firing: qa-h')) === 0, 'toast while hidden');
      const shownAt = Date.now();
      await p.evaluate(() => {
        window.__hidden = false;
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await waitToast(p, 'Firing: qa-h', 'alert that started while hidden is reported when shown');
      check(Date.now() - shownAt < 4000, `took ${Date.now() - shownAt} ms after showing the tab`);
    }
  );

  await scenario('18. Two panels with the same filter share one request', async () => {
    await dashboard('qa-18', [{}, { labelFilter: ' qa="1" ' }]);
    const p = await open('/d/qa-18');
    await waitFor(
      async () => (await p.evaluate(() => document.body.innerText)).split('1 firing').length === 3,
      'both panels loaded',
      60000,
      500
    );
    const before = p.am.total;
    await sleep(21000);
    const n = p.am.total - before;
    check(n >= 3 && n <= 5, `expected ~4 requests in 21s for both panels together (5s interval), got ${n}`);
  });

  await scenario('19. Grafana failing: panel backs off (10s, 20s, 40s...) instead of hammering it', async () => {
    await dashboard('qa-19', [{}]);
    const p = await open('/d/qa-19', { intercept: true });
    await waitText(p, '1 firing');
    p.mode.fail = true;
    await waitText(p, 'QA simulated outage');
    const before = p.am.total;
    await sleep(45000);
    const n = p.am.total - before;
    check(n <= 3, `expected <= 3 requests in 45s while failing (no backoff would be ~9), got ${n}`);
    p.mode.fail = false;
    await waitFor(
      async () => !(await p.evaluate(() => document.body.innerText)).includes('QA simulated outage'),
      'recovers',
      90000,
      1000
    );
  });
}

// ---------------------------------------------------------------- main
(async () => {
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run'] });
  try {
    if (process.env.SMOKE) {
      await smoke();
    } else {
      await full();
    }
  } finally {
    await browser.close();
    if (!process.env.SMOKE && !process.env.KEEP) {
      await setRules({}).catch(() => {});
    }
  }
  console.log('\n================ RESULTS ================');
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  (${r.s}s)${r.ok ? '' : `\n      -> ${r.err}`}`);
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
