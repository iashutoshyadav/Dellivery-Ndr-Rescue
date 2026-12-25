import { istToday, addDays, weekdayOf, daysBetween } from '../agent/dates.js';

/**
 * In-memory TMS that behaves like the sandbox, exposed as a fetch() implementation
 * so the real TmsClient (retries, rate limiting, idempotency) is exercised.
 *
 * Failure injection:
 *  failBefore  - probability of a 500 before anything happens
 *  loseAfter   - probability that a WRITE commits but the response is lost (500)
 *  rateLimit   - probability of a 429 with Retry-After: 1
 */
export class MockTms {
  constructor({ now = () => new Date(), failBefore = 0, loseAfter = 0, rateLimit = 0, seed = 42, unserviceable = ['999999'] } = {}) {
    this.now = now;
    this.failBefore = failBefore;
    this.loseAfter = loseAfter;
    this.rateLimit = rateLimit;
    this.rand = mulberry32(seed);
    this.unserviceable = new Set(unserviceable);
    this.ndrs = new Map();
    this.shipments = new Map();
    this.idem = new Map(); // key -> response body
    this.log = []; // every committed write {awb, action, body, key}
    this.counter = 0;
  }

  addNdr(ndr) {
    this.ndrs.set(ndr.awb, { ...ndr, status: 'open' });
    this.shipments.set(ndr.awb, {
      awb: ndr.awb, brand: ndr.brand, status: 'NDR', payment_mode: ndr.payment_mode || 'COD', cod_amount: ndr.cod_amount,
      address: { ...ndr.address }, next_attempt: null, opted_out: false, payment_link: null,
      timeline: [{ at: ndr.attempted_at, event: 'DELIVERY_FAILED', detail: ndr.reason_code }],
    });
    return ndr;
  }

  createNdr({ reason_code = 'CUSTOMER_NOT_REACHABLE', language = null, customer_name = 'Test User', city = 'Mumbai', pincode = '400013', brand = 'Wakefit' } = {}) {
    const n = ++this.counter;
    return this.addNdr({
      ndr_id: `NDRM${String(n).padStart(6, '0')}`, awb: `DLVM${String(100000 + n)}`, brand, reason_code,
      courier_remark: 'Courier remark', attempt_no: 1, attempted_at: this.now().toISOString(), payment_mode: 'COD', cod_amount: 499,
      customer: { name: customer_name, phone: String(9000000000 + n), preferred_language: language },
      address: { line1: '108, Civil Lines', city, pincode }, items: [{ sku: 'SKU1', name: 'Kurta', qty: 1 }],
    });
  }

  writesFor(awb, action) {
    return this.log.filter((w) => w.awb === awb && (!action || w.action === action));
  }

  // fetch-compatible
  fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const method = opts.method || 'GET';
    const headers = opts.headers || {};
    const key = headers['Idempotency-Key'];
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (this.rand() < this.rateLimit) return resp(429, { error: { code: 'RATE_LIMITED' } }, { 'retry-after': '1' });
    if (this.rand() < this.failBefore) return resp(500, { error: { code: 'INTERNAL', message: 'Upstream timeout' } });

    const p = u.pathname;
    if (method === 'GET' && p === '/v1/ndr') {
      const awb = u.searchParams.get('awb');
      let list = [...this.ndrs.values()];
      if (awb) list = list.filter((x) => x.awb === awb);
      const status = u.searchParams.get('status');
      if (status) list = list.filter((x) => x.status === status);
      const page = +(u.searchParams.get('page') || 1);
      const per = +(u.searchParams.get('per_page') || 50);
      const data = list.slice((page - 1) * per, page * per);
      return resp(200, { data, page, per_page: per, total: list.length, next_page: page * per < list.length ? page + 1 : null });
    }
    let m = p.match(/^\/v1\/pincodes\/(.+)$/);
    if (method === 'GET' && m) {
      const pin = m[1];
      const valid = /^[1-9]\d{5}$/.test(pin);
      return resp(200, { pincode: pin, valid, serviceable: valid && !this.unserviceable.has(pin) });
    }
    m = p.match(/^\/v1\/shipments\/([^/]+)$/);
    if (method === 'GET' && m) {
      const s = this.shipments.get(m[1]);
      return s ? resp(200, s) : resp(404, { error: { code: 'NOT_FOUND' } });
    }
    m = p.match(/^\/v1\/shipments\/([^/]+)\/(reattempt|address|payment-mode|rto|opt-out)$/);
    if (method === 'POST' && m) {
      const [, awb, action] = m;
      const s = this.shipments.get(awb);
      if (!s) return resp(404, { error: { code: 'NOT_FOUND' } });
      if (key && this.idem.has(key)) return resp(200, this.idem.get(key));
      const err = this.#validate(action, body);
      if (err) return resp(422, { error: err });
      this.#apply(s, action, body);
      this.log.push({ awb, action, body, key });
      const out = { awb, status: s.status, next_attempt: s.next_attempt, address: s.address, payment_mode: s.payment_mode, payment_link: s.payment_link, opted_out: s.opted_out };
      if (key) this.idem.set(key, out);
      if (this.rand() < this.loseAfter) return resp(500, { error: { code: 'INTERNAL', message: 'Upstream timeout' } });
      return resp(200, out);
    }
    return resp(404, { error: { code: 'NOT_FOUND' } });
  };

  #validate(action, b) {
    if (action === 'reattempt') {
      if (!['morning', 'afternoon', 'evening'].includes(b?.slot)) return { code: 'BAD_SLOT', message: 'bad slot' };
      const today = istToday(this.now());
      if (!/^\d{4}-\d{2}-\d{2}$/.test(b?.date || '')) return { code: 'BAD_DATE', message: 'bad date' };
      if (weekdayOf(b.date) === 0) return { code: 'SUNDAY', message: 'No deliveries on Sunday' };
      const d = daysBetween(today, b.date);
      if (d < 0 || d > 3) return { code: 'BAD_DATE', message: `date must be between ${today} and ${addDays(today, 3)}` };
    }
    if (action === 'address') {
      if (!/^\d{6}$/.test(b?.pincode || '')) return { code: 'BAD_PINCODE', message: 'pincode must be 6 digits' };
      if (this.unserviceable.has(b.pincode)) return { code: 'NOT_SERVICEABLE', message: 'We do not deliver to this pincode' };
    }
    return null;
  }

  #apply(s, action, b) {
    const at = this.now().toISOString();
    if (action === 'reattempt') { s.status = 'REATTEMPT_SCHEDULED'; s.next_attempt = { date: b.date, slot: b.slot }; s.timeline.push({ at, event: 'REATTEMPT_SCHEDULED', detail: `${b.date} ${b.slot}` }); }
    if (action === 'address') { s.address = { line1: b.line1, landmark: b.landmark, city: b.city, pincode: b.pincode }; s.timeline.push({ at, event: 'ADDRESS_UPDATED', detail: b.pincode }); }
    if (action === 'payment-mode') { s.payment_mode = 'PREPAID_PENDING'; s.payment_link = `https://pay.dellivery.example/${s.awb}`; s.timeline.push({ at, event: 'PAYMENT_LINK_SENT' }); }
    if (action === 'rto') { s.status = 'RTO_CONFIRMED'; s.timeline.push({ at, event: 'RTO_CONFIRMED', detail: b.reason }); }
    if (action === 'opt-out') { s.opted_out = true; s.timeline.push({ at, event: 'OPTED_OUT' }); }
  }
}

function resp(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
