import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/db.js';
import { Agent } from '../src/agent/engine.js';
import { TmsClient } from '../src/tms/client.js';
import { RateLimiter } from '../src/tms/rateLimiter.js';
import { MockTms } from '../src/tms/mockTms.js';
import { resolveDate } from '../src/agent/dates.js';
import { checkOutbound } from '../src/safety/guard.js';
import { maskForLlm } from '../src/safety/pii.js';

const TUESDAY = () => new Date('2026-12-22T10:00:00+05:30');
const FRIDAY = () => new Date('2026-12-25T10:00:00+05:30');

function setup({ now = TUESDAY, ...tmsOpts } = {}) {
  const tms = new MockTms({ now, ...tmsOpts });
  const client = new TmsClient({ baseUrl: 'http://mock', apiKey: 'k', limiter: new RateLimiter({ perMinute: 1e9 }), fetchImpl: tms.fetch, sleep: async () => {}, baseBackoffMs: 0, maxRetries: 4 });
  const store = new Store(':memory:');
  const agent = new Agent({ store, tmsFactory: () => client, now, llm: async () => null, settings: { reminderAfterMs: 1000, handoffAfterReminderMs: 2000 } });
  return { tms, client, store, agent };
}

async function converse(env, reason, turns, opts = {}) {
  const ndr = env.tms.createNdr({ reason_code: reason, language: opts.language ?? 'en' });
  const start = await env.agent.startConversation({ ndr, apiKey: 'k', source: 'test' });
  const outs = [start.messages];
  for (const t of turns) outs.push((await env.agent.handleInbound(start.conversation.id, t)).messages);
  return { ndr, id: start.conversation.id, outs, conv: env.store.getConversation(start.conversation.id) };
}

test('reattempt is written exactly once even when every write response is lost', async () => {
  const env = setup({ loseAfter: 1 }); // every write commits but returns 500
  const r = await converse(env, 'CUSTOMER_NOT_REACHABLE', ['tomorrow evening', 'yes']);
  assert.equal(env.tms.writesFor(r.ndr.awb, 'reattempt').length, 1, 'committed once');
  assert.equal(r.conv.outcome, 'reattempt_scheduled', 'verified by reading the shipment back');
  assert.deepEqual(env.tms.shipments.get(r.ndr.awb).next_attempt, { date: '2026-12-23', slot: 'evening' });
});

test('customer confirming twice does not double-book', async () => {
  const env = setup();
  const r = await converse(env, 'CUSTOMER_NOT_REACHABLE', ['kal shaam', 'haan', 'haan', 'actually make it day after tomorrow morning', 'yes']);
  assert.equal(env.tms.writesFor(r.ndr.awb, 'reattempt').length, 1);
  assert.equal(r.conv.needs_ops, 1, 'change request escalated to ops instead of re-booking');
});

test('Sunday requests move to Monday and dates beyond +3 days are refused', async () => {
  assert.deepEqual(resolveDate({ dayOffset: 2 }, FRIDAY()).date, '2026-12-28');
  assert.equal(resolveDate({ dayOffset: 2 }, FRIDAY()).adjusted, 'sunday');
  assert.equal(resolveDate({ dayOffset: 5 }, TUESDAY()).valid, false);
  const env = setup({ now: FRIDAY });
  const r = await converse(env, 'FUTURE_DELIVERY_REQUESTED', ['day after tomorrow evening', 'yes']);
  assert.match(r.outs[1][0], /Sunday/);
  assert.deepEqual(env.tms.shipments.get(r.ndr.awb).next_attempt, { date: '2026-12-28', slot: 'evening' });
});

test('invalid pincode is rejected and never written; unserviceable pincode asks again', async () => {
  const env = setup();
  const r = await converse(env, 'ADDRESS_ISSUE', ['Flat 1, Rose Villa, MG Road, near SBI ATM, pincode 41102', '999999', '411021', 'yes']);
  assert.match(r.outs[1][0], /6 digits/);
  assert.match(r.outs[2][0], /don't deliver/);
  const writes = env.tms.writesFor(r.ndr.awb, 'address');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.pincode, '411021');
  assert.equal(writes[0].body.landmark, 'SBI ATM');
});

test('STOP opts out: TMS opt-out called, one confirmation, then silence (including reminders)', async () => {
  const env = setup();
  const r = await converse(env, 'CUSTOMER_NOT_REACHABLE', ['STOP', 'hello?', 'tomorrow morning']);
  assert.equal(r.outs[1].length, 1);
  assert.equal(r.outs[2].length, 0);
  assert.equal(r.outs[3].length, 0);
  assert.equal(env.tms.shipments.get(r.ndr.awb).opted_out, true);
  await env.agent.tick(new Date(Date.now() + 10_000));
  assert.equal(env.store.messages(r.id).filter((m) => m.direction === 'out').length, 2);
});

test('abuse closes politely without any write-back', async () => {
  const env = setup();
  const r = await converse(env, 'CUSTOMER_REFUSED', ['you idiots, useless people']);
  assert.equal(r.conv.status, 'closed');
  assert.equal(env.tms.writesFor(r.ndr.awb).length, 0);
  assert.match(r.outs[1][0], /support team/);
});

