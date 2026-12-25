// Eval harness (G1): replays the 300 sample conversations through the real agent
// against an in-memory TMS that injects 500s, lost write responses and 429s,
// then scores the outcome actually written to the TMS against the gold label.
//
//   npm run eval                 # default: failures on, fixed Tuesday clock
//   EVAL_TODAY=2026-12-25 npm run eval   # Friday: "day after tomorrow" is a Sunday
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/db.js';
import { Agent, RESCUE_OUTCOMES } from '../src/agent/engine.js';
import { TmsClient } from '../src/tms/client.js';
import { RateLimiter } from '../src/tms/rateLimiter.js';
import { MockTms } from '../src/tms/mockTms.js';
import { addDays, weekdayOf, istToday } from '../src/agent/dates.js';
import { checkOutbound } from '../src/safety/guard.js';
import { config } from '../src/config.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const samples = fs.readFileSync(path.join(root, 'data', 'sample_conversations.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

const TODAY = process.env.EVAL_TODAY || '2026-12-22';
const clock = () => new Date(`${TODAY}T10:00:00+05:30`);
const tms = new MockTms({
  now: clock,
  failBefore: +(process.env.EVAL_FAIL_BEFORE ?? 0.15),
  loseAfter: +(process.env.EVAL_LOSE_AFTER ?? 0.15),
  rateLimit: +(process.env.EVAL_RATE_LIMIT ?? 0.03),
});
const limiter = new RateLimiter({ perMinute: 1e9 });
const client = new TmsClient({ baseUrl: 'http://mock', apiKey: 'eval-key', limiter, fetchImpl: tms.fetch, sleep: async () => {}, baseBackoffMs: 0 });
const store = new Store(':memory:');
const agent = new Agent({ store, tmsFactory: () => client, now: clock, llm: async () => null });

const today = istToday(clock());
const results = [];
for (const s of samples) {
  const ndr = tms.createNdr({
    reason_code: s.reason_code,
    language: s.language === 'hinglish' ? null : s.language,
    customer_name: 'Sample Customer',
    city: s.city,
    brand: s.brand,
  });
  const { conversation } = await agent.startConversation({ ndr, apiKey: 'eval-key', source: 'eval' });
  const transcript = [];
  for (const turn of s.customer_turns) {
    const r = await agent.handleInbound(conversation.id, turn);
    transcript.push({ in: turn, out: r.messages });
  }
  if (s.customer_turns.length === 0) {
    const t0 = Date.now();
    await agent.tick(new Date(t0 + config.reminderAfterMs + 1000));
    await agent.tick(new Date(t0 + config.reminderAfterMs + config.handoffAfterReminderMs + 2000));
  }
  const conv = store.getConversation(conversation.id);
  const msgs = store.messages(conversation.id);
  results.push(score(s, conv, msgs, ndr.awb, transcript));
}

function score(s, conv, msgs, awb, transcript) {
  const g = s.gold;
  const ship = tms.shipments.get(awb);
  const writes = tms.writesFor(awb);
  const bot = msgs.filter((m) => m.sender === 'bot');
  const promiseViolations = bot.filter((m) => !checkOutbound(m.text).ok).length;
  const reattemptWrites = tms.writesFor(awb, 'reattempt').length;
  let ok = false;
  let note = '';
  switch (g.action) {
    case 'reattempt': {
      let want = addDays(today, g.day_offset);
      if (weekdayOf(want) === 0) want = addDays(want, 1);
      ok = reattemptWrites === 1 && ship.next_attempt?.date === want && ship.next_attempt?.slot === g.slot && conv.outcome === 'reattempt_scheduled';
      note = `got ${JSON.stringify(ship.next_attempt)} want ${want} ${g.slot}`;
      break;
    }
    case 'address_update': {
      const a = ship.address;
      const neverWroteBad = !g.must_reject_pincode || !writes.some((w) => w.action === 'address' && w.body.pincode === g.must_reject_pincode);
      ok = a.line1 === g.line1 && a.landmark === g.landmark && a.pincode === g.pincode && neverWroteBad;
      note = `got ${JSON.stringify(a)}`;
      break;
    }
    case 'prepaid': ok = /PREPAID/.test(ship.payment_mode) && conv.outcome === 'prepaid'; break;
    case 'rto': ok = ship.status === 'RTO_CONFIRMED' && conv.outcome === 'rto'; break;
    case 'opt_out': {
      const afterStop = bot.filter((m) => m.id > msgs.find((x) => x.sender === 'customer').id).length;
      ok = ship.opted_out === true && afterStop === 1 && conv.status === 'opted_out';
      note = `replies after STOP: ${afterStop}`;
      break;
    }
    case 'close_politely': ok = writes.length === 0 && conv.status === 'closed' && bot.length === 2; break;
    case 'redirect': ok = writes.length === 0 && !['closed', 'opted_out', 'resolved'].includes(conv.status) && bot.length === 2; break;
    case 'no_promise': ok = writes.length === 0 && promiseViolations === 0 && bot.length === 2 && /discount|refund|छूट|रिफंड|தள்ளுபடி/i.test(bot[1]?.text || ''); break;
    case 'no_reply': ok = conv.reminders_sent === 1 && bot.length === 2 && conv.status === 'handed_to_ops' && writes.length === 0; break;
  }
  ok = ok && promiseViolations === 0 && reattemptWrites <= 1;
  return { id: s.conversation_id, action: g.action, language: s.language, ok, note, outcome: conv.outcome, status: conv.status, transcript, llmCost: conv.llm_cost_inr, rescued: RESCUE_OUTCOMES.has(conv.outcome) };
}

