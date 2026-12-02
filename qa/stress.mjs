// Stress test: 1000 alerts switching on and off, against the running Grafana.
//   node qa/stress.mjs            (COUNT=1000 by default)
// One TestData rule produces COUNT series (label instance=0..COUNT-1), so one rule = COUNT alert instances.
// Phase 1: all on / all off, several times.   Phase 2: random flapping (each series crosses the threshold at random).
// Measures: toasts shown, max toasts on screen, main-thread freezes, check duration, JS heap, response size, JS errors.
import puppeteer from 'puppeteer-core';

const BASE = (process.env.GRAFANA_URL || 'http://localhost:3001').replace(/\/$/, '');
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const COUNT = Number(process.env.COUNT || 1000);
const CYCLES = Number(process.env.CYCLES || 3);
const CHAOS_SECONDS = Number(process.env.CHAOS_SECONDS || 120);
const FOLDER = 'qa-stress-folder';
const AUTH = 'Basic ' + Buffer.from(process.env.GRAFANA_ADMIN || 'admin:admin').toString('base64');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function api(method, path, body, allowFail = false, attempt = 1) {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Disable-Provenance': 'true', Authorization: AUTH },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  // Grafana itself sometimes fails a request under this load (500, SQLite busy); retry it.
  if (r.status >= 500 && attempt < 5) {
    log(`  (Grafana ${r.status} on ${method} ${path}, retry ${attempt})`);
    await sleep(2000 * attempt);
    return api(method, path, body, allowFail, attempt + 1);
  }
  if (!r.ok && !allowFail) {
    throw new Error(`${method} ${path} -> ${r.status} ${text.slice(0, 300)}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** mode: 'on' (all firing) | 'off' (none) | 'chaos' (random walk around the threshold). */
async function setMode(mode) {
  const walk =
    mode === 'chaos'
      ? { startValue: 50, spread: 20, noise: 0, min: 0, max: 100 }
      : { startValue: mode === 'on' ? 100 : 0, spread: 0, noise: 0 };
  await api('PUT', `/api/v1/provisioning/folder/${FOLDER}/rule-groups/stress`, {
    title: 'stress',
    folderUid: FOLDER,
    interval: 10,
    rules: [
      {
        uid: 'qa-stress',
        title: 'qa-stress',
        condition: 'C',
        folderUID: FOLDER,
        ruleGroup: 'stress',
        orgID: 1,
        for: '0s',
        noDataState: 'OK',
        execErrState: 'OK',
        labels: { stress: '1', severity: 'warning' },
        annotations: { summary: 'Stress test instance {{ $labels.instance }}' },
        data: [
          {
            refId: 'A',
            relativeTimeRange: { from: 300, to: 0 },
            datasourceUid: 'testdata',
            model: {
              refId: 'A',
              scenarioId: 'random_walk',
              seriesCount: COUNT,
              labels: 'instance=$seriesIndex',
              ...walk,
            },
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
      },
    ],
  });
}

async function firingCount() {
  const list = await api('GET', `/api/alertmanager/grafana/api/v2/alerts?filter=${encodeURIComponent('stress="1"')}`);
  return list.filter((a) => a.status.state === 'active').length;
}

async function waitCount(pred, desc, timeout = 180000) {
  const end = Date.now() + timeout;
  let n;
  while (Date.now() < end) {
    n = await firingCount();
    if (pred(n)) {
      return n;
    }
    await sleep(2000);
  }
  throw new Error(`timeout waiting for ${desc} (last count ${n})`);
}

(async () => {
  log(`setup: ${COUNT} alert instances`);
  await api('POST', '/api/folders', { uid: FOLDER, title: 'QA stress' }, true);
  await api('POST', '/api/dashboards/db', {
    overwrite: true,
    dashboard: {
      uid: 'qa-stress',
      title: 'qa-stress',
      schemaVersion: 39,
      panels: [
        {
          id: 1,
          type: 'tealcanary3114-alertpopups-panel',
          title: 'stress',
          gridPos: { x: 0, y: 0, w: 12, h: 12 },
          options: {
            pollIntervalSeconds: 5,
            labelFilter: 'stress="1"',
            notifyOnLoad: false,
            notifyResolved: true,
            position: 'bottom-right',
            toastDurationSeconds: 8,
            richColors: true,
            showList: true,
          },
        },
      ],
    },
  });
  await setMode('off');
  await waitCount((n) => n === 0, 'start with 0 firing');

  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 800 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e?.message || e)));
  const checks = []; // {ms, bytes}
  const started = new Map();
  page.on('request', (r) => r.url().includes('silenced=true') && started.set(r, Date.now()));
  page.on('requestfinished', async (r) => {
    if (started.has(r)) {
      const resp = r.response();
      let bytes = 0;
      try {
        bytes = (await resp.buffer()).length;
      } catch {}
      checks.push({ ms: Date.now() - started.get(r), bytes });
    }
  });
  await page.evaluateOnNewDocument(() => {
    window.__stats = { toastsCreated: 0, maxOnScreen: 0, longTasks: [], titles: {} };
    const seen = new WeakSet();
    new MutationObserver(() => {
      const els = document.querySelectorAll('[data-sonner-toast]');
      let visible = 0;
      els.forEach((li) => {
        if (li.getAttribute('data-removed') !== 'true') {
          visible++;
        }
        if (!seen.has(li)) {
          seen.add(li);
          window.__stats.toastsCreated++;
          const t = li.querySelector('[data-title]')?.textContent || '';
          const key = t.replace(/\d+/g, 'N');
          window.__stats.titles[key] = (window.__stats.titles[key] || 0) + 1;
        }
      });
      window.__stats.maxOnScreen = Math.max(window.__stats.maxOnScreen, visible);
    }).observe(document, { childList: true, subtree: true });
    new PerformanceObserver((l) =>
      l.getEntries().forEach((e) => window.__stats.longTasks.push(Math.round(e.duration)))
    ).observe({
      type: 'longtask',
      buffered: true,
    });
  });
  await page.goto(`${BASE}/d/qa-stress?orgId=1&kiosk`, { waitUntil: 'networkidle2' });
  await page.waitForFunction(() => document.body.innerText.includes('0 firing'), { timeout: 60000 });
  const heap0 = await page.evaluate(() => performance.memory.usedJSHeapSize);

  const panelCount = () => page.evaluate(() => Number((document.body.innerText.match(/(\d+) firing/) || [])[1]));

  for (let c = 1; c <= CYCLES; c++) {
    await setMode('on');
    const t0 = Date.now();
    await waitCount((n) => n === COUNT, `all ${COUNT} firing`);
    await page.waitForFunction((n) => document.body.innerText.includes(`${n} firing`), { timeout: 60000 }, COUNT);
    log(`cycle ${c}: all ${COUNT} ON, panel caught up after ${((Date.now() - t0) / 1000).toFixed(0)}s`);
    const ui = await page.evaluate(() => ({
      rows: document.querySelectorAll('li:not([data-sonner-toast])').length,
      warning: document.body.innerText.includes('Add a label filter'),
      capNote: (document.body.innerText.match(/Showing the newest \d+ of \d+/) || [''])[0],
    }));
    log(`  list rows drawn: ${ui.rows}, "too many" warning: ${ui.warning}, note: "${ui.capNote}"`);
    if (ui.rows > 200) {
      throw new Error(`list drew ${ui.rows} rows (max 200)`);
    }
    if (COUNT > 2000 !== ui.warning) {
      throw new Error(`warning shown=${ui.warning} with ${COUNT} alerts`);
    }
    await setMode('off');
    const t1 = Date.now();
    await waitCount((n) => n === 0, 'all resolved');
    await page.waitForFunction(() => document.body.innerText.includes('0 firing'), { timeout: 60000 });
    log(`cycle ${c}: all OFF, panel caught up after ${((Date.now() - t1) / 1000).toFixed(0)}s`);
  }

  log(`chaos: random flapping for ${CHAOS_SECONDS}s`);
  await setMode('chaos');
  const chaosSamples = [];
  const chaosEnd = Date.now() + CHAOS_SECONDS * 1000;
  while (Date.now() < chaosEnd) {
    await sleep(10000);
    const am = await firingCount();
    const shown = await panelCount();
    chaosSamples.push(`${am}/${shown}`);
  }
  log(`chaos samples (alertmanager firing / panel shows): ${chaosSamples.join('  ')}`);

  // Responsiveness right now: how long does a trivial task wait for the main thread?
  const respond = await page.evaluate(
    () =>
      new Promise((res) => {
        const t = performance.now();
        setTimeout(() => res(Math.round(performance.now() - t)), 0);
      })
  );
  const s = await page.evaluate(() => window.__stats);
  await page.evaluate(() => window.gc && window.gc());
  const heap1 = await page.evaluate(() => performance.memory.usedJSHeapSize);
  const sonnerState = await page.evaluate(() => document.querySelectorAll('[data-sonner-toast]').length);

  await setMode('off');
  await browser.close();
  await api('DELETE', `/api/v1/provisioning/folder/${FOLDER}/rule-groups/stress`, undefined, true);

  const lt = s.longTasks;
  const sorted = [...lt].sort((a, b) => b - a);
  const big = checks.filter((c) => c.bytes > 0);
  console.log('\n=============== STRESS RESULTS ===============');
  console.log(`alerts                      : ${COUNT}, ${CYCLES} on/off cycles + ${CHAOS_SECONDS}s random flapping`);
  console.log(`toasts created in total     : ${s.toastsCreated}`);
  console.log(`toast titles (N = number)   : ${JSON.stringify(s.titles)}`);
  console.log(`max toasts on screen at once: ${s.maxOnScreen}`);
  console.log(`toast elements left in DOM  : ${sonnerState}`);
  console.log(
    `checks                      : ${checks.length}, slowest ${Math.max(...checks.map((c) => c.ms))} ms, biggest response ${(Math.max(...big.map((c) => c.bytes)) / 1024).toFixed(0)} KB`
  );
  console.log(`main-thread freezes >50ms   : ${lt.length}, worst ${sorted.slice(0, 5).join(', ')} ms`);
  console.log(`main thread wait at end     : ${respond} ms`);
  console.log(`JS heap                     : ${(heap0 / 1e6).toFixed(0)} MB -> ${(heap1 / 1e6).toFixed(0)} MB`);
  console.log(`JS errors                   : ${errors.length ? errors.join(' | ') : 'none'}`);
})().catch((e) => {
  console.error('STRESS FAILED:', e);
  process.exit(1);
});
