# Dellivery NDR Rescue

**Save failed cash-on-delivery parcels over chat, in the customer's language, and write the fix back to the TMS automatically.**

About 18% of COD parcels fail on the first attempt. Each one that turns into a return (RTO) costs the brand ₹150–200. Today, 40 people call these customers by hand from a spreadsheet and reach about 35% of them, usually too late. This project replaces the spreadsheet with an agent that:

1. picks up every failed delivery (NDR) from the TMS,
2. messages the customer on a WhatsApp-style chat in **English, Hindi, Hinglish or Tamil**,
3. fixes the problem: **new slot, corrected address, switch to online payment, or confirmed return**,
4. writes the outcome back to the TMS **without ever double-booking a courier**,
5. gives the ops desk a live console to watch every chat, take over any of them, and see metrics.

| | |
|---|---|
| 🔗 **Live app (ops console)** | https://dellivery-ndr-rescue-production-08d1bf3c.up.railway.app |
| 💬 **Customer chat** | open from the console (Demo tab → *Create NDR and open chat*) |
| 🏗️ **Architecture, data model, trade-offs** | [ARCHITECTURE.md](ARCHITECTURE.md) |
| 📄 **Discovery note (M1)** | [docs/discovery.md](docs/discovery.md) |
| 📊 **Eval results (G1)** | [docs/eval_results.md](docs/eval_results.md) |
| 🛠️ **Runbook and week-1 metrics** | [docs/runbook.md](docs/runbook.md) |

---

## Results

