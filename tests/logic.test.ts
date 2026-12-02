// Unit tests for src/logic.ts. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  diffAlerts,
  parseMatchers,
  safeUrl,
  severityKind,
  pollIntervalMs,
  toastDurationMs,
  sortNewestFirst,
  listNames,
  alertName,
  alertSummary,
  isFiring,
} from '../src/logic.ts';

type A = any;
const alert = (fp: string, extra: Partial<A> = {}): A => ({
  fingerprint: fp,
  labels: { alertname: `alert-${fp}` },
  annotations: {},
  startsAt: '2026-12-02T10:00:00Z',
  endsAt: '2026-12-02T11:00:00Z',
  updatedAt: '2026-12-02T10:00:00Z',
  status: { state: 'active', silencedBy: [], inhibitedBy: [] },
  ...extra,
});
const silenced = (fp: string) => alert(fp, { status: { state: 'suppressed', silencedBy: ['s1'], inhibitedBy: [] } });
const fps = (list: A[]) => list.map((a) => a.fingerprint).sort();

// ---------- diffAlerts ----------

test('first check: everything firing counts as started, nothing resolved', () => {
  const d = diffAlerts(null, [alert('a'), alert('b')]);
  assert.deepEqual(fps(d.started), ['a', 'b']);
  assert.deepEqual(d.resolved, []);
  assert.deepEqual(d.suppressed, []);
  assert.equal(d.firing.size, 2);
});

test('first check with no alerts', () => {
  const d = diffAlerts(null, []);
  assert.deepEqual(d.started, []);
  assert.equal(d.firing.size, 0);
});

test('no change between checks: no toasts', () => {
  const d1 = diffAlerts(null, [alert('a')]);
  const d2 = diffAlerts(d1.firing, [alert('a')]);
  assert.deepEqual(d2.started, []);
  assert.deepEqual(d2.resolved, []);
  assert.deepEqual(d2.suppressed, []);
});

test('new alert starts firing', () => {
  const d1 = diffAlerts(null, [alert('a')]);
  const d2 = diffAlerts(d1.firing, [alert('a'), alert('b')]);
  assert.deepEqual(fps(d2.started), ['b']);
});

test('alert disappears: resolved', () => {
  const d1 = diffAlerts(null, [alert('a'), alert('b')]);
  const d2 = diffAlerts(d1.firing, [alert('b')]);
  assert.deepEqual(fps(d2.resolved), ['a']);
  assert.deepEqual(d2.started, []);
});

test('everything resolves at once', () => {
  const d1 = diffAlerts(null, [alert('a'), alert('b'), alert('c')]);
  const d2 = diffAlerts(d1.firing, []);
  assert.deepEqual(fps(d2.resolved), ['a', 'b', 'c']);
  assert.equal(d2.firing.size, 0);
});

test('alert gets silenced: suppressed, NOT resolved', () => {
  const d1 = diffAlerts(null, [alert('a')]);
  const d2 = diffAlerts(d1.firing, [silenced('a')]);
  assert.deepEqual(fps(d2.suppressed), ['a']);
  assert.deepEqual(d2.resolved, []);
  assert.equal(d2.firing.size, 0);
});

test('silence expires: alert counts as started again', () => {
  const d1 = diffAlerts(null, [alert('a')]);
  const d2 = diffAlerts(d1.firing, [silenced('a')]);
  const d3 = diffAlerts(d2.firing, [alert('a')]);
  assert.deepEqual(fps(d3.started), ['a']);
});

test('silenced alert that then resolves: no resolved toast (it was not firing)', () => {
  const d1 = diffAlerts(null, [silenced('a')]);
  const d2 = diffAlerts(d1.firing, []);
  assert.deepEqual(d2.resolved, []);
  assert.deepEqual(d2.started, []);
});

test('already-silenced alert on first check is not announced', () => {
  const d = diffAlerts(null, [silenced('a'), alert('b')]);
  assert.deepEqual(fps(d.started), ['b']);
});

test('inhibited alert is not firing', () => {
  const d = diffAlerts(null, [alert('a', { status: { state: 'suppressed', silencedBy: [], inhibitedBy: ['x'] } })]);
  assert.deepEqual(d.started, []);
});

test('unprocessed alert is not firing yet', () => {
  const d = diffAlerts(null, [alert('a', { status: { state: 'unprocessed', silencedBy: [], inhibitedBy: [] } })]);
  assert.deepEqual(d.started, []);
});

test('flapping: fire, resolve, fire again gives started each time', () => {
  let prev = diffAlerts(null, []).firing;
  const d1 = diffAlerts(prev, [alert('a')]);
  const d2 = diffAlerts(d1.firing, []);
  const d3 = diffAlerts(d2.firing, [alert('a')]);
  assert.deepEqual(fps(d1.started), ['a']);
  assert.deepEqual(fps(d2.resolved), ['a']);
  assert.deepEqual(fps(d3.started), ['a']);
});

test('duplicate fingerprints in the response count once', () => {
  const d = diffAlerts(null, [alert('a'), alert('a')]);
  assert.equal(d.started.length, 1);
});

test('malformed entries are ignored, not crashed on', () => {
  const d = diffAlerts(null, [null as A, {} as A, alert('', {}), alert('ok')]);
  assert.deepEqual(fps(d.started), ['ok']);
});

test('missing status is treated as not firing', () => {
  const d = diffAlerts(null, [alert('a', { status: undefined })]);
  assert.deepEqual(d.started, []);
});

