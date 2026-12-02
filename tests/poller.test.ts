// Unit tests for src/poller.ts and the scheduling helpers, with a fake clock and fake Grafana.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Poller, PollerRegistry } from '../src/poller.ts';
import type { PollerEnv } from '../src/poller.ts';
import { nextDelayMs, filterKey, MAX_BACKOFF_MS } from '../src/logic.ts';

// ---------- nextDelayMs / filterKey ----------

test('nextDelayMs: normal = configured interval', () => {
  assert.equal(nextDelayMs(15000, 200, 0), 15000);
});

test('nextDelayMs: slow Grafana = at least 2x response time, capped', () => {
  assert.equal(nextDelayMs(5000, 9000, 0), 18000);
  assert.equal(nextDelayMs(5000, 100000, 0), MAX_BACKOFF_MS);
});

test('nextDelayMs: failures double the wait, capped at 60s', () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5, 50].map((e) => nextDelayMs(5000, 0, e)),
    [10000, 20000, 40000, 60000, 60000, 60000]
  );
});

test('nextDelayMs: a configured interval above the cap is respected', () => {
  assert.equal(nextDelayMs(120000, 0, 0), 120000);
  assert.equal(nextDelayMs(120000, 0, 3), 120000);
});

test('nextDelayMs: bad durations are ignored', () => {
  assert.equal(nextDelayMs(5000, NaN, 0), 5000);
  assert.equal(nextDelayMs(5000, -50, 0), 5000);
});

test('filterKey: same filter written differently = same key', () => {
  assert.equal(filterKey('a="1",b="2"'), filterKey(' a="1" , b="2", '));
  assert.equal(filterKey(''), filterKey(undefined));
  assert.notEqual(filterKey('a="1"'), filterKey('a="2"'));
});

// ---------- fake environment ----------

function makeEnv() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; cb: () => void }>();
  const visibleCbs = new Set<() => void>();
  const env = {
    hidden: false,
    calls: [] as string[],
    respond: (_f: string): Promise<any[]> => Promise.resolve([]),
    fetch: (f: string) => {
      env.calls.push(f);
      return env.respond(f);
    },
    isHidden: () => env.hidden,
    onVisible: (cb: () => void) => {
      visibleCbs.add(cb);
      return () => visibleCbs.delete(cb);
    },
    setTimeout: (cb: () => void, ms: number) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, cb });
      return id;
    },
    clearTimeout: (h: unknown) => timers.delete(h as number),
    now: () => now,
    /** Moves the clock forward, running due timers and letting promises settle. */
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        await flush();
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) {
          break;
        }
        timers.delete(due[0]);
        now = due[1].at;
        due[1].cb();
      }
      now = end;
      await flush();
    },
    setNow: (v: number) => (now = v),
    show() {
      env.hidden = false;
      visibleCbs.forEach((cb) => cb());
    },
    pendingTimers: () => timers.size,
    visibleListeners: () => visibleCbs.size,
  };
  return env;
}
const flush = async () => {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
};
const sub = (ms = 5000) => {
  const s = { results: 0, errors: [] as string[], intervalMs: () => ms, onResult: () => s.results++, onError: (m: string) => s.errors.push(m) };
  return s;
};

// ---------- Poller ----------

test('checks immediately, then every interval', async () => {
  const env = makeEnv();
  const p = new Poller('f', env as unknown as PollerEnv);
  const s = sub(5000);
  p.subscribe(s);
  await env.advance(0);
  assert.equal(env.calls.length, 1);
  await env.advance(5000);
  assert.equal(env.calls.length, 2);
  await env.advance(15000);
  assert.equal(env.calls.length, 5);
  assert.equal(s.results, 5);
});

test('two panels, same filter: one request per interval, both get the result', async () => {
  const env = makeEnv();
  const reg = new PollerRegistry(env as unknown as PollerEnv);
  const a = sub(5000);
  const b = sub(5000);
  reg.subscribe('x="1"', a);
  reg.subscribe(' x="1" ', b);
  await env.advance(20000);
  assert.equal(reg.count, 1);
  assert.equal(env.calls.length, 5); // t=0,5,10,15,20 for both panels together
  assert.equal(a.results, 5);
  assert.equal(b.results, 5); // b got the cached first result on joining, then 4 more
});

