import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,           -- sha256(api_key) prefix
  api_key TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  awb TEXT NOT NULL,
  ndr_id TEXT NOT NULL,
  brand TEXT, reason_code TEXT, courier_remark TEXT, attempt_no INTEGER, attempted_at TEXT,
  customer_name TEXT, phone TEXT, phone_hash TEXT, preferred_language TEXT, language TEXT,
  city TEXT, address_json TEXT, cod_amount REAL, items_json TEXT,
  status TEXT NOT NULL,          -- queued|awaiting_reply|awaiting_confirmation|awaiting_details|resolved|closed|opted_out|handed_to_ops
  pending_json TEXT,             -- pending action awaiting confirmation / details
  outcome TEXT,                  -- reattempt_scheduled|address_updated|prepaid|rto|opt_out|closed_abuse|no_reply|write_failed
  outcome_json TEXT,
  mode TEXT NOT NULL DEFAULT 'bot', -- bot|human
  needs_ops INTEGER NOT NULL DEFAULT 0,
  reminders_sent INTEGER NOT NULL DEFAULT 0,
  redirects INTEGER NOT NULL DEFAULT 0,
  source TEXT,                   -- eval|poller|webhook|demo|manual
  llm_calls INTEGER NOT NULL DEFAULT 0, llm_tokens_in INTEGER NOT NULL DEFAULT 0, llm_tokens_out INTEGER NOT NULL DEFAULT 0, llm_cost_inr REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, contacted_at TEXT, last_inbound_at TEXT, last_outbound_at TEXT, resolved_at TEXT, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS conv_awb ON conversations(tenant_id, awb);
CREATE INDEX IF NOT EXISTS conv_status ON conversations(status);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL,
  direction TEXT NOT NULL,       -- in|out
  sender TEXT NOT NULL,          -- customer|bot|ops
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS msg_conv ON messages(conversation_id, id);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT, tenant_id TEXT, awb TEXT,
  type TEXT NOT NULL,
  detail_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ev_awb ON events(tenant_id, awb, id);
