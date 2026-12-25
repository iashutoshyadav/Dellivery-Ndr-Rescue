import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { Store } from './db.js';
import { Agent } from './agent/engine.js';
import { TmsClient, sharedLimiter } from './tms/client.js';
import { Ingestor } from './ingest/poller.js';
import { computeMetrics } from './ops/metrics.js';
import { loadBrands, saveBrand } from './brands.js';
import { maskPhone, log } from './safety/pii.js';
import { llmEnabled } from './agent/llm.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp({ store = new Store(config.dbPath), tmsFactory } = {}) {
  sharedLimiter.perMinute = config.rateLimitPerMinute;
  const clients = new Map();
  tmsFactory ||= (apiKey) => {
    if (!clients.has(apiKey)) {
      clients.set(apiKey, new TmsClient({ baseUrl: config.tmsBaseUrl, apiKey, maxRetries: config.tmsMaxRetries, timeoutMs: config.tmsTimeoutMs }));
    }
    return clients.get(apiKey);
  };
  const agent = new Agent({ store, tmsFactory });
  const ingestor = new Ingestor({ agent, store, tmsFactory, apiKey: config.tmsApiKey });

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));
  app.use(express.static(path.join(__dirname, '..', 'public')));

  const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((err) => {
    log('error', 'request failed', { path: req.path, error: String(err?.stack || err) });
    res.status(err.status || 500).json({ error: err.expose ? err.message : err.status === 404 ? 'not found' : 'internal error' });
  });

  app.get('/health', (req, res) => res.json({ ok: true, eval_hooks: config.evalHooksEnabled, llm: llmEnabled() ? config.llm.provider : 'none', poller: !!config.tmsApiKey }));

  // ------------------------------------------------------------------
  // Test hooks for the organisers' automated tests (EVAL_HOOKS_ENABLED=true)
  // ------------------------------------------------------------------
  const evalOnly = (req, res, next) => (config.evalHooksEnabled ? next() : res.status(404).json({ error: 'eval hooks disabled' }));

  app.post('/api/eval/conversations', evalOnly, wrap(async (req, res) => {
    const { awb, tms_api_key: key } = req.body || {};
    if (!awb || !key) return res.status(400).json({ error: 'awb and tms_api_key are required' });
    const tms = tmsFactory(key);
    const r = await tms.getNdrByAwb(awb);
    if (!r.ok) return res.status(502).json({ error: 'TMS unavailable', detail: r.error });
    if (!r.data) return res.status(404).json({ error: `no NDR for awb ${awb}` });
    const out = await agent.startConversation({ ndr: r.data, apiKey: key, source: 'eval' });
    res.json({ conversation_id: out.conversation.id, messages: out.messages.map((text) => ({ text })) });
  }));

  app.post('/api/eval/conversations/:id/messages', evalOnly, wrap(async (req, res) => {
    const text = req.body?.text;
    if (typeof text !== 'string') return res.status(400).json({ error: 'text is required' });
    if (!store.getConversation(req.params.id)) return res.status(404).json({ error: 'conversation not found' });
    const out = await agent.handleInbound(req.params.id, text);
    res.json({ messages: out.messages.map((t) => ({ text: t })) });
  }));

  // Extra (not required by the tests): run the reminder scheduler as if time had passed.
  app.post('/api/eval/tick', evalOnly, wrap(async (req, res) => {
    const advance = Number(req.body?.advance_ms || 0);
    await agent.tick(new Date(Date.now() + advance));
    res.json({ ok: true });
  }));

  // ------------------------------------------------------------------
  // Customer channel: WhatsApp-style web chat (/chat.html?c=<id>)
  // ------------------------------------------------------------------
  app.get('/api/chat/:id', wrap(async (req, res) => {
    const c = store.getConversation(req.params.id);
    if (!c) return res.status(404).json({ error: 'not found' });
    res.json({
      brand: c.brand, name: (c.customer_name || '').split(' ')[0], status: c.status,
      messages: store.messages(c.id).map((m) => ({ id: m.id, from: m.direction === 'in' ? 'me' : m.sender, text: m.text, at: m.created_at })),
    });
  }));

  app.post('/api/chat/:id/messages', wrap(async (req, res) => {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'empty' });
    if (!store.getConversation(req.params.id)) return res.status(404).json({ error: 'not found' });
    const out = await agent.handleInbound(req.params.id, text);
    res.json({ messages: out.messages.map((t) => ({ text: t })) });
  }));

  // ------------------------------------------------------------------
  // Ops console API
  // ------------------------------------------------------------------
  const publicConv = (c) => ({
    id: c.id, awb: c.awb, ndr_id: c.ndr_id, brand: c.brand, reason_code: c.reason_code, courier_remark: c.courier_remark,
    customer_name: c.customer_name, phone: maskPhone(c.phone), city: c.city, language: c.language, preferred_language: c.preferred_language,
    status: c.status, outcome: c.outcome, outcome_detail: c.outcomeDetail, pending: c.pending, mode: c.mode, needs_ops: !!c.needs_ops,
    reminders_sent: c.reminders_sent, source: c.source, cod_amount: c.cod_amount, items: c.items, address: c.address,
    llm_calls: c.llm_calls, llm_cost_inr: c.llm_cost_inr,
    created_at: c.created_at, contacted_at: c.contacted_at, last_inbound_at: c.last_inbound_at, last_outbound_at: c.last_outbound_at, resolved_at: c.resolved_at, updated_at: c.updated_at,
  });

  app.get('/api/conversations', wrap(async (req, res) => {
    const q = req.query;
    const r = store.listConversations({
      status: q.status, reason: q.reason, brand: q.brand, language: q.language, outcome: q.outcome, source: q.source, q: q.q,
      needsOps: q.needs_ops === '1', limit: Math.min(200, +q.limit || 50), offset: +q.offset || 0,
    });
    res.json({ total: r.total, rows: r.rows.map(publicConv) });
  }));

  app.get('/api/conversations/:id', wrap(async (req, res) => {
    const c = store.getConversation(req.params.id);
    if (!c) return res.status(404).json({ error: 'not found' });
    res.json({ conversation: publicConv(c), messages: store.messages(c.id), timeline: store.timeline(c.tenant_id, c.awb) });
  }));

  app.get('/api/conversations/:id/shipment', wrap(async (req, res) => {
    const c = store.getConversation(req.params.id);
    if (!c) return res.status(404).json({ error: 'not found' });
    const r = await agent.tmsFor(c).getShipment(c.awb);
    res.status(r.ok ? 200 : 502).json(r.ok ? r.data : { error: r.error });
  }));

  app.post('/api/conversations/:id/contact', wrap(async (req, res) => {
    const out = await agent.contact(req.params.id);
    res.json({ conversation: publicConv(out.conversation), messages: out.messages });
  }));
  app.post('/api/conversations/:id/takeover', wrap(async (req, res) => res.json(publicConv(await agent.takeover(req.params.id, req.body?.who)))));
  app.post('/api/conversations/:id/release', wrap(async (req, res) => res.json(publicConv(await agent.release(req.params.id, req.body?.who)))));
  app.post('/api/conversations/:id/messages', wrap(async (req, res) => {
    const r = await agent.opsSend(req.params.id, String(req.body?.text || ''), { force: !!req.body?.force, who: req.body?.who });
    res.status(r.ok ? 200 : 422).json(r);
  }));
  app.post('/api/conversations/:id/actions', wrap(async (req, res) => {
    const { action, ...data } = req.body || {};
    const r = await agent.opsAction(req.params.id, action, data, data.who);
    res.status(r.ok ? 200 : 422).json(r.ok ? { ok: true, conversation: publicConv(r.conversation), messages: r.messages } : r);
  }));

  app.get('/api/metrics', wrap(async (req, res) => res.json({ ...computeMetrics(store, { source: req.query.source || undefined }), poller: ingestor.lastRun })));

  app.get('/api/brands', (req, res) => res.json(loadBrands()));
  app.put('/api/brands/:brand', wrap(async (req, res) => {
    const allowed = ['tone', 'allowed_actions', 'languages', 'require_landmark', 'ops_contact'];
    const patch = Object.fromEntries(Object.entries(req.body || {}).filter(([k]) => allowed.includes(k)));
    res.json(saveBrand(req.params.brand, patch));
  }));

  // Live updates for the console (Server-Sent Events).
  app.get('/api/stream', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write('retry: 3000\n\n');
    const off = store.onChange((evt) => res.write(`data: ${JSON.stringify(evt)}\n\n`));
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => { off(); clearInterval(ping); });
  });

  // ------------------------------------------------------------------
  // Ingestion: webhook fast path + manual poll + demo
  // ------------------------------------------------------------------
  app.post('/api/webhooks/tms', wrap(async (req, res) => {
    const body = req.body || {};
    let ndr = body.data || body.ndr || body;
    if (!config.tmsApiKey) return res.status(503).json({ error: 'no ops tenant configured' });
    if (ndr?.awb && !ndr.reason_code) {
      const r = await tmsFactory(config.tmsApiKey).getNdrByAwb(ndr.awb);
      ndr = r.ok ? r.data : null;
    }
    if (!ndr?.awb) return res.status(400).json({ error: 'unrecognised payload' });
    res.json(await ingestor.ingest(ndr, 'webhook'));
  }));

  app.post('/api/ingest/poll', wrap(async (req, res) => {
    if (!config.tmsApiKey) return res.status(503).json({ error: 'TMS_API_KEY not configured' });
    ingestor.pollOnce();
    res.json({ started: true, last: ingestor.lastRun });
  }));
  app.post('/api/ingest/contact-queued', wrap(async (req, res) => {
    if (!config.tmsApiKey) return res.status(503).json({ error: 'TMS_API_KEY not configured' });
    res.json(await ingestor.contactQueued(Math.min(50, +req.body?.limit || 10)));
  }));

  // Demo: create a fresh NDR in the sandbox and open a chat for it.
  app.post('/api/demo/ndr', wrap(async (req, res) => {
    if (!config.tmsApiKey) return res.status(503).json({ error: 'TMS_API_KEY not configured' });
    const { reason_code = 'CUSTOMER_NOT_REACHABLE', language = 'en', customer_name = 'Demo Customer' } = req.body || {};
    const tms = tmsFactory(config.tmsApiKey);
    const r = await tms.createSandboxNdr({ reason_code, language: language === 'hinglish' ? null : language, customer_name });
    if (!r.ok) return res.status(502).json({ error: 'TMS sandbox create failed', detail: r.error });
    const ndr = { ...r.data, customer: { ...r.data.customer, preferred_language: language === 'hinglish' ? 'hinglish' : r.data.customer?.preferred_language } };
    const out = await ingestor.ingest(ndr, 'demo');
    res.json({ awb: ndr.awb, conversation_id: out.started, chat_url: `/chat.html?c=${out.started}` });
  }));

  return { app, agent, store, ingestor };
}

// Boot when run directly.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { app, agent, ingestor } = createApp();
  app.listen(config.port, () => log('info', `NDR Rescue listening on :${config.port}`, { eval_hooks: config.evalHooksEnabled, llm: config.llm.provider, poller: !!config.tmsApiKey }));
  setInterval(() => agent.tick().catch((e) => log('error', 'tick failed', { e: String(e) })), config.schedulerTickMs).unref();
  ingestor.start();
  if (process.env.PUBLIC_URL && config.tmsApiKey) {
    new TmsClient({ baseUrl: config.tmsBaseUrl, apiKey: config.tmsApiKey }).registerWebhook(`${process.env.PUBLIC_URL.replace(/\/$/, '')}/api/webhooks/tms`)
      .then((r) => log('info', 'webhook registration', { ok: r.ok }));
  }
}
