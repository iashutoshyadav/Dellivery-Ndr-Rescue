# Architecture

Dellivery NDR Rescue is a single Node.js service. It ingests failed-delivery events (NDRs) from the TMS, runs one chat conversation per shipment, writes the agreed outcome back to the TMS, and serves an ops console.

## 1. System diagram

```mermaid
flowchart LR
    subgraph TMS["Dellivery TMS (sandbox)"]
      FEED["GET /v1/ndr<br/>paginated feed"]
      HOOK["ndr.created webhook"]
      WR["POST /v1/shipments/{awb}/…<br/>reattempt · address · payment-mode · rto · opt-out"]
      PIN["GET /v1/pincodes/{pin}"]
      SH["GET /v1/shipments/{awb}"]
    end

    subgraph APP["NDR Rescue (Node.js 22 + Express)"]
      ING["Ingestor<br/>src/ingest/poller.js"]
      AG["Agent state machine<br/>src/agent/engine.js"]
      NLU["Rules NLU (en/hi/hinglish/ta)<br/>src/agent/nlu.js"]
      TPL["Reply templates<br/>src/agent/templates.js"]
      GRD["Promise guard + PII masking<br/>src/safety/"]
      CL["TMS client<br/>src/tms/client.js"]
      RL["Rate limiter 28/min/key<br/>src/tms/rateLimiter.js"]
      SCH["Scheduler: reminders,<br/>hand-off, reconciler"]
      DB[("SQLite<br/>src/db.js")]
      API["HTTP API + SSE<br/>src/server.js"]
    end

    LLM["LLM fallback<br/>Groq / Gemini"]
    CUST["Customer<br/>web chat"]
    OPS["Ops desk<br/>console"]
    GRADER["Automated tests<br/>/api/eval/*"]

    FEED -->|poll every 5 min| ING
    HOOK -->|fast path| ING
    ING --> AG
    CUST <-->|/api/chat| API
    GRADER <-->|/api/eval| API
    OPS <-->|/api/conversations, SSE| API
    API --> AG
    AG --> NLU
    AG -->|unknown messages only, masked| LLM
    AG --> TPL --> GRD
    AG --> CL --> RL
    CL --> WR & PIN & SH
    AG --> DB
    SCH --> AG
```

## 2. Request flow: one customer message

1. `POST /api/eval/conversations/{id}/messages` (or `/api/chat/{id}/messages`) reaches `Agent.handleInbound`.
2. A **per-conversation lock** serialises work, so two messages or a reminder can never race on one shipment.
3. The message is stored and a `message_in` event is added to the shipment timeline.
4. Guards run first: **opted out** → silence; **human mode** → flag for the desk, the bot stays quiet.
5. `detectLanguage` (script detection plus a Hinglish lexicon) updates the reply language.
6. `classify` runs, in priority order: opt-out → abuse → discount/refund → return → prepaid → address → reattempt → off-topic. If the result is `unknown`, the LLM is asked with masked text.
7. The state machine acts on the intent: propose the action and ask for confirmation, ask for missing details, or commit.
8. **Commit** builds an idempotency key from NDR + action + payload, calls the TMS through the rate-limited, retrying client, then on success replies "done" and marks the conversation `resolved`.
9. The HTTP response returns the bot's replies **after** the write-back has finished or been verified.

## 3. Conversation state machine

```mermaid
stateDiagram-v2
    [*] --> queued: NDR ingested
    queued --> awaiting_reply: opener sent
    queued --> opted_out: phone/shipment already opted out
    awaiting_reply --> awaiting_details: partial info (day without slot, address without pincode…)
    awaiting_reply --> awaiting_confirmation: full action understood
    awaiting_details --> awaiting_confirmation: details complete and validated
    awaiting_confirmation --> awaiting_confirmation: customer changes slot / pincode
    awaiting_confirmation --> resolved: "yes" → TMS write confirmed
    awaiting_confirmation --> handed_to_ops: TMS write outcome unknown
    awaiting_reply --> handed_to_ops: no reply after 1 reminder · too many off-topic replies
    awaiting_reply --> closed: abuse (no write)
    awaiting_reply --> opted_out: STOP (TMS opt-out, then silence)
    awaiting_confirmation --> opted_out: STOP
    handed_to_ops --> resolved: reconciler succeeds / ops write-back
    resolved --> [*]
```

Any state can be switched to **human mode** (ops takeover), which pauses the bot until it's handed back.

## 4. Data model (SQLite, `src/db.js`)

