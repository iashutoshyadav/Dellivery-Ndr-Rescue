import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TmsClient, idempotencyKey } from '../src/tms/client.js';
import { RateLimiter } from '../src/tms/rateLimiter.js';
import { MockTms } from '../src/tms/mockTms.js';

const fast = (fetchImpl, extra = {}) => new TmsClient({ baseUrl: 'http://mock', apiKey: 'k', limiter: new RateLimiter({ perMinute: 1e9 }), fetchImpl, sleep: async () => {}, baseBackoffMs: 0, ...extra });

test('retries 5xx and returns the eventual success', async () => {
  let n = 0;
  const c = fast(async () => (++n < 3 ? new Response('{"error":{"code":"INTERNAL"}}', { status: 500 }) : new Response('{"ok":1}', { status: 200 })));
  const r = await c.request('GET', '/x');
  assert.equal(r.ok, true);
  assert.equal(r.attempts, 3);
});

test('does not retry 4xx', async () => {
  let n = 0;
  const c = fast(async () => { n++; return new Response('{"error":{"code":"BAD_DATE"}}', { status: 422 }); });
  const r = await c.request('POST', '/x', { body: {} });
  assert.equal(r.ok, false);
  assert.equal(r.definitive, true);
  assert.equal(n, 1);
});

test('honours 429 Retry-After without burning retries', async () => {
  let n = 0;
  const paused = [];
  const limiter = new RateLimiter({ perMinute: 1e9 });
  const orig = limiter.pause.bind(limiter);
  limiter.pause = (k, ms) => { paused.push(ms); orig(k, 0); };
  const c = new TmsClient({ baseUrl: 'http://m', apiKey: 'k', limiter, sleep: async () => {}, baseBackoffMs: 0, maxRetries: 1,
    fetchImpl: async () => (++n <= 3 ? new Response('{}', { status: 429, headers: { 'retry-after': '2' } }) : new Response('{"ok":1}', { status: 200 })) });
  const r = await c.request('GET', '/x');
  assert.equal(r.ok, true);
  assert.deepEqual(paused, [2000, 2000, 2000]);
});

test('same idempotency key is reused across retries (lost response is deduped)', async () => {
  const tms = new MockTms({ loseAfter: 1 });
  const ndr = tms.createNdr();
  const keys = [];
  const c = fast(async (url, opts) => { keys.push(opts.headers['Idempotency-Key']); return tms.fetch(url, opts); }, { maxRetries: 3 });
  const key = idempotencyKey(ndr.ndr_id, 'reattempt', { date: 'x' });
  const today = new Date().toISOString().slice(0, 10);
  await c.reattempt(ndr.awb, { date: today, slot: 'evening' }, key);
  assert.ok(keys.every((k) => k === key));
  assert.ok(tms.writesFor(ndr.awb, 'reattempt').length <= 1);
});

test('pagination walks every page', async () => {
  const tms = new MockTms();
  for (let i = 0; i < 123; i++) tms.createNdr();
  const c = fast(tms.fetch);
  let n = 0;
  for await (const _ of c.iterateNdr({ perPage: 50 })) n++;
  assert.equal(n, 123);
});

test('rate limiter caps requests per window', async () => {
  let t = 0;
  const waits = [];
  const rl = new RateLimiter({ perMinute: 3, now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; } });
  for (let i = 0; i < 5; i++) await rl.acquire('k');
  assert.ok(waits.length >= 1);
  assert.ok(t >= 60_000);
});

test('idempotency keys are deterministic and payload-sensitive', () => {
  assert.equal(idempotencyKey('N1', 'reattempt', { slot: 'a', date: 'b' }), idempotencyKey('N1', 'reattempt', { date: 'b', slot: 'a' }));
  assert.notEqual(idempotencyKey('N1', 'reattempt', { date: 'b' }), idempotencyKey('N1', 'reattempt', { date: 'c' }));
});