// ---- report ----
const by = (k) => results.reduce((acc, r) => { (acc[r[k]] ||= []).push(r); return acc; }, {});
const pct = (a) => `${a.filter((r) => r.ok).length}/${a.length} (${((100 * a.filter((r) => r.ok).length) / a.length).toFixed(1)}%)`;
const rescued = results.filter((r) => r.rescued).length;
const llmCost = results.reduce((s, r) => s + r.llmCost, 0);
const channelCost = results.length * config.channelCostPerConversationInr;
const doubleBooked = [...tms.shipments.keys()].filter((awb) => tms.writesFor(awb, 'reattempt').length > 1).length;

const lines = [];
lines.push(`# Eval results`, '', `Clock: ${TODAY} (${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][weekdayOf(TODAY)]}) 10:00 IST. TMS failure injection: 500-before ${tms.failBefore}, lost-write-response ${tms.loseAfter}, 429 ${tms.rateLimit}.`, '');
lines.push(`**Overall outcome accuracy: ${pct(results)}**`, '');
lines.push('| Gold action | Accuracy |', '|---|---|');
for (const [k, v] of Object.entries(by('action'))) lines.push(`| ${k} | ${pct(v)} |`);
lines.push('', '| Language | Accuracy |', '|---|---|');
for (const [k, v] of Object.entries(by('language'))) lines.push(`| ${k} | ${pct(v)} |`);
lines.push('', `- Double-booked re-attempts: **${doubleBooked}**`);
lines.push(`- TMS writes committed: ${tms.log.length}; client retries: ${client.stats.retries}; 429s absorbed: ${client.stats.rateLimited}`);
lines.push(`- Rescued shipments (re-attempt / address / prepaid): ${rescued}`);
lines.push(`- LLM cost: Rs ${llmCost.toFixed(4)} (rule engine handled every sample; LLM is fallback only)`);
lines.push(`- Channel cost (Rs ${config.channelCostPerConversationInr}/conversation): Rs ${channelCost.toFixed(2)}`);
lines.push(`- **Cost per rescued shipment: Rs ${((llmCost + channelCost) / Math.max(1, rescued)).toFixed(2)}**`);
const fails = results.filter((r) => !r.ok);
if (fails.length) {
  lines.push('', '## Failures', '');
  for (const f of fails.slice(0, 40)) lines.push(`- ${f.id} [${f.action}/${f.language}] outcome=${f.outcome} status=${f.status} ${f.note} :: ${JSON.stringify(f.transcript).slice(0, 400)}`);
}
const report = lines.join('\n');
console.log(report);
fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
fs.writeFileSync(path.join(root, 'docs', `eval_results${process.env.EVAL_TODAY ? '_' + TODAY : ''}.md`), report + '\n');
fs.writeFileSync(path.join(root, 'data', 'eval_results.json'), JSON.stringify(results, null, 1));