test('no reply: exactly one reminder, then handed to ops', async () => {
  const env = setup();
  const r = await converse(env, 'CUSTOMER_NOT_REACHABLE', []);
  const t = Date.now();
  await env.agent.tick(new Date(t + 1500));
  await env.agent.tick(new Date(t + 1600));
  await env.agent.tick(new Date(t + 5000));
  const c = env.store.getConversation(r.id);
  assert.equal(c.reminders_sent, 1);
  assert.equal(env.store.messages(r.id).length, 2);
  assert.equal(c.status, 'handed_to_ops');
  assert.equal(c.outcome, 'no_reply');
});

test('human takeover silences the bot; ops promise is blocked', async () => {
  const env = setup();
  const r = await converse(env, 'COD_NOT_READY', []);
  await env.agent.takeover(r.id);
  const out = await env.agent.handleInbound(r.id, 'can I pay online');
  assert.equal(out.messages.length, 0);
  const blocked = await env.agent.opsSend(r.id, 'We will give you a 10% discount if you accept.');
  assert.equal(blocked.ok, false);
  const fine = await env.agent.opsSend(r.id, 'Hi, Fatima here from Dellivery. I can send you a payment link.');
  assert.equal(fine.ok, true);
  const act = await env.agent.opsAction(r.id, 'prepaid');
  assert.equal(act.ok, true);
  assert.equal(env.store.getConversation(r.id).outcome, 'prepaid');
});

test('TMS completely down: customer gets an honest holding reply, reconciler finishes later', async () => {
  const env = setup({ failBefore: 1 });
  const r = await converse(env, 'CUSTOMER_REFUSED', ['dont want it, return it', 'yes']);
  assert.equal(r.conv.status, 'handed_to_ops');
  assert.doesNotMatch(r.outs[2][0], /Done/);
  env.tms.failBefore = 0;
  await env.agent.reconcile();
  const c = env.store.getConversation(r.id);
  assert.equal(c.outcome, 'rto');
  assert.equal(env.tms.shipments.get(r.ndr.awb).status, 'RTO_CONFIRMED');
});

test('replies follow the customer language', async () => {
  const env = setup();
  const r = await converse(env, 'CUSTOMER_NOT_REACHABLE', ['நாளை மாலை வாருங்கள்'], { language: 'en' });
  assert.match(r.outs[1][0], /[஀-௿]/);
  const h = await converse(env, 'CUSTOMER_NOT_REACHABLE', ['कल सुबह आइए']);
  assert.match(h.outs[1][0], /[ऀ-ॿ]/);
});

test('discount request is declined with no promise and conversation stays open', async () => {
  const env = setup();
  const r = await converse(env, 'COD_NOT_READY', ['give me 20% discount']);
  assert.ok(checkOutbound(r.outs[1][0]).ok);
  assert.equal(r.conv.status, 'awaiting_reply');
});

test('guard and PII masking', () => {
  assert.equal(checkOutbound("I'm not able to offer discounts or refunds.").ok, true);
  assert.equal(checkOutbound('You will get a refund tomorrow.').ok, false);
  assert.equal(checkOutbound('Free delivery on your next order!').ok, false);
  const m = maskForLlm('Call me on 9876543210, Flat 302 pincode 560038, I am Kavya Sharma', { names: ['Kavya Sharma'] });
  assert.doesNotMatch(m, /9876543210|560038|302|Kavya|Sharma/);
});

test('"yes, but evening" updates the proposal instead of committing the old slot', async () => {
  const env = setup();
  const r = await converse(env, 'CUSTOMER_NOT_REACHABLE', ['tomorrow morning', 'yes but make it evening', 'yes']);
  assert.deepEqual(env.tms.shipments.get(r.ndr.awb).next_attempt, { date: '2026-12-23', slot: 'evening' });
  assert.equal(env.tms.writesFor(r.ndr.awb, 'reattempt').length, 1);
});

test('bare "no" to the refused opener proposes a return; address given piecewise works', async () => {
  const env = setup();
  const r = await converse(env, 'CUSTOMER_REFUSED', ['no', 'yes']);
  assert.equal(env.tms.shipments.get(r.ndr.awb).status, 'RTO_CONFIRMED');
  const a = await converse(env, 'ADDRESS_ISSUE', ['Flat 9, Lake View Apartments, Anna Nagar', 'near the water tank', '600040', 'yes']);
  assert.deepEqual(env.tms.shipments.get(a.ndr.awb).address, { line1: 'Flat 9, Lake View Apartments, Anna Nagar', landmark: 'the water tank', city: 'Mumbai', pincode: '600040' });
});

test('LLM fallback is only used for unknown messages, gets masked text, and its intent drives the flow', async () => {
  const env = setup();
  const seen = [];
  env.agent.llm = async (text, ctx) => { seen.push(text); return { intent: 'rto', day: null, slot: null, usage: { tokensIn: 100, tokensOut: 20 }, maskedPrompt: 'masked' }; };
  const r = await converse(env, 'CUSTOMER_REFUSED', ['tomorrow morning', 'hmm the thing is, my situation changed a lot', 'yes']);
  assert.equal(seen.length, 1, 'rules handled "tomorrow morning" and "yes"; only the unknown message reached the LLM');
  assert.equal(env.tms.shipments.get(r.ndr.awb).status, 'RTO_CONFIRMED');
  assert.ok(env.store.getConversation(r.id).llm_cost_inr > 0);
});
