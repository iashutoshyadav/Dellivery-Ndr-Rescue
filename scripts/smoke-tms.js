// End-to-end smoke test against a running app AND the real TMS sandbox,
// driving the app exactly the way the organisers' tests do (eval hooks).
//
//   APP_URL=http://localhost:3000 TMS_API_KEY=tms_xxx npm run smoke
// (creates a fresh sandbox tenant if TMS_API_KEY is not set)
const APP = (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
const TMS = (process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net').replace(/\/$/, '');

async function tms(method, path, key, body) {
  for (let i = 0; i < 8; i++) {
    const r = await fetch(TMS + path, { method, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (r.status >= 500 || r.status === 429) { await new Promise((s) => setTimeout(s, 1500 * (i + 1))); continue; }
    return r.json();
  }
  throw new Error(`TMS ${path} failing`);
}

async function app(path, body) {
  const r = await fetch(APP + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${path} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
}

let key = process.env.TMS_API_KEY;
if (!key) {
  const t = await fetch(`${TMS}/v1/sandbox/tenants`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'ndr-rescue-smoke' }) }).then((r) => r.json());
  key = t.api_key;
  console.log('created sandbox tenant', t.tenant_id);
}

const scenarios = [
  { reason_code: 'CUSTOMER_NOT_REACHABLE', language: 'hi', turns: ['हाँ चाहिए, कल शाम में आ जाइए।', 'हाँ, सही है'], expect: (s) => s.status === 'REATTEMPT_SCHEDULED' && s.next_attempt?.slot === 'evening' },
  { reason_code: 'ADDRESS_ISSUE', language: null, turns: ['Address galat hai. Flat 302, Shanti Apartments, Sector 21, SBI ATM ke paas, pincode 41102', 'Sorry, 411021 hai', 'Haan sahi hai'], expect: (s) => s.address?.pincode === '411021' && s.address?.landmark === 'SBI ATM' },
  { reason_code: 'COD_NOT_READY', language: 'ta', turns: ['பணம் இல்லை. ஆன்லைனில் செலுத்தலாமா?', 'ஆம், சரி'], expect: (s) => /PREPAID/.test(s.payment_mode) },
  { reason_code: 'CUSTOMER_REFUSED', language: 'en', turns: ['I never ordered this. Cancel it.', 'Yes, correct'], expect: (s) => s.status === 'RTO_CONFIRMED' },
  { reason_code: 'CUSTOMER_NOT_REACHABLE', language: 'en', turns: ['STOP'], expect: (s) => s.opted_out === true },
];

let pass = 0;
for (const sc of scenarios) {
  const ndr = await tms('POST', '/v1/sandbox/ndr', key, { reason_code: sc.reason_code, language: sc.language, customer_name: 'Smoke Test' });
  const start = await app('/api/eval/conversations', { awb: ndr.awb, tms_api_key: key });
  console.log(`\n=== ${sc.reason_code} (${sc.language || 'hinglish'}) awb=${ndr.awb}`);
  console.log('BOT:', start.messages.map((m) => m.text).join(' | '));
  for (const t of sc.turns) {
    const r = await app(`/api/eval/conversations/${start.conversation_id}/messages`, { text: t });
    console.log('CUSTOMER:', t);
    console.log('BOT:', r.messages.map((m) => m.text).join(' | ') || '(no reply)');
  }
  const ship = await tms('GET', `/v1/shipments/${ndr.awb}`, key);
  const ok = sc.expect(ship);
  pass += ok ? 1 : 0;
  console.log(ok ? 'PASS' : 'FAIL', JSON.stringify({ status: ship.status, next_attempt: ship.next_attempt, address: ship.address, payment_mode: ship.payment_mode, opted_out: ship.opted_out }));
  console.log('TMS timeline:', ship.timeline.map((e) => e.event).join(' -> '));
}
console.log(`\n${pass}/${scenarios.length} scenarios passed`);
process.exit(pass === scenarios.length ? 0 : 1);