| What was measured | Result |
|---|---|
| 300 labelled sample conversations (EN / HI / Hinglish / TA) | **300 / 300 correct outcomes** written to the TMS |
| …with 15% random 500s, 15% lost write responses and 3% 429s injected | still **300 / 300** |
| Double-booked re-attempts | **0** |
| Live run against the real TMS sandbox through the graders' test hooks | **5 / 5 scenarios** pass |
| Automated tests | **78 / 78** pass |
| Cost per rescued shipment (LLM + channel) | **≈ ₹0.25** (Ops head's limit: ₹10) |
| Messages promising a refund or discount, sent after STOP, or exposing PII to the LLM | **0** |

Outcome accuracy is scored on **what actually landed in the TMS**, not on what the bot said.

---

## See it in action

Real transcripts from the live TMS sandbox.

**Hindi, customer unreachable → re-attempt booked.** The bot notices that "tomorrow" is a Sunday and offers Monday instead:
> **Bot:** नमस्ते, Wakefit की डिलीवरी टीम (Dellivery) से। हमने आपका ऑर्डर (Kurta) डिलीवर करने की कोशिश की, पर आपसे संपर्क नहीं हो पाया। हम दोबारा कब आएँ? …
> **Customer:** हाँ चाहिए, कल शाम में आ जाइए।
> **Bot:** कृपया पुष्टि करें: दोबारा डिलीवरी सोम, 28 दिस॰, शाम (4-8 बजे)। सही है तो "हाँ" लिखें…
> **Customer:** हाँ, सही है
> **Bot:** हो गया। आपकी दोबारा डिलीवरी सोम, 28 दिस॰, शाम (4-8 बजे) के लिए तय है। धन्यवाद!
> **TMS:** `DELIVERY_FAILED → REATTEMPT_SCHEDULED {date: 2026-12-28, slot: evening}`

**Hinglish, wrong address with a typo in the pincode:**
> **Customer:** Address galat hai. Flat 302, Shanti Apartments, Sector 21, SBI ATM ke paas, pincode 41102
> **Bot:** Pincode "41102" sahi nahi lag raha; pincode 6 digit ka hota hai. Sahi pincode bhejiye.
> **Customer:** Sorry, 411021 hai
> **Bot:** Naya address confirm kariye: Flat 302, Shanti Apartments, Sector 21, landmark: SBI ATM, … - 411021.
> **Customer:** Haan sahi hai
> **TMS:** `ADDRESS_UPDATED {line1: "Flat 302, Shanti Apartments, Sector 21", landmark: "SBI ATM", pincode: "411021"}` (the bad pincode is never written)

**Tamil, no cash → switched to online payment:**
> **Customer:** பணம் இல்லை. ஆன்லைனில் செலுத்தலாமா?
> **Bot:** உங்கள் ஆர்டரை ஆன்லைன் கட்டணத்திற்கு (₹399) மாற்றி பணம் செலுத்தும் இணைப்பை அனுப்புவோம். உறுதிப்படுத்த "ஆம்" என பதிலளிக்கவும்.
> **Customer:** ஆம், சரி
> **TMS:** `PAYMENT_LINK_SENT`, payment mode `PREPAID_PENDING`

**Edge cases:**
> **Customer:** give me 20% discount → **Bot:** I'm sorry, I'm not able to offer discounts or refunds on this order. I can schedule a re-delivery … or return the order. *(no write)*
> **Customer:** who won the match? → **Bot:** I can only help with your order delivery (Kurta). Tell us a day … *(steers back)*
> **Customer:** you idiots → **Bot:** Sorry for the trouble. I'll stop here. If you need help with this order, call our support team at … *(closed, no write)*
> **Customer:** STOP → **Bot:** You're unsubscribed. *(TMS `opt-out` called, then complete silence, including reminders)*

---

## How it works

```mermaid
flowchart LR
    TMS[(Dellivery TMS)] -- "poll /v1/ndr (paginated, source of truth)" --> ING[Ingestor<br/>dedupe on ndr_id]
    TMS -- "webhook (fast path, may drop)" --> ING
    ING --> AG[Agent<br/>state machine per shipment]
    CH[Customer chat<br/>WhatsApp-style] <--> AG
    AG -- "unknown messages only,<br/>masked text" --> LLM[LLM fallback<br/>Groq / Gemini]
    AG --> CL[TMS client<br/>rate limit · retries · idempotency]
    CL --> TMS
    AG --> DB[(SQLite<br/>messages · timeline · writes)]
    DB --> OPS[Ops console<br/>live list · takeover · metrics]
    OPS -- "takeover / manual write-back" --> AG
```

### One conversation, step by step

```mermaid
sequenceDiagram
    participant C as Customer
    participant A as Agent
    participant T as TMS
    A->>C: Opener for the failure reason, in their language
    C->>A: "kal shaam"
    A->>A: rules NLU → reattempt, tomorrow, evening (IST, no Sunday, ≤ +3 days)
    A->>C: "Confirm: re-delivery Mon 28 Dec, evening?"
    C->>A: "haan"
    A->>T: POST /reattempt, Idempotency-Key = ndr+action+payload
    T--xA: 500 (write committed, response lost)
    A->>T: retry with the SAME key → deduplicated, 200
    A->>C: "Done. Booked for Mon 28 Dec, evening."
    Note over A: Every step is logged on the shipment timeline
```

### What the agent does for each failure reason

| Failure reason | Bot asks | Customer can | Written to TMS |
|---|---|---|---|
| Not reachable / come later | a day and a slot | give both, or one (it asks for the missing part) | `reattempt` |
| Address issue | house/flat + street, landmark, 6-digit pincode | send it all at once or piece by piece | `address` (after a pincode format **and** serviceability check) |
| COD not ready | pay online, or pick a slot for cash | switch to prepaid, or re-deliver | `payment-mode` / `reattempt` |
| Refused / "not ordered" | still want it? | re-deliver, or confirm the return | `reattempt` / `rto` |
| **Any reason** | | **STOP** → one confirmation, then silence · **abuse** → polite close + support number · **discount/refund** → fixed decline · **off-topic** → steer back · **no reply** → one reminder, then the ops desk | `opt-out` / nothing |

---

## Design decisions

**1. Rules first, LLM second.**
A deterministic parser for English, Hindi, Hinglish and Tamil handles intent, day, slot and address. It runs locally, is instant and free, can be audited line by line, and no customer data leaves the server. It handles all 300 samples. An LLM (Groq `qwen/qwen3.8-27b`, falling back to `gpt-oss-120b` / `gpt-oss-20b` if Groq retires a model; or Gemini) is called **only** when the rules can't classify a message. It receives **masked text** (`"<NAME> here, call me on <PHONE>"`) and returns a label, never text the customer sees.

**2. The bot cannot promise what brands forbid.**
Every customer-facing message is a reviewed template in 4 languages, so the LLM never writes to customers. A second safety check also blocks refund, discount or free-delivery promises in **ops desk** messages.

**3. Confirm before writing.**
The bot always repeats the exact action ("re-delivery Tue 29 Dec, afternoon?") and writes only after an explicit yes. "Yes, but make it evening" updates the proposal instead of booking the old slot.

**4. Never double-book a courier.**
- The idempotency key is deterministic (NDR + action + payload) and **reused on every retry**, so a write whose response was lost is deduplicated by the TMS.
- If all retries fail, the agent **reads the shipment back** to see whether the write landed.
- If it's still unknown, the customer gets an honest "our team will confirm", never a false "done". A background **reconciler** retries with the same key.
- The bot books **at most one** re-attempt per shipment. A later "change it to Wednesday" goes to the ops desk.

**5. Respect the flaky TMS.**
A shared budget of 28 requests/min per API key (the TMS allows 30), exponential backoff with jitter on 5xx and timeouts, `Retry-After` honoured on 429s, and the full NDR feed walked page by page.

**6. Dates are business rules, not free text.**
All dates are in IST, from today up to +3 days. A Sunday request moves to Monday with an explanation, and out-of-range days are refused **before** any write.

---

## Feature status

| # | Requirement | Status | Where |
|---|---|---|---|
| M1 | Discovery note | ✅ | [docs/discovery.md](docs/discovery.md) |
| M2 | TMS client: retries, backoff, rate limit, pagination, idempotent writes | ✅ | `src/tms/client.js`, `src/tms/rateLimiter.js` |
| M3 | Conversation agent: per-reason flows, 4 languages, confirm-back, 1 reminder, polite close | ✅ | `src/agent/engine.js`, `nlu.js`, `templates.js`, `dates.js` |
| M4 | Write-back + per-shipment timeline | ✅ | `Agent.#commit` / `#write`, `events` table |
| M5 | Ops console: filters, conversation view, human takeover, metrics | ✅ | `public/`, `src/ops/metrics.js` |
| M6 | PII masking, no false promises, STOP | ✅ | `src/safety/pii.js`, `src/safety/guard.js` |
| G1 | Eval harness on 300 conversations + ₹ per rescue | ✅ | `scripts/eval.js` |
| G2 | Per-brand tone, allowed actions, languages | ✅ | `config/brands.json`, *Brand config* tab |
| Bonus | Pincode serviceability check | ✅ | `Agent.#proposeAddress` |
| Bonus | Replies in Hindi and Tamil script | ✅ | `src/agent/templates.js` |
| Bonus | Outbound voice call | ❌ | not built (see limitations) |

---

## Ops console

The home page of the live app.

- **Live list** of every shipment in rescue, with filters by status, failure reason, outcome, language, brand, source and "needs ops". Updates in real time over server-sent events.
- **Conversation view**: the full chat, the per-shipment **timeline** (intent detected, every TMS write with its idempotency key, retries, verification, hand-offs) and a live **TMS shipment** snapshot.
- **Human takeover**: one click silences the bot so a desk agent can chat directly. Messages that promise a discount or refund are blocked. **Hand back to bot** when done.
- **Manual write-back**: re-attempt, address, prepaid or RTO, after a phone call for example.
- **Metrics**: contacted, reply rate, rescued %, RTO confirmed, needs ops, median time to resolve, cost per rescued shipment, rescue rate by failure reason.
- **Demo tab**: creates a real failed delivery in the TMS sandbox and opens the customer's chat. **Brand config tab**: per-brand tone, allowed actions and languages.

---

## Test logins

**No login is needed.** The ops console and the customer chat are open, so graders can use them straight away (including in an incognito window).

| What | How to access |
|---|---|
| Ops console | Open the live URL |
| Customer chat | Console → **Demo & ingestion** → *Create NDR and open chat* (creates a real NDR in the TMS sandbox) |
| Graders' test hooks | `POST /api/eval/conversations` with **your own** `tms_api_key` (see [Test hooks](#test-hooks-for-automated-grading)) |
| TMS sandbox key for local runs | Free: `POST https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants` |

In a real rollout the console would sit behind company SSO. It was left open here so the pilot can be evaluated without credentials.

---

## Run it locally

Requires **Node.js 22.13+** (uses the built-in `node:sqlite`, so there's no database to install).

```bash
git clone https://github.com/iashutoshyadav/Dellivery-Ndr-Rescue.git
cd Dellivery-Ndr-Rescue
npm install
cp .env.example .env    # every setting is documented in .env.example

# a free TMS sandbox key
curl -X POST https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants \
     -H 'content-type: application/json' -d '{"name":"ops"}'

EVAL_HOOKS_ENABLED=true TMS_API_KEY=tms_xxx npm start
# → http://localhost:3000
```

On Windows PowerShell:
```powershell
$env:EVAL_HOOKS_ENABLED="true"; $env:TMS_API_KEY="tms_xxx"; npm start
```

## Test it

```bash
npm test         # 78 tests: language understanding, TMS client, full conversation flows with failure injection
npm run eval     # replays the 300 sample conversations against a mock TMS with 500s, lost responses and 429s
APP_URL=http://localhost:3000 TMS_API_KEY=tms_xxx npm run smoke   # live: graders' test hooks + real TMS sandbox
```

## Test hooks (for automated grading)

Enabled with `EVAL_HOOKS_ENABLED=true`.

| Endpoint | Body | Returns |
|---|---|---|
| `POST /api/eval/conversations` | `{"awb", "tms_api_key"}` | `{"conversation_id", "messages":[{"text"}]}`: reads the NDR from the TMS with that key and sends the opener |
| `POST /api/eval/conversations/{id}/messages` | `{"text"}` | `{"messages":[{"text"}]}`: returns only after any TMS write-back has completed or been verified |
| `POST /api/eval/tick` *(extra)* | `{"advance_ms"}` | runs the reminder scheduler as if time had passed |

## Deploy on Railway

1. **New Project → Deploy from GitHub repo.** `railway.json` sets `npm start` and the `/health` check.
2. Add the variables below, then **Settings → Networking → Generate Domain**.
3. Optional: to keep data across deploys, add a volume at `/data` and set `DB_PATH=/data/app.db`.

| Variable | Required | Purpose |
|---|---|---|
| `EVAL_HOOKS_ENABLED` | ✅ `true` | turns on the grading endpoints |
| `NIXPACKS_NODE_VERSION` | ✅ `22` | Node 22 for `node:sqlite` |
| `TMS_API_KEY` | ✅ | ops tenant: NDR poller and the demo page |
| `GROQ_API_KEY` or `GEMINI_API_KEY` | optional | LLM fallback for unusual messages |
| `REMINDER_AFTER_MS` / `HANDOFF_AFTER_REMINDER_MS` | optional | default 30 min / 60 min |
| `OPT_OUT_SCOPE` | optional | `shipment` (default) or `phone` |
| `PUBLIC_URL` | optional | registers the TMS webhook on boot |

All options: [.env.example](.env.example) and [src/config.js](src/config.js).

---

## Project structure

```
src/
  server.js            HTTP API: test hooks, customer chat, ops console API, webhook, SSE
  config.js            every setting, overridable by environment variables
  db.js                SQLite: conversations, messages, events (timeline), writes, opt-outs
  agent/
    engine.js          the conversation state machine, write-backs, reminders, reconciler, takeover
    nlu.js             multilingual understanding: language, intent, day, slot, address, yes/no
    templates.js       every customer-facing message in EN / HI / Hinglish / TA
    dates.js           IST dates, +3 day window, Sunday rule
    llm.js             optional Groq / Gemini fallback (masked input, label output)
  tms/
    client.js          TMS client: retries, backoff, 429, pagination, idempotency keys
    rateLimiter.js     sliding-window limiter per API key
    mockTms.js         in-memory TMS with failure injection (tests + eval)
  safety/
    pii.js             phone / name / number masking for LLM prompts and logs
    guard.js           blocks refund / discount / free-delivery promises
  ingest/poller.js     NDR feed polling + webhook ingestion with dedupe
  ops/metrics.js       console metrics and cost per rescued shipment
  brands.js            per-brand configuration
public/                ops console (index.html, app.js) and customer chat (chat.html)
config/brands.json     brand tone / allowed actions / languages
scripts/eval.js        300-conversation eval harness
scripts/smoke-tms.js   live end-to-end test against the real TMS sandbox
test/                  78 tests (node:test)
docs/                  discovery note, runbook, eval results
ARCHITECTURE.md        diagrams, data model, reliability, trade-offs
```

Tech: **Node.js 22, Express, SQLite (`node:sqlite`), vanilla JS frontend.** One runtime dependency.

---

## AI usage log

**AI inside the product (runtime)**

| Where | Model | What it does | What it does *not* do |
|---|---|---|---|
| `src/agent/llm.js` | Groq `qwen/qwen3.8-27b` (fallbacks `openai/gpt-oss-120b`, `gpt-oss-20b`), or Gemini | Classifies only messages the rules can't (intent, day, slot) | Never sees phone numbers, names, addresses or house numbers (masked). Never writes customer-facing text. Never triggers a TMS write without the customer's explicit "yes" |

Every LLM call is recorded on the shipment timeline (`intent_detected`, `engine: llm`, with the masked prompt) and costed per conversation (`llm_cost_inr`, shown in the console metrics). On the 300 samples the LLM was needed for **0** messages.

**AI used to build the project (development)**

| Phase | AI assistance | How it was checked |
|---|---|---|
| Discovery | Read the brief, transcript and data with an AI coding assistant (Claude Code); profiled the 2,000 NDRs and 300 conversations; probed the TMS sandbox (error codes, idempotency behaviour, Sunday and +3-day rules) | Every TMS behaviour in the docs was observed with real API calls first |
| Code | Generated with Claude Code (Claude Opus) from my design decisions: rules-first NLU, template-only replies, confirm-before-write, deterministic idempotency keys, opt-out scope | 78 automated tests, 300-conversation eval with failure injection, live smoke test against the real TMS |
| Bugs found by testing, then fixed | Shared sandbox phone number broke per-phone opt-out → made scope configurable; retired Groq model (404) → model fallback list; "chahiye hi nahi tha" misread as wanting delivery → new return rule | Regression tests added for each |
| Translations | Hindi and Tamil templates drafted with AI | Reviewed in the live chat. A native-speaker review is listed as a rollout step |

---

## Known limitations and next steps

- **Channel.** The customer channel is a WhatsApp-style web chat. Real WhatsApp needs a BSP account and Meta template approval, which takes longer than the 5-day pilot.
- **Voice calls** for non-responders are not built. Next step: a Twilio or ElevenLabs call after the reminder, before handing to the desk.
- **Opt-out scope** defaults to per-shipment, because the sandbox reuses one phone number for every test NDR. Production should use `OPT_OUT_SCOPE=phone`.
- **Address fix does not auto-book a re-attempt.** The courier picks up the new address on the next run. Whether to book one too is an open question for Dellivery (see the discovery note).
- **Single instance.** SQLite and in-process scheduling suit a pilot. Scaling out would mean Postgres and a job queue.