CREATE INDEX IF NOT EXISTS ev_conv ON events(conversation_id, id);
CREATE TABLE IF NOT EXISTS writes (
  idempotency_key TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  conversation_id TEXT, awb TEXT NOT NULL, action TEXT NOT NULL,
  payload_json TEXT, status TEXT NOT NULL,   -- pending|succeeded|failed|unknown
  attempts INTEGER NOT NULL DEFAULT 0, response_json TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, idempotency_key)
);
CREATE TABLE IF NOT EXISTS optouts (
  phone_hash TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ndr_inbox (
  tenant_id TEXT NOT NULL, ndr_id TEXT NOT NULL, awb TEXT NOT NULL,
  payload_json TEXT NOT NULL, received_via TEXT, received_at TEXT NOT NULL,
  conversation_id TEXT,
  PRIMARY KEY (tenant_id, ndr_id)
);
`;

const nowIso = () => new Date().toISOString();

export class Store {
  constructor(dbPath = ':memory:') {
    if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA);
    this.listeners = new Set();
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  #emit(evt) { for (const fn of this.listeners) { try { fn(evt); } catch { /* ignore */ } } }

  // ---- tenants ----
  upsertTenant(apiKey) {
    const id = crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 12);
    this.db.prepare('INSERT OR IGNORE INTO tenants (id, api_key, created_at) VALUES (?, ?, ?)').run(id, apiKey, nowIso());
    return id;
  }
  tenantKey(id) {
    return this.db.prepare('SELECT api_key FROM tenants WHERE id = ?').get(id)?.api_key || null;
  }

  // ---- conversations ----
  createConversation(c) {
    const t = nowIso();
    const row = {
      id: c.id || 'c_' + crypto.randomBytes(8).toString('hex'),
      tenant_id: c.tenant_id, awb: c.awb, ndr_id: c.ndr_id, brand: c.brand, reason_code: c.reason_code,
      courier_remark: c.courier_remark, attempt_no: c.attempt_no ?? null, attempted_at: c.attempted_at ?? null,
      customer_name: c.customer_name, phone: c.phone, phone_hash: c.phone_hash, preferred_language: c.preferred_language ?? null,
      language: c.language, city: c.city, address_json: JSON.stringify(c.address || {}), cod_amount: c.cod_amount ?? null,
      items_json: JSON.stringify(c.items || []), status: c.status || 'queued', source: c.source || 'manual',
      created_at: t, updated_at: t,
    };
    const cols = Object.keys(row);
    this.db.prepare(`INSERT INTO conversations (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((k) => row[k]));
    this.#emit({ type: 'conversation', id: row.id });
    return this.getConversation(row.id);
  }

  getConversation(id) {
    return hydrate(this.db.prepare('SELECT * FROM conversations WHERE id = ?').get(id));
  }

  findActiveConversation(tenantId, awb) {
    return hydrate(this.db.prepare(`SELECT * FROM conversations WHERE tenant_id = ? AND awb = ? ORDER BY created_at DESC LIMIT 1`).get(tenantId, awb));
  }

  updateConversation(id, patch) {
    const p = { ...patch, updated_at: nowIso() };
    if ('pending' in p) { p.pending_json = p.pending == null ? null : JSON.stringify(p.pending); delete p.pending; }
    if ('outcomeDetail' in p) { p.outcome_json = p.outcomeDetail == null ? null : JSON.stringify(p.outcomeDetail); delete p.outcomeDetail; }
    const cols = Object.keys(p);
    this.db.prepare(`UPDATE conversations SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map((c) => p[c]), id);
    this.#emit({ type: 'conversation', id });
    return this.getConversation(id);
  }

  addLlmUsage(id, { tokensIn = 0, tokensOut = 0, costInr = 0 }) {
    this.db.prepare(`UPDATE conversations SET llm_calls = llm_calls + 1, llm_tokens_in = llm_tokens_in + ?, llm_tokens_out = llm_tokens_out + ?, llm_cost_inr = llm_cost_inr + ? WHERE id = ?`)
      .run(tokensIn, tokensOut, costInr, id);
  }

  listConversations({ status, reason, brand, language, outcome, source, q, needsOps, limit = 50, offset = 0 } = {}) {
    const where = [];
    const args = [];
    const add = (sql, v) => { where.push(sql); args.push(v); };
    if (status) add('status = ?', status);
    if (reason) add('reason_code = ?', reason);
    if (brand) add('brand = ?', brand);
    if (language) add('language = ?', language);
    if (outcome) add('outcome = ?', outcome);
    if (source) add('source = ?', source);
    if (needsOps) where.push('needs_ops = 1');
    if (q) { where.push('(awb LIKE ? OR ndr_id LIKE ? OR customer_name LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = this.db.prepare(`SELECT COUNT(*) AS n FROM conversations ${w}`).get(...args).n;
    const rows = this.db.prepare(`SELECT * FROM conversations ${w} ORDER BY updated_at DESC LIMIT ? OFFSET ?`).all(...args, limit, offset);
    return { total, rows: rows.map(hydrate) };
  }

  conversationsDueForReminder() {
    return this.db.prepare(`SELECT * FROM conversations WHERE mode = 'bot' AND status IN ('awaiting_reply','awaiting_confirmation','awaiting_details')`).all().map(hydrate);
  }

  // ---- messages ----
  addMessage(conversationId, direction, sender, text) {
    const t = nowIso();
    const r = this.db.prepare('INSERT INTO messages (conversation_id, direction, sender, text, created_at) VALUES (?, ?, ?, ?, ?)').run(conversationId, direction, sender, text, t);
    const col = direction === 'in' ? 'last_inbound_at' : 'last_outbound_at';
    this.db.prepare(`UPDATE conversations SET ${col} = ?, updated_at = ? WHERE id = ?`).run(t, t, conversationId);
    this.#emit({ type: 'message', id: conversationId });
    return { id: Number(r.lastInsertRowid), conversation_id: conversationId, direction, sender, text, created_at: t };
  }
  messages(conversationId) {
    return this.db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id').all(conversationId).map((r) => ({ ...r }));
  }

  // ---- events (per-shipment timeline) ----
  addEvent({ conversationId = null, tenantId = null, awb = null, type, detail = null }) {
    this.db.prepare('INSERT INTO events (conversation_id, tenant_id, awb, type, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(conversationId, tenantId, awb, type, detail == null ? null : JSON.stringify(detail), nowIso());
    if (conversationId) this.#emit({ type: 'event', id: conversationId });
  }
  timeline(tenantId, awb) {
    return this.db.prepare('SELECT * FROM events WHERE tenant_id = ? AND awb = ? ORDER BY id').all(tenantId, awb)
      .map((r) => ({ ...r, detail: r.detail_json ? JSON.parse(r.detail_json) : null }));
  }

  // ---- writes ----
  getWrite(tenantId, key) {
    const r = this.db.prepare('SELECT * FROM writes WHERE tenant_id = ? AND idempotency_key = ?').get(tenantId, key);
    return r ? { ...r, payload: JSON.parse(r.payload_json || 'null'), response: JSON.parse(r.response_json || 'null') } : null;
  }
  upsertWrite(w) {
    const t = nowIso();
    this.db.prepare(`INSERT INTO writes (idempotency_key, tenant_id, conversation_id, awb, action, payload_json, status, attempts, response_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id, idempotency_key) DO UPDATE SET status = excluded.status, attempts = writes.attempts + excluded.attempts, response_json = excluded.response_json, updated_at = excluded.updated_at`)
      .run(w.key, w.tenantId, w.conversationId, w.awb, w.action, JSON.stringify(w.payload ?? null), w.status, w.attempts ?? 0, JSON.stringify(w.response ?? null), t, t);
  }
  succeededWrites(tenantId, awb, action) {
    return this.db.prepare(`SELECT * FROM writes WHERE tenant_id = ? AND awb = ? AND action = ? AND status = 'succeeded'`).all(tenantId, awb, action);
  }

  // ---- opt-outs ----
  isOptedOut(phoneHash) {
    return !!this.db.prepare('SELECT 1 FROM optouts WHERE phone_hash = ?').get(phoneHash);
  }
  addOptOut(phoneHash) {
    this.db.prepare('INSERT OR IGNORE INTO optouts (phone_hash, created_at) VALUES (?, ?)').run(phoneHash, nowIso());
  }

  // ---- inbox (NDR ingestion dedupe) ----
  inboxInsert(tenantId, ndr, via) {
    const r = this.db.prepare('INSERT OR IGNORE INTO ndr_inbox (tenant_id, ndr_id, awb, payload_json, received_via, received_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(tenantId, ndr.ndr_id, ndr.awb, JSON.stringify(ndr), via, nowIso());
    return r.changes > 0;
  }
  inboxLink(tenantId, ndrId, conversationId) {
    this.db.prepare('UPDATE ndr_inbox SET conversation_id = ? WHERE tenant_id = ? AND ndr_id = ?').run(conversationId, tenantId, ndrId);
  }
  inboxUncontacted(tenantId, limit = 100) {
    return this.db.prepare('SELECT * FROM ndr_inbox WHERE tenant_id = ? AND conversation_id IS NULL ORDER BY received_at LIMIT ?').all(tenantId, limit)
      .map((r) => JSON.parse(r.payload_json));
  }
  inboxCount() {
    return this.db.prepare('SELECT COUNT(*) AS n, SUM(conversation_id IS NULL) AS queued FROM ndr_inbox').get();
  }

  raw() { return this.db; }
}

function hydrate(r) {
  if (!r) return null;
  return {
    ...r,
    address: r.address_json ? JSON.parse(r.address_json) : {},
    items: r.items_json ? JSON.parse(r.items_json) : [],
    pending: r.pending_json ? JSON.parse(r.pending_json) : null,
    outcomeDetail: r.outcome_json ? JSON.parse(r.outcome_json) : null,
  };
}