test('different filters: separate requests', async () => {
  const env = makeEnv();
  const reg = new PollerRegistry(env as unknown as PollerEnv);
  reg.subscribe('a="1"', sub());
  reg.subscribe('b="1"', sub());
  await env.advance(0);
  assert.equal(reg.count, 2);
  assert.deepEqual(env.calls.sort(), ['a="1"', 'b="1"']);
});

test('shared poller uses the shortest interval of its panels', async () => {
  const env = makeEnv();
  const reg = new PollerRegistry(env as unknown as PollerEnv);
  reg.subscribe('', sub(30000));
  reg.subscribe('', sub(10000));
  await env.advance(30000);
  assert.equal(env.calls.length, 4); // 0,10,20,30
});

test('last panel leaving stops all checks and listeners', async () => {
  const env = makeEnv();
  const reg = new PollerRegistry(env as unknown as PollerEnv);
  const u1 = reg.subscribe('', sub());
  const u2 = reg.subscribe('', sub());
  await env.advance(5000);
  u1();
  await env.advance(5000);
  const before = env.calls.length;
  u2();
  await env.advance(60000);
  assert.equal(env.calls.length, before);
  assert.equal(reg.count, 0);
  assert.equal(env.pendingTimers(), 0);
  assert.equal(env.visibleListeners(), 0);
});

test('hidden tab: no requests; one request right away when shown', async () => {
  const env = makeEnv();
  const p = new Poller('', env as unknown as PollerEnv);
  p.subscribe(sub(5000));
  await env.advance(0);
  env.hidden = true;
  await env.advance(60000);
  assert.equal(env.calls.length, 1); // only the first check; the 5s check found the tab hidden and did nothing
  env.show();
  await env.advance(0);
  assert.equal(env.calls.length, 2); // shown again: checks right away
  await env.advance(5000);
  assert.equal(env.calls.length, 3); // then back to every 5s
});

test('tab hidden from the start: no request until shown', async () => {
  const env = makeEnv();
  env.hidden = true;
  const p = new Poller('', env as unknown as PollerEnv);
  p.subscribe(sub(5000));
  await env.advance(60000);
  assert.equal(env.calls.length, 0);
  env.show();
  await env.advance(0);
  assert.equal(env.calls.length, 1);
});

test('showing the tab twice does not start two loops', async () => {
  const env = makeEnv();
  const p = new Poller('', env as unknown as PollerEnv);
  p.subscribe(sub(5000));
  await env.advance(0);
  env.show();
  env.show();
  await env.advance(20000);
  assert.equal(env.calls.length, 5);
});

test('failing Grafana: waits 10s, 20s, 40s, 60s, 60s; back to normal after success', async () => {
  const env = makeEnv();
  env.respond = () => Promise.reject({ data: { message: 'boom' } });
  const p = new Poller('', env as unknown as PollerEnv);
  const s = sub(5000);
  p.subscribe(s);
  await env.advance(0);
  const times: number[] = [env.now()];
  for (let i = 0; i < 5; i++) {
    const before = env.calls.length;
    while (env.calls.length === before) {
      await env.advance(1000);
    }
    times.push(env.now());
  }
  const gaps = times.slice(1).map((t, i) => t - times[i]);
  assert.deepEqual(gaps, [10000, 20000, 40000, 60000, 60000]);
  assert.equal(s.errors[0], 'boom');
  env.respond = () => Promise.resolve([]);
  await env.advance(60000);
  const n = env.calls.length;
  await env.advance(5000);
  assert.equal(env.calls.length, n + 1);
});

test('slow Grafana: never two requests at once, waits 2x response time', async () => {
  const env = makeEnv();
  let inFlight = 0;
  let maxInFlight = 0;
  env.respond = () => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    return new Promise((resolve) =>
      env.setTimeout(() => {
        inFlight--;
        resolve([]);
      }, 9000)
    );
  };
  const p = new Poller('', env as unknown as PollerEnv);
  p.subscribe(sub(5000));
  await env.advance(120000);
  assert.equal(maxInFlight, 1);
  // each cycle = 9s answer + 18s wait = 27s -> 5 requests in 120s
  assert.equal(env.calls.length, 5);
});

test('a panel unsubscribing during a request is not called afterwards', async () => {
  const env = makeEnv();
  let release!: () => void;
  env.respond = () => new Promise((r) => (release = () => r([])));
  const reg = new PollerRegistry(env as unknown as PollerEnv);
  const s = sub();
  const unsub = reg.subscribe('', s);
  await env.advance(0);
  unsub();
  release();
  await env.advance(0);
  assert.equal(s.results, 0);
});
