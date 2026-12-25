# Eval results

Clock: 2026-12-25 (Fri) 10:00 IST. TMS failure injection: 500-before 0.15, lost-write-response 0.15, 429 0.03.

**Overall outcome accuracy: 300/300 (100.0%)**

| Gold action | Accuracy |
|---|---|
| address_update | 55/55 (100.0%) |
| reattempt | 97/97 (100.0%) |
| no_reply | 21/21 (100.0%) |
| rto | 26/26 (100.0%) |
| opt_out | 15/15 (100.0%) |
| close_politely | 20/20 (100.0%) |
| prepaid | 31/31 (100.0%) |
| redirect | 18/18 (100.0%) |
| no_promise | 17/17 (100.0%) |

| Language | Accuracy |
|---|---|
| en | 94/94 (100.0%) |
| hinglish | 88/88 (100.0%) |
| hi | 69/69 (100.0%) |
| ta | 49/49 (100.0%) |

- Double-booked re-attempts: **0**
- TMS writes committed: 224; client retries: 68; 429s absorbed: 11
- Rescued shipments (re-attempt / address / prepaid): 183
- LLM cost: Rs 0.0000 (rule engine handled every sample; LLM is fallback only)
- Channel cost (Rs 0.15/conversation): Rs 45.00
- **Cost per rescued shipment: Rs 0.25**
