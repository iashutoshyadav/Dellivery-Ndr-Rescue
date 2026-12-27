import { config } from '../config.js';
import { maskForLlm, log } from '../safety/pii.js';

// Optional LLM fallback. Called ONLY when the rule engine returns 'unknown'.
// - The prompt contains the masked customer message, nothing else about the customer.
// - The model returns a structured intent; it never writes customer-facing text.

const INTENTS = ['reattempt', 'want_delivery', 'rto', 'prepaid', 'address', 'opt_out', 'abuse', 'no_promise', 'off_topic', 'unknown'];

const SYSTEM = `You classify a customer's chat reply about a failed parcel delivery in India. The customer may write English, Hindi, Hinglish or Tamil.
Return ONLY JSON: {"intent": one of ${JSON.stringify(INTENTS)}, "day_offset": 0|1|2|3|null, "slot": "morning"|"afternoon"|"evening"|null}
Meanings: reattempt = wants delivery on a day/time; want_delivery = wants it but gave no time; rto = does not want it / never ordered / cancel; prepaid = wants to pay online; address = giving or correcting an address; opt_out = wants no more messages; abuse = insulting; no_promise = asks for discount/refund/free stuff; off_topic = unrelated question.
day_offset: 0 today, 1 tomorrow, 2 day after tomorrow. Numbers in the text are masked as <NUM>.`;

export function llmEnabled() {
  const c = config.llm;
  return (c.provider === 'groq' && !!c.groqApiKey) || (c.provider === 'gemini' && !!c.geminiApiKey);
}

export async function classifyWithLlm(text, { names = [], addressParts = [], fetchImpl = globalThis.fetch } = {}) {
  if (!llmEnabled()) return null;
  const masked = maskForLlm(text, { names, addressParts });
  try {
    const r = config.llm.provider === 'groq' ? await callGroq(masked, fetchImpl) : await callGemini(masked, fetchImpl);
    if (!r) return null;
    const parsed = safeJson(r.text);
    if (!parsed || !INTENTS.includes(parsed.intent)) return { intent: 'unknown', usage: r.usage };
    const day = Number.isInteger(parsed.day_offset) && parsed.day_offset >= 0 && parsed.day_offset <= 3 ? { dayOffset: parsed.day_offset } : null;
    const slot = ['morning', 'afternoon', 'evening'].includes(parsed.slot) ? parsed.slot : null;
    return { intent: parsed.intent, day, slot, usage: r.usage, model: r.model, maskedPrompt: masked };
  } catch (err) {
    log('warn', 'llm fallback failed', { error: String(err?.message || err) });
    return null;
  }
}

async function callGroq(masked, fetchImpl) {
  let lastErr;
  for (const model of config.llm.groqModels) {
    const body = {
      model,
      temperature: 0,
      max_tokens: 700, // reasoning models spend tokens thinking before the JSON
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: masked }],
    };
    if (model.startsWith('openai/gpt-oss')) body.reasoning_effort = 'low';
    const res = await fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.llm.groqApiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(config.llm.timeoutMs),
    });
    if (res.status === 404 || res.status === 400) { lastErr = new Error(`groq ${res.status} for ${model}`); continue; }
    if (!res.ok) throw new Error(`groq ${res.status}`);
    const j = await res.json();
    return {
      text: j.choices?.[0]?.message?.content || '',
      usage: { tokensIn: j.usage?.prompt_tokens || 0, tokensOut: j.usage?.completion_tokens || 0 },
      model,
    };
  }
  throw lastErr || new Error('no groq model available');
}

async function callGemini(masked, fetchImpl) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${config.llm.geminiModel}:generateContent`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.llm.geminiApiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: 'user', parts: [{ text: masked }] }],
      generationConfig: { temperature: 0, maxOutputTokens: 700, responseMimeType: 'application/json' },
    }),
    signal: AbortSignal.timeout(config.llm.timeoutMs),
  });
  if (!res.ok) throw new Error(`gemini ${res.status}`);
  const j = await res.json();
  return {
    text: j.candidates?.[0]?.content?.parts?.[0]?.text || '',
    usage: { tokensIn: j.usageMetadata?.promptTokenCount || 0, tokensOut: j.usageMetadata?.candidatesTokenCount || 0 },
  };
}

export function costInr({ tokensIn = 0, tokensOut = 0 }) {
  const usd = (tokensIn * config.llm.usdPerMillionInput + tokensOut * config.llm.usdPerMillionOutput) / 1e6;
  return usd * config.usdToInr;
}

function safeJson(s) {
  try {
    const m = String(s).match(/\{[\s\S]*\}/);
    return m ? JSON.parse(m[0]) : null;
  } catch {
    return null;
  }
}
