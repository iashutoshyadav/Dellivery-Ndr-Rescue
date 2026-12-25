import crypto from 'node:crypto';
import { RateLimiter } from './rateLimiter.js';
import { log } from '../safety/pii.js';

// Shared limiter: every TmsClient for the same API key draws from one budget.
export const sharedLimiter = new RateLimiter({ perMinute: 28 });

const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Client for the Dellivery TMS sandbox.
 * - Rate limited per key (sliding window) and honours 429 Retry-After.
 * - Retries 5xx, timeouts and network errors with exponential backoff + jitter.
 * - Every write carries an Idempotency-Key, and the SAME key is reused across
 *   retries, so a write whose response was lost is deduplicated by the TMS.
 * - 4xx (validation) errors are returned, never retried.
 */
export class TmsClient {
  constructor({
    baseUrl,
    apiKey,
    limiter = sharedLimiter,
    fetchImpl = globalThis.fetch,
    maxRetries = 6,
    timeoutMs = 8000,
    sleep = sleepDefault,
    baseBackoffMs = 400,
  }) {
    if (!apiKey) throw new Error('TMS api key required');
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.apiKey = apiKey;
    this.limiter = limiter;
    this.fetch = fetchImpl;
    this.maxRetries = maxRetries;
    this.timeoutMs = timeoutMs;
    this.sleep = sleep;
    this.baseBackoffMs = baseBackoffMs;
    this.stats = { requests: 0, retries: 0, rateLimited: 0, serverErrors: 0 };
  }

  get tenantId() {
    return crypto.createHash('sha256').update(this.apiKey).digest('hex').slice(0, 12);
  }

  backoff(attempt) {
    const base = Math.min(10_000, this.baseBackoffMs * 2 ** attempt);
    return base / 2 + Math.random() * (base / 2);
  }

  async request(method, path, { body, idempotencyKey } = {}) {
    let lastStatus = 0;
    let lastError = null;
    let attempts = 0;
    let rateLimitedCount = 0;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      await this.limiter.acquire(this.apiKey);
      attempts++;
      this.stats.requests++;
      let res;
      try {
        const headers = { Authorization: `Bearer ${this.apiKey}`, Accept: 'application/json' };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
        res = await this.fetch(this.baseUrl + path, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        // Timeout or network failure: the write may or may not have happened.
        lastError = { code: 'NETWORK', message: err?.name === 'TimeoutError' ? 'timeout' : String(err?.message || err) };
        lastStatus = 0;
        this.stats.retries++;
        if (attempt < this.maxRetries) await this.sleep(this.backoff(attempt));
        continue;
      }

      lastStatus = res.status;
      let data = null;
      try {
        const text = await res.text();
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }

      if (res.status === 429) {
        this.stats.rateLimited++;
        rateLimitedCount++;
        const ra = Number(res.headers.get('retry-after'));
        const waitMs = Number.isFinite(ra) && ra > 0 ? ra * 1000 : 5000;
        this.limiter.pause(this.apiKey, waitMs);
        // 429 means "not processed", so it does not burn a retry (bounded separately).
        if (rateLimitedCount <= 10) attempt--;
        lastError = data?.error || { code: 'RATE_LIMITED' };
        continue;
      }
      if (res.status >= 500) {
        this.stats.serverErrors++;
        this.stats.retries++;
        lastError = data?.error || { code: 'SERVER_ERROR' };
        log('warn', `TMS ${method} ${path} -> ${res.status}, retry ${attempt + 1}/${this.maxRetries}`);
        if (attempt < this.maxRetries) await this.sleep(this.backoff(attempt));
        continue;
      }
      if (res.ok) return { ok: true, status: res.status, data, attempts };
      // 4xx: a definitive answer from the TMS. Do not retry.
      return { ok: false, status: res.status, error: data?.error || { code: 'HTTP_' + res.status }, attempts, definitive: true };
    }
    // Retries exhausted. For writes this is ambiguous: the caller should verify.
    return { ok: false, status: lastStatus, error: lastError || { code: 'UNAVAILABLE' }, attempts, ambiguous: true };
  }

  // ---- reads ----
  listNdr({ status = 'open', page = 1, perPage = 50 } = {}) {
    return this.request('GET', `/v1/ndr?status=${encodeURIComponent(status)}&page=${page}&per_page=${perPage}`);
  }

  // Walks every page until next_page is null. Yields NDR events.
  async *iterateNdr({ status = 'open', perPage = 50, maxPages = 1000 } = {}) {
    let page = 1;
    for (let i = 0; i < maxPages && page; i++) {
      const r = await this.listNdr({ status, page, perPage });
      if (!r.ok) throw Object.assign(new Error(`NDR page ${page} failed`), { result: r });
      for (const ndr of r.data?.data || []) yield ndr;
      page = r.data?.next_page ?? null;
    }
  }

  async getNdrByAwb(awb) {
    const r = await this.request('GET', `/v1/ndr?awb=${encodeURIComponent(awb)}`);
    if (!r.ok) return r;
    return { ...r, data: r.data?.data?.[0] || null };
  }

  getShipment(awb) {
    return this.request('GET', `/v1/shipments/${encodeURIComponent(awb)}`);
  }

  checkPincode(pincode) {
    return this.request('GET', `/v1/pincodes/${encodeURIComponent(pincode)}`);
  }

  // ---- writes (always idempotent) ----
  reattempt(awb, { date, slot, note }, idempotencyKey) {
    return this.request('POST', `/v1/shipments/${encodeURIComponent(awb)}/reattempt`, { body: { date, slot, note }, idempotencyKey });
  }

  updateAddress(awb, { line1, landmark, city, pincode }, idempotencyKey) {
    return this.request('POST', `/v1/shipments/${encodeURIComponent(awb)}/address`, { body: { line1, landmark, city, pincode }, idempotencyKey });
  }

  setPaymentMode(awb, mode, idempotencyKey) {
    return this.request('POST', `/v1/shipments/${encodeURIComponent(awb)}/payment-mode`, { body: { mode }, idempotencyKey });
  }

  rto(awb, reason, idempotencyKey) {
    return this.request('POST', `/v1/shipments/${encodeURIComponent(awb)}/rto`, { body: { reason }, idempotencyKey });
  }

  optOut(awb, idempotencyKey) {
    return this.request('POST', `/v1/shipments/${encodeURIComponent(awb)}/opt-out`, { body: {}, idempotencyKey });
  }

  createSandboxNdr({ reason_code, language, customer_name }) {
    return this.request('POST', '/v1/sandbox/ndr', { body: { reason_code, language, customer_name } });
  }

  registerWebhook(url) {
    return this.request('POST', '/v1/webhooks', { body: { url } });
  }
}

// Deterministic idempotency key: same NDR + same action + same payload => same key.
export function idempotencyKey(ndrId, action, payload) {
  const h = crypto.createHash('sha256').update(stableStringify(payload || {})).digest('hex').slice(0, 16);
  return `ndrr-${ndrId}-${action}-${h}`;
}

function stableStringify(o) {
  if (o === null || typeof o !== 'object') return JSON.stringify(o);
  if (Array.isArray(o)) return `[${o.map(stableStringify).join(',')}]`;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(',')}}`;
}
