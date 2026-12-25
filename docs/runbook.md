# Operations runbook

## How a write-back works (and why it cannot double-book)

1. The customer states an intent. The agent proposes the exact action ("re-delivery Thu 24 Dec, evening, confirm?").
2. Only an explicit "yes" commits. The agent computes `Idempotency-Key = ndrr-<ndr_id>-<action>-<sha256(payload)[:16]>`.
3. The TMS client sends the write. On 5xx or timeout it retries with backoff **using the same key**, so if the TMS committed but lost the response, the retry is deduplicated by the TMS.
4. If retries run out, the agent reads the shipment back (`GET /v1/shipments/{awb}`). If the change is there, the write counts as succeeded (`tms_write_verified`).
5. Otherwise the write is marked `unknown`. The customer gets an honest holding message, the case goes to the desk, and a reconciler retries every 30 s with the same key until the TMS answers.
6. The bot will book **at most one re-attempt per shipment**. A later "change it to Monday" goes to the desk (`double_booking_prevented` event).

Every step is an event on the shipment timeline in the ops console.

## Incident: "the bot booked the wrong re-attempt slot"

**Triage (5 minutes)**
1. Open the AWB in the console and read the transcript: what the customer wrote, what the bot proposed, and what the customer confirmed.
2. Check the timeline: `intent_detected`, `tms_write_attempt` (payload and idempotency key), `tms_write_succeeded` or `verified`.
3. Click **Load TMS shipment** to see the TMS state.

**Classify the error**
- *Understanding error:* the customer wrote one thing and the bot proposed another, but the customer still confirmed. Add the phrase to the NLU tests and the eval set.
- *Customer changed their mind after booking:* expected. It should have reached the desk, so check that `double_booking_prevented` fired.
- *Date logic error* (timezone, Sunday, +3 days): reproduce with `EVAL_TODAY=<date> npm run eval`.

**Fix for the customer:** **Take over** the chat, confirm the right slot with the customer, then use **Ops write-back → Re-attempt**. Ops re-attempts use a separate key namespace, so they replace the booking deliberately.

**Prevent:** add a regression test, re-run `npm test` and `npm run eval`, and report the count of affected shipments from the timeline (`tms_write_succeeded` where `action=reattempt`).

## Week-1 rollout measurement plan

| Question | Metric | Where |
|---|---|---|
| Are we reaching people fast? | % contacted within 30 min of `attempted_at` | timeline `ndr_received` → `contacted` |
| Do they answer? | Reply rate by reason, language, brand and hour | console metrics, `last_inbound_at` |
| Does the bot understand them? | % messages classified by rules vs LLM vs redirected; manual audit of 50 transcripts/day | `intent_detected.engine`, `redirected` |
| Are rescues real? | Re-attempt **delivered** rate (from the TMS) for bot-booked vs desk-booked | TMS status after next run |
| Is it safe? | Double bookings, promise-guard blocks, messages after STOP, PII in prompts (all must be 0) | `writes` table, `outbound_blocked` events |
| Is the TMS integration healthy? | 5xx rate, retries per write, ambiguous writes, reconciler backlog | client stats, `tms_write_ambiguous` |
| What does it cost? | Rs per rescued shipment (LLM plus channel) vs the Rs 10 target | console metrics |
| What does the desk still do? | Handed-to-ops volume by reason; desk time per case | `handed_to_ops.reason` |

Start with 2 brands at 10% of NDRs, and compare RTO against a holdout of the same brands handled the old way before widening.