test('alert whose labels changed (new fingerprint): old resolved, new started', () => {
  const d1 = diffAlerts(null, [alert('old')]);
  const d2 = diffAlerts(d1.firing, [alert('new')]);
  assert.deepEqual(fps(d2.resolved), ['old']);
  assert.deepEqual(fps(d2.started), ['new']);
});

test('large burst: 500 alerts', () => {
  const many = Array.from({ length: 500 }, (_, i) => alert(`f${i}`));
  const d = diffAlerts(diffAlerts(null, []).firing, many);
  assert.equal(d.started.length, 500);
  const d2 = diffAlerts(d.firing, []);
  assert.equal(d2.resolved.length, 500);
});

// ---------- parseMatchers ----------

test('parseMatchers: empty / whitespace / null', () => {
  assert.deepEqual(parseMatchers(''), []);
  assert.deepEqual(parseMatchers('   '), []);
  assert.deepEqual(parseMatchers(undefined), []);
  assert.deepEqual(parseMatchers(null), []);
});

test('parseMatchers: single and multiple', () => {
  assert.deepEqual(parseMatchers('severity="critical"'), ['severity="critical"']);
  assert.deepEqual(parseMatchers('a="1", b!="2" ,c=~"x.*"'), ['a="1"', 'b!="2"', 'c=~"x.*"']);
});

test('parseMatchers: commas inside quotes are kept', () => {
  assert.deepEqual(parseMatchers('team=~"db,web", sev="x"'), ['team=~"db,web"', 'sev="x"']);
});

test('parseMatchers: escaped quotes inside a value', () => {
  assert.deepEqual(parseMatchers('msg="say \\"hi, there\\"", a="1"'), ['msg="say \\"hi, there\\""', 'a="1"']);
});

test('parseMatchers: trailing and double commas are ignored', () => {
  assert.deepEqual(parseMatchers('a="1",,b="2",'), ['a="1"', 'b="2"']);
});

test('parseMatchers: non-ASCII values', () => {
  assert.deepEqual(parseMatchers('team="צוות", env="prod"'), ['team="צוות"', 'env="prod"']);
});

// ---------- small helpers ----------

test('severityKind mapping (case and spaces ignored, unknown = error)', () => {
  const k = (s: unknown) => severityKind(alert('x', { labels: { severity: s } }));
  assert.equal(k('critical'), 'error');
  assert.equal(k('CRITICAL'), 'error');
  assert.equal(k(' Warning '), 'warning');
  assert.equal(k('warn'), 'warning');
  assert.equal(k('info'), 'info');
  assert.equal(k('low'), 'info');
  assert.equal(k('banana'), 'error');
  assert.equal(k(undefined), 'error');
  assert.equal(severityKind(alert('x', { labels: undefined })), 'error');
});

test('safeUrl allows only http(s)', () => {
  assert.equal(safeUrl('http://localhost:3001/alerting/x'), 'http://localhost:3001/alerting/x');
  assert.equal(safeUrl('https://g.example.com/a'), 'https://g.example.com/a');
  assert.equal(safeUrl('/alerting/grafana/x/view'), '/alerting/grafana/x/view');
  assert.equal(safeUrl('javascript:alert(1)'), undefined);
  assert.equal(safeUrl(' JavaScript:alert(1)'), undefined);
  assert.equal(safeUrl('data:text/html,<script>1</script>'), undefined);
  assert.equal(safeUrl(''), undefined);
  assert.equal(safeUrl(undefined), undefined);
});

test('pollIntervalMs clamps to >= 5s and handles bad input', () => {
  assert.equal(pollIntervalMs(15), 15000);
  assert.equal(pollIntervalMs(1), 5000);
  assert.equal(pollIntervalMs(0), 15000);
  assert.equal(pollIntervalMs(-3), 15000);
  assert.equal(pollIntervalMs(undefined), 15000);
  assert.equal(pollIntervalMs(NaN), 15000);
  assert.equal(pollIntervalMs('30' as any), 30000);
});

test('toastDurationMs: 0/negative/invalid = until closed', () => {
  assert.equal(toastDurationMs(8), 8000);
  assert.equal(toastDurationMs(0), Infinity);
  assert.equal(toastDurationMs(-1), Infinity);
  assert.equal(toastDurationMs(undefined), Infinity);
});

test('sortNewestFirst, invalid dates last, input not mutated', () => {
  const list = [
    alert('old', { startsAt: '2026-01-01T00:00:00Z' }),
    alert('bad', { startsAt: 'not a date' }),
    alert('new', { startsAt: '2026-12-01T00:00:00+02:00' }),
  ];
  const copy = [...list];
  assert.deepEqual(sortNewestFirst(list).map((a: A) => a.fingerprint), ['new', 'old', 'bad']);
  assert.deepEqual(list, copy);
});

test('alertName / alertSummary fallbacks', () => {
  assert.equal(alertName(alert('fp1', { labels: {} })), 'fp1');
  assert.equal(alertName(alert('fp1', { labels: undefined })), 'fp1');
  assert.equal(alertSummary(alert('x', { annotations: { description: 'd' } })), 'd');
  assert.equal(alertSummary(alert('x', { annotations: { summary: 's', description: 'd' } })), 's');
  assert.equal(alertSummary(alert('x', { annotations: undefined })), undefined);
});

test('listNames', () => {
  assert.equal(listNames([alert('a')]), 'alert-a');
  assert.equal(listNames([alert('a'), alert('b'), alert('c'), alert('d'), alert('e')]), 'alert-a, alert-b, alert-c and 2 more');
});

test('isFiring', () => {
  assert.equal(isFiring(alert('a')), true);
  assert.equal(isFiring(silenced('a')), false);
});
