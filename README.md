# Dellivery NDR Rescue

An agent that reaches customers whose cash-on-delivery parcel failed on the first attempt, fixes the problem over a WhatsApp-style chat in their language (English, Hindi, Hinglish, Tamil), and writes the outcome back to the Dellivery TMS. The ops desk gets a live console with human takeover and metrics.

- **Discovery note (M1):** [docs/discovery.md](docs/discovery.md)
- **Runbook, incident handling, week-1 metrics:** [docs/runbook.md](docs/runbook.md)
- **Eval results (G1):** [docs/eval_results.md](docs/eval_results.md)

## Architecture

```
            poll (paginated, source of truth)          webhook (fast path, may drop)
 TMS  ──────────────────────────────┐   ┌──────────────────────────────────── TMS
                                    ▼   ▼
                            Ingestor (dedupe on ndr_id, 30-min auto-contact window)
                                       │
                                       ▼
   Customer chat  ◀──────▶   Agent orchestrator (state machine per shipment)
   (web, WhatsApp-style)       │  rules NLU (en/hi/hinglish/ta)  ──unknown──▶ LLM fallback (masked text only)
                               │  templated replies + outbound promise guard
                               │  confirm-before-write, 1 reminder, hand-off
                               ▼
                     TMS client: rate limit 28/min/key · retries+jitter · 429 Retry-After
                                 Idempotency-Key per (NDR, action, payload) · read-back verify
                               │                                 ▲
                               ▼                                 │ reconciler retries unknown
                     SQLite: conversations · messages · events (timeline) · writes · opt-outs
                               │
                               ▼
                     Ops console: live list + filters · chat + timeline · takeover · write-back · metrics · brand config
```

| Requirement | Where |
|---|---|
| M2 TMS client: retries, backoff, rate limit, pagination, idempotent writes | `src/tms/client.js`, `src/tms/rateLimiter.js` |
| M3 Conversation agent | `src/agent/engine.js`, `src/agent/nlu.js`, `src/agent/templates.js`, `src/agent/dates.js` |
| M4 Write-back and per-shipment timeline | `Agent.#commit` / `#write` and the `events` table (`src/db.js`) |
| M5 Ops console | `public/index.html`, `public/app.js`, `src/ops/metrics.js` |
| M6 Safety: PII masking, no promises, STOP | `src/safety/pii.js`, `src/safety/guard.js`, `Agent.#optOut` |
| G1 Eval harness and Rs cost per rescue | `scripts/eval.js` → `docs/eval_results.md` |
| G2 Per-brand config | `config/brands.json`, *Brand config* tab |
| Bonus: pincode serviceability, Hindi and Tamil script replies | `Agent.#proposeAddress`, `templates.js` |

## Key design decisions

- **Rules first, LLM second.** A deterministic multilingual parser handles intent, day, slot and address. It needs no network and no PII leaves the process, so it is fast, free and auditable. It scores 300/300 on the sample set. An LLM (Groq: `qwen/qwen3.8-27b`, falling back to `openai/gpt-oss-120b` / `gpt-oss-20b` if a model is retired; or Gemini; free tier is enough) is consulted only for messages the rules cannot classify, and it only sees masked text (numbers, names and address removed). It returns a label, never customer-facing text.
- **The bot can't promise what brands forbid.** Every customer message is a reviewed template in 4 languages. An outbound guard also checks bot and ops messages for refund, discount or free-delivery promises.
- **Confirm before writing.** The agent always repeats the exact action ("re-delivery Thu 24 Dec, evening?") and writes only after an explicit yes.
- **Never double-book.** The idempotency key is deterministic and reused across retries. The bot books at most one re-attempt per shipment. If retries run out, the agent reads the shipment back to verify. If the outcome is still unknown, the customer gets an honest "our team will confirm", never a false "done", and a reconciler retries with the same key.
- **Dates in IST.** Today to +3 days, Sunday moves to Monday with an explanation, and out-of-range days are refused before any write.
- **Opt-out scope.** By default STOP opts out that shipment (TMS `opt-out` and a local block). The sandbox reuses one phone number for every NDR, so phone-level opt-out would silence all test conversations. Set `OPT_OUT_SCOPE=phone` in production.

## Conversation flow per failure reason

| Reason | Opener asks | Customer can | Write-back |
|---|---|---|---|
| CUSTOMER_NOT_REACHABLE / FUTURE_DELIVERY_REQUESTED | day + slot | give a day and/or slot (asked for the missing part) | `reattempt` |
| ADDRESS_ISSUE | house/flat + street, landmark, 6-digit pincode | send it in one go or piecewise; wrong pincodes are rejected (format + TMS serviceability) | `address` |
| COD_NOT_READY | pay online (YES) or pick a slot | switch to prepaid or re-deliver for cash | `payment-mode` / `reattempt` |
| CUSTOMER_REFUSED | still want it? | re-deliver, or return it ("never ordered", "cancel") | `reattempt` / `rto` |
| any | | STOP → one confirmation, then silence · abuse → polite close + support number, no write · discount/refund → fixed decline · off-topic → steer back · no reply → one reminder, then the desk | `opt-out` / none |

## Running locally

Requires Node.js 22.13+ (uses the built-in `node:sqlite`).

```bash
npm install
cp .env.example .env              # then fill in TMS_API_KEY (optional), EVAL_HOOKS_ENABLED=true
EVAL_HOOKS_ENABLED=true TMS_API_KEY=tms_xxx npm start
# console: http://localhost:3000   customer chat: /chat.html?c=<conversation id>
```

```bash
npm test          # 78 unit/integration tests (NLU, TMS client, engine flows with failure injection)
npm run eval      # 300 sample conversations against a mock TMS with 500s, lost responses and 429s
APP_URL=http://localhost:3000 npm run smoke   # live end-to-end through the eval hooks + real TMS sandbox
```

## Test hooks (organisers' automated tests)

Enabled with `EVAL_HOOKS_ENABLED=true`.

- `POST /api/eval/conversations` `{"awb","tms_api_key"}` → `{"conversation_id","messages":[{"text"}]}`. Reads the NDR from the TMS with that key and sends the opener.
- `POST /api/eval/conversations/{id}/messages` `{"text"}` → `{"messages":[{"text"}]}`. Returns after any TMS write-back has completed (or been verified).
- Extra: `POST /api/eval/tick` `{"advance_ms"}` runs the reminder scheduler as if time had passed.

## Deploying on Railway

1. Push this repo to GitHub (public) and create a Railway project from it. `railway.json` sets `npm start` and the `/health` check.
2. Variables: `EVAL_HOOKS_ENABLED=true`, `TMS_API_KEY=<ops tenant key>`, `NIXPACKS_NODE_VERSION=22`, optionally `GROQ_API_KEY` or `GEMINI_API_KEY`, `PUBLIC_URL`.
3. For persistence across deploys, add a volume mounted at `/data` and set `DB_PATH=/data/app.db`.

## Environment variables

See [.env.example](.env.example) and `src/config.js`. Main ones: `EVAL_HOOKS_ENABLED`, `TMS_API_KEY`, `DB_PATH`, `GROQ_API_KEY` / `GEMINI_API_KEY`, `REMINDER_AFTER_MS`, `HANDOFF_AFTER_REMINDER_MS`, `AUTO_CONTACT_WINDOW_MIN`, `OPT_OUT_SCOPE`, `TMS_RATE_LIMIT_PER_MIN`.