```mermaid
erDiagram
    tenants ||--o{ conversations : "TMS api key"
    conversations ||--o{ messages : has
    conversations ||--o{ events : "timeline"
    conversations ||--o{ writes : "TMS write-backs"
    tenants ||--o{ ndr_inbox : "ingested NDRs"

    tenants {
      text id PK "sha256 of api_key"
      text api_key
    }
    conversations {
      text id PK
      text tenant_id FK
      text awb
      text ndr_id
      text reason_code
      text language
      text status "queued, awaiting, resolved, closed, opted_out, handed_to_ops"
      text pending_json "action awaiting confirmation"
      text outcome "reattempt_scheduled, address_updated, prepaid, rto, opt_out"
      text mode "bot or human"
      int  reminders_sent
      real llm_cost_inr
      text contacted_at
      text resolved_at
    }
    messages {
      int id PK
      text conversation_id FK
      text direction "in or out"
      text sender "customer, bot, ops"
      text body
    }
    events {
      int id PK
      text conversation_id FK
      text awb
      text type
      text detail_json
      text created_at
    }
    writes {
      text idempotency_key PK
      text tenant_id PK
      text awb
      text action
      text payload_json
      text status "pending, succeeded, failed, unknown"
      int attempts
    }
    optouts {
      text key PK "awb or phone hash"
    }
    ndr_inbox {
      text tenant_id PK
      text ndr_id PK
      text awb
      text payload_json
      text conversation_id
    }
```

- **`events`** is the per-shipment timeline (M4): `ndr_received`, `contacted`, `intent_detected` (engine: rules or llm), `pincode_checked`, `tms_write_attempt`, `tms_write_succeeded` / `rejected` / `ambiguous` / `verified` / `reconciled`, `reminder_sent`, `handed_to_ops`, `human_takeover`, `opted_out`, `outbound_blocked`, and more.
- **`writes`** records every TMS write and its idempotency key. The reconciler retries rows marked `unknown`, and the double-booking guard reads the `succeeded` rows.
- **`ndr_inbox`** dedupes poller and webhook ingestion on `(tenant, ndr_id)`.
- Phone numbers are stored only in `conversations` and are masked (`xxxxxx1521`) in every API response and log line.

## 5. Reliability: the TMS integration

| TMS behaviour | Handling |
|---|---|
| 30 requests/min per key | Sliding-window limiter at 28/min, shared by every caller using that key |
| 429 with `Retry-After` | The whole key is paused for that long. A 429 doesn't count as a retry |
| Random 500s, timeouts | Exponential backoff with jitter, up to 6 retries, then "ambiguous" |
| Write committed but response lost | The **same** `Idempotency-Key` on every retry, so the TMS dedupes |
| Ambiguous after all retries | Read `GET /shipments/{awb}` back; if the change is present, count it as success |
| Still unknown | Customer gets an honest holding message, the case goes to the desk, the reconciler retries every 30 s with the same key |
| Validation errors (422: Sunday, bad date, bad or unserviceable pincode) | Never retried. The bot asks the customer again |
| Paginated feed | `next_page` is followed until null |
| Webhook drops events | Polling is the source of truth and the webhook is only a fast path. Both dedupe on `ndr_id` |

## 6. Safety

- **PII:** the rules NLU runs locally. The LLM gets `maskForLlm` text: phones become `<PHONE>`, every 3+ digit number becomes `<NUM>`, and the customer's name and address line are masked. Logs go through `maskForLog`.
- **No false promises:** customers only see templates, so the LLM returns labels, never text. `checkOutbound` blocks refund, discount and free-delivery promises in bot **and** ops messages, while allowing negated sentences ("I can't offer discounts").
- **STOP:** one confirmation, a TMS `opt-out` write, a local opt-out record, and then `#send` refuses all further bot messages, reminders included.

## 7. Trade-offs

| Decision | Chosen | Alternative | Why |
|---|---|---|---|
| Understanding | Rules first, LLM fallback | LLM for every message | Instant, free, deterministic and auditable. No PII leaves the server. 300/300 on samples. The LLM covers the long tail |
| Customer text | Fixed templates in 4 languages | LLM-generated replies | Brands forbid promises, and templates make that guarantee absolute. The cost is less natural phrasing |
| Writes | Confirm first, then write | Write on first understanding | One extra message, in exchange for never booking something the customer didn't agree to |
| Re-attempts | At most one per shipment by the bot; changes go to the desk | Let the bot reschedule freely | Couriers are penalised for duplicate runs, so a human decides on changes |
| Opt-out scope | Per shipment (configurable to per phone) | Per phone only | The sandbox reuses one phone number for all NDRs, and per-phone would silence every test. Production: `OPT_OUT_SCOPE=phone` |
| Storage | SQLite (`node:sqlite`) in-process | Postgres + queue | Zero setup and enough for a pilot. Limits it to one instance |
| Channel | WhatsApp-style web chat | WhatsApp Business API | Meta templates and a BSP account don't fit 5 days. The agent is channel-agnostic |
| Frontend | Vanilla JS + SSE | React SPA | No build step. The console is small |
| Address fix | Update address only | Also auto-book a re-attempt | The courier picks the new address up on the next run. Open question for Dellivery |

## 8. Scaling path (beyond the pilot)

Move SQLite to Postgres, and the in-process scheduler and reconciler to a job queue (BullMQ or SQS). Run several stateless app instances behind a load balancer, with a Redis-backed rate limiter per TMS key. Swap the web chat for the WhatsApp Business API using the same `Agent.handleInbound` entry point.
