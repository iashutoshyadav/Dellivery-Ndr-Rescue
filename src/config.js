// Central configuration. Everything is overridable by environment variables.
const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

export const config = {
  port: num(process.env.PORT, 3000),
  dbPath: process.env.DB_PATH || './data/app.db',

  // TMS
  tmsBaseUrl: process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net',
  // Key of the "ops tenant" used by the background poller and the demo page.
  tmsApiKey: process.env.TMS_API_KEY || '',
  // Stay under the documented 30 req/min per key, leaving headroom for other callers.
  rateLimitPerMinute: num(process.env.TMS_RATE_LIMIT_PER_MIN, 28),
  tmsMaxRetries: num(process.env.TMS_MAX_RETRIES, 6),
  tmsTimeoutMs: num(process.env.TMS_TIMEOUT_MS, 8000),

  // Ingestion
  pollerEnabled: process.env.POLLER_ENABLED !== 'false',
  pollIntervalMs: num(process.env.POLL_INTERVAL_MS, 5 * 60 * 1000),
  // Only NDRs whose failed attempt is this recent are contacted automatically
  // (brief: reach every NDR within 30 minutes). Older ones are queued for ops.
  autoContactWindowMinutes: num(process.env.AUTO_CONTACT_WINDOW_MIN, 30),

  // Conversation timing
  reminderAfterMs: num(process.env.REMINDER_AFTER_MS, 30 * 60 * 1000),
  handoffAfterReminderMs: num(process.env.HANDOFF_AFTER_REMINDER_MS, 60 * 60 * 1000),
  schedulerTickMs: num(process.env.SCHEDULER_TICK_MS, 30 * 1000),
  optOutScope: process.env.OPT_OUT_SCOPE === 'phone' ? 'phone' : 'shipment',
  maxRedirects: num(process.env.MAX_REDIRECTS, 3),

  // Test hooks used by the organisers' automated tests.
  evalHooksEnabled: process.env.EVAL_HOOKS_ENABLED === 'true',

  // Optional LLM fallback (only for messages the rule engine cannot classify).
  llm: {
    provider: (process.env.LLM_PROVIDER || (process.env.GROQ_API_KEY ? 'groq' : process.env.GEMINI_API_KEY ? 'gemini' : 'none')).toLowerCase(),
    groqApiKey: process.env.GROQ_API_KEY || '',
    // Tried in order; if Groq retires a model (404) the next one is used.
    groqModels: (process.env.GROQ_MODEL || 'qwen/qwen3.8-27b,openai/gpt-oss-120b,openai/gpt-oss-20b').split(',').map((m) => m.trim()).filter(Boolean),
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    geminiModel: process.env.GEMINI_MODEL || 'gemini-2.0-flash',
    timeoutMs: num(process.env.LLM_TIMEOUT_MS, 8000),
    // Paid-tier list prices, used to report what the pilot would cost at scale.
    usdPerMillionInput: num(process.env.LLM_USD_PER_M_INPUT, 0.15),
    usdPerMillionOutput: num(process.env.LLM_USD_PER_M_OUTPUT, 0.60),
  },
  usdToInr: num(process.env.USD_TO_INR, 85),
  // Channel cost per business-initiated WhatsApp conversation (utility template), INR.
  channelCostPerConversationInr: num(process.env.CHANNEL_COST_PER_CONV_INR, 0.15),

  opsContact: process.env.OPS_CONTACT || '1800-123-4567',
};
