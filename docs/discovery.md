# Discovery note: Dellivery NDR Rescue pilot

*Forward deployed engineer, 5-day placement. Sources: client brief (Ritu Malhotra), kick-off call (Ritu, Karan, Fatima), TMS sandbox, 2,000 NDR events, 300 sample conversations.*

## 1. Users

| User | What they need from this system |
|---|---|
| **End customer** (COD buyer, often a first-time online shopper) | A short message in their own language that fixes the problem in a few taps: pick a slot, fix the address, pay online, or say no. |
| **NDR desk agents** (40 people, Gurugram) | Stop cold-calling a spreadsheet. Work only the cases the bot could not close, with the full chat and timeline in front of them, and be able to take over any chat. |
| **Desk lead (Fatima)** | Abusive customers ended politely, address quality (house number, landmark, pincode), Hinglish, Hindi and Tamil handled. |
| **Head of last-mile ops (Ritu)** | Rescued count, RTO rate, cost per rescued shipment (finance threshold: Rs 10). |
| **TMS team (Karan)** | A client that respects 30 req/min, does not hammer a flaky API and never double-books a courier. |
| **Brands** (2,000 D2C, 10 in the pilot) | No promises of refunds, discounts or free delivery made in their name. Control over tone and allowed actions. |
| **Legal** | No phone numbers or addresses sent to third-party AI. STOP is honoured permanently. |

## 2. Today's process
1. The courier marks a failed COD attempt and the TMS raises an NDR (18% of COD shipments).
2. NDRs land in a spreadsheet. Agents call customers by hand and **reach about 35%**, usually *after* the courier has already marked the shipment for return.
3. Unreached shipments drift into RTO: **31% RTO on pilot brands**, at Rs 150-200 of two-way freight each. Brands are churning.
4. There is no structured record of what the customer said, no write-back discipline, and no metric beyond the RTO rate.

Root cause: contact is late, slow and only happens by voice. The fixes customers need are simple: 5 NDR reasons map to 4 TMS actions.

| NDR reason (share of 2,000) | Typical fix | TMS write |
|---|---|---|
| Not reachable (38%) / Come later (14%) | New day and slot | `POST /reattempt` |
| Address issue (23%): pincode mismatch, no house number, landmark needed | Corrected line1, landmark and pincode, checked for serviceability | `POST /address` |
| COD not ready (12%) | Pay online | `POST /payment-mode` |
| Refused / not ordered (13%) | Re-deliver, or confirm the return | `POST /rto` |

## 3. Success metrics

**Business outcomes (4-week pilot targets from the brief)**
- RTO rate on pilot brands: **31% → < 24%**
- Re-attempt success (delivered on the rescued attempt): **> 70%**
- Median time from contact to resolution: **< 2 hours**

**Leading indicators (visible in the ops console from day 1)**
- Contacted within 30 minutes of the failed attempt: target 95%
- Reply rate (customers who answer at all)
- Rescue rate = (re-attempt booked + address fixed + switched to prepaid) / contacted
- Share handed to the desk, and why (no reply, write failure, change request)
- Cost per rescued shipment, LLM plus channel: target < Rs 10 (measured at about Rs 0.25 in the offline eval)

**Guardrails (must stay at zero)**
- Double-booked re-attempts
- Messages promising a refund, discount or free delivery
- Messages sent after STOP
- Customer phone numbers or addresses in any third-party LLM prompt

## 4. Scope

**In scope for the pilot**
- NDR ingestion: poll the paginated feed (the source of truth, because the webhook drops events), with the webhook as a fast path and deduplication on `ndr_id`.
- A conversation agent per NDR reason in English, Hindi (Devanagari), Hinglish and Tamil. It confirms every action before writing it, sends one reminder, then hands to the desk.
- Idempotent TMS write-backs with retries, backoff, rate limiting and read-back verification. A per-shipment timeline of every event.
- An ops console: live list with filters, conversation and timeline, human takeover, ops write-back, metrics, per-brand config.
- Safety: rule-first understanding (no PII leaves the process), PII masking for the optional LLM fallback and for logs, a template-only customer voice, an outbound promise guard, STOP compliance.
- An eval harness over the 300 labelled conversations, with injected TMS failures.

**Out of scope (deliberately)**
- A real WhatsApp Business API sender: the channel is a WhatsApp-style web chat, and the Meta template approval cycle doesn't fit 5 days.
- Outbound voice calls, prepaid payment collection (the TMS sends the link), refunds and order edits.
- Changing a re-attempt after it is booked: this goes to the desk so a courier run is never silently re-planned.
- Courier-side routing, and NDRs on prepaid orders.

## 5. Risks and mitigations

| Risk | Impact | Mitigation in the build |
|---|---|---|
| A retried write double-books a courier (happened last quarter) | Courier penalties, lost trust | Deterministic `Idempotency-Key` per NDR, action and payload, reused across retries. The bot books at most one re-attempt per shipment, and a second request goes to ops. Ambiguous failures are verified by reading the shipment back, and a reconciler retries with the same key. |
| TMS is slow, returns 500s, loses responses, limits to 30 req/min | Stuck conversations, false confirmations | Retries with jitter, honouring 429 Retry-After, a shared per-key budget of 28/min. The customer is never told "done" unless the TMS confirmed it. Otherwise they get an honest "our team will confirm" and the case goes to the desk. |
| The bot promises a discount to save an RTO | Brand bills Dellivery | The LLM never writes customer text (templates only). An outbound guard checks bot and desk messages. Discount requests get a fixed decline. |
| PII sent to third-party AI | Legal breach | Rules handle 100% of the samples locally. The LLM fallback sees masked text only (numbers, names, address removed). Logs mask phones. |
| Wrong language or misunderstood Hinglish | Low reply and rescue rates | Script-based language detection plus a Hinglish lexicon. Replies follow the customer's language. Unknown messages go to the LLM fallback, then a redirect, then the desk. |
| Customer typos the pincode | Courier goes to the wrong area | Format check, then TMS serviceability check before writing. Rejected pincodes are never written. |
| Sundays and the 3-day limit | TMS rejects writes | Dates resolved in IST. Sunday moves to Monday with an explanation. Dates beyond +3 days are refused before any write. |
| Spamming customers | Complaints, opt-outs | One opener, one reminder, then the desk. STOP is honoured immediately and permanently. |

**Open questions for Dellivery:** WhatsApp BSP and template approval; whether an address fix should also book a re-attempt automatically (currently the courier picks it up on the next run); opt-out scope (per phone across brands, or per shipment); desk SLA for handed-off cases.
