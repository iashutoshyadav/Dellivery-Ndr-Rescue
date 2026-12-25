import { config } from '../config.js';
import { classify, detectLanguage, isYes, isNo, parseDay, parseSlot, parseAddress, extractPincode, isValidPincodeFormat } from './nlu.js';
import { render, askLine, ADDRESS_PROBLEM } from './templates.js';
import { resolveDate, istToday, daysBetween } from './dates.js';
import { classifyWithLlm, costInr } from './llm.js';
import { idempotencyKey } from '../tms/client.js';
import { checkOutbound } from '../safety/guard.js';
import { hashPhone, log } from '../safety/pii.js';
import { brandConfig, allowedLanguage } from '../brands.js';

const TERMINAL = new Set(['resolved', 'closed', 'opted_out', 'handed_to_ops']);
const RESCUE_OUTCOMES = new Set(['reattempt_scheduled', 'address_updated', 'prepaid']);
export { RESCUE_OUTCOMES };

/**
 * The NDR rescue agent. One instance per process.
 *  store       - Store (db.js)
 *  tmsFactory  - (apiKey) => TmsClient-like object
 *  now         - clock (injectable for tests/eval)
 */
export class Agent {
  constructor({ store, tmsFactory, now = () => new Date(), settings = {}, llm = classifyWithLlm }) {
    this.store = store;
    this.tmsFactory = tmsFactory;
    this.now = now;
    this.llm = llm;
    this.settings = {
      reminderAfterMs: config.reminderAfterMs,
      handoffAfterReminderMs: config.handoffAfterReminderMs,
      maxRedirects: config.maxRedirects,
      opsContact: config.opsContact,
      ...settings,
    };
    this.locks = new Map();
    this.pinCache = new Map();
  }

  tmsFor(conv) {
    const key = this.store.tenantKey(conv.tenant_id);
    return this.tmsFactory(key);
  }

  // Serialise all work on one conversation (customer messages, reminders, ops).
  async withLock(id, fn) {
    const prev = this.locks.get(id) || Promise.resolve();
    let release;
    const p = new Promise((r) => (release = r));
    const chain = prev.then(() => p);
    this.locks.set(id, chain);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(id) === chain) this.locks.delete(id);
    }
  }

  // ---------------- conversation start ----------------

  async startConversation({ ndr, apiKey, source = 'manual', autoContact = true }) {
    const tenantId = this.store.upsertTenant(apiKey);
    const brand = ndr.brand || 'Dellivery';
    const lang = allowedLanguage(brand, ndr.customer?.preferred_language || 'en');
    this.store.inboxInsert(tenantId, ndr, source);
    let conv = this.store.createConversation({
      tenant_id: tenantId,
      awb: ndr.awb,
      ndr_id: ndr.ndr_id,
      brand,
      reason_code: ndr.reason_code,
      courier_remark: ndr.courier_remark,
      attempt_no: ndr.attempt_no,
      attempted_at: ndr.attempted_at,
      customer_name: ndr.customer?.name || '',
      phone: ndr.customer?.phone || '',
      phone_hash: hashPhone(ndr.customer?.phone || ndr.awb),
      preferred_language: ndr.customer?.preferred_language ?? null,
      language: lang,
      city: ndr.address?.city || '',
      address: ndr.address || {},
      cod_amount: ndr.cod_amount,
      items: ndr.items || [],
      status: 'queued',
      source,
    });
    this.store.inboxLink(tenantId, ndr.ndr_id, conv.id);
    this.#event(conv, 'ndr_received', { reason: ndr.reason_code, remark: ndr.courier_remark, attempt_no: ndr.attempt_no, via: source });
    if (!autoContact) return { conversation: conv, messages: [] };
    return this.contact(conv.id);
  }

  async contact(conversationId) {
    return this.withLock(conversationId, async () => {
      let conv = this.store.getConversation(conversationId);
      if (conv.status !== 'queued') return { conversation: conv, messages: [] };
      if (this.store.isOptedOut(this.#optKey(conv))) {
        conv = this.store.updateConversation(conv.id, { status: 'opted_out', outcome: 'opt_out' });
        this.#event(conv, 'suppressed_opted_out', {});
        return { conversation: conv, messages: [] };
      }
      const text = render(this.#openerKey(conv), conv.language, this.#ctx(conv));
      const out = this.#send(conv, 'bot', text);
      conv = this.store.updateConversation(conv.id, { status: 'awaiting_reply', contacted_at: new Date().toISOString() });
      this.#event(conv, 'contacted', { channel: 'web_chat', language: conv.language });
      return { conversation: conv, messages: out ? [out] : [] };
    });
  }

  #openerKey(conv) {
    return {
      CUSTOMER_NOT_REACHABLE: 'opener_not_reachable',
      FUTURE_DELIVERY_REQUESTED: 'opener_future',
      ADDRESS_ISSUE: 'opener_address',
      COD_NOT_READY: 'opener_cod',
      CUSTOMER_REFUSED: 'opener_refused',
    }[conv.reason_code] || 'opener_not_reachable';
  }

  #ctx(conv, extra = {}) {
    const cfg = brandConfig(conv.brand);
    return {
      name: (conv.customer_name || '').split(' ')[0],
      brand: conv.brand,
      tone: cfg.tone,
      item: conv.items?.[0]?.name || 'your order',
      amount: conv.cod_amount,
      problem: ADDRESS_PROBLEM[conv.courier_remark] || ADDRESS_PROBLEM.default,
      ops: cfg.ops_contact || this.settings.opsContact,
      ask: askLine(conv.reason_code),
      ...extra,
    };
  }

  // ---------------- inbound ----------------

  async handleInbound(conversationId, text) {
    return this.withLock(conversationId, async () => {
      let conv = this.store.getConversation(conversationId);
      if (!conv) throw Object.assign(new Error('conversation not found'), { status: 404 });
      text = String(text ?? '').slice(0, 2000);
      this.store.addMessage(conv.id, 'in', 'customer', text);
      this.#event(conv, 'message_in', { chars: text.length });

      if (conv.status === 'opted_out') {
        this.#event(conv, 'inbound_after_opt_out', {});
        return { conversation: conv, messages: [] };
      }
      const lang = detectLanguage(text);
      if (lang && lang !== conv.language) conv = this.store.updateConversation(conv.id, { language: allowedLanguage(conv.brand, lang) });

      if (conv.mode === 'human') {
        this.store.updateConversation(conv.id, { needs_ops: 1 });
        return { conversation: this.store.getConversation(conv.id), messages: [] };
      }

      const replies = [];
      try {
        await this.#decide(conv, text, replies);
      } catch (err) {
        log('error', 'agent decide failed', { conv: conv.id, error: String(err?.stack || err) });
        conv = this.store.getConversation(conv.id);
        replies.push(this.#send(conv, 'bot', render('handoff', conv.language, this.#ctx(conv))));
        this.store.updateConversation(conv.id, { status: 'handed_to_ops', needs_ops: 1 });
        this.#event(conv, 'handed_to_ops', { reason: 'internal_error' });
      }
      return { conversation: this.store.getConversation(conv.id), messages: replies.filter(Boolean) };
    });
  }

  async #decide(conv, text, replies) {
    const L = () => this.store.getConversation(conv.id).language;
    const reply = (key, extra) => {
      const c = this.store.getConversation(conv.id);
      replies.push(this.#send(c, 'bot', render(key, c.language, this.#ctx(c, extra))));
    };
    const first = classify(text);
    this.#event(conv, 'intent_detected', { intent: first.intent, engine: 'rules', language: L() });

    // 1. Opt-out always wins (legal).
    if (first.intent === 'opt_out') return this.#optOut(conv, replies);
    // 2. Abuse: close politely, no write-back.
    if (first.intent === 'abuse') {
      reply('abuse_close');
      this.store.updateConversation(conv.id, { status: 'closed', outcome: 'closed_abuse', needs_ops: 1, pending: null, resolved_at: new Date().toISOString() });
      this.#event(conv, 'closed', { reason: 'abuse' });
      return;
    }
    // 3. Already finished conversations.
    if (TERMINAL.has(conv.status)) {
      if (conv.status === 'resolved') {
        const last = this.store.messages(conv.id).filter((m) => m.sender === 'bot').pop();
        const alreadyNotified = last && last.text === render('already_done', conv.language, this.#ctx(conv));
        if (first.intent !== 'unknown' && first.intent !== 'off_topic') this.store.updateConversation(conv.id, { needs_ops: 1 });
        if (!alreadyNotified && !isYes(text)) reply('already_done');
      } else {
        this.store.updateConversation(conv.id, { needs_ops: 1 });
      }
      return;
    }

    const pending = conv.pending;

    // 4. Awaiting confirmation of a proposed action.
    if (conv.status === 'awaiting_confirmation' && pending) {
      if (pending.action === 'reattempt' && first.intent !== 'off_topic' && !['rto', 'prepaid', 'no_promise'].includes(first.intent)) {
        const day = parseDay(text);
        const slot = parseSlot(text);
        if (day || slot) {
          // "yes, but evening instead" changes the proposal; repeating the same values confirms it.
          const newDate = day ? resolveDate(day, this.now()).date : pending.date;
          const changed = (day && newDate !== pending.date) || (slot && slot !== pending.slot);
          if (changed) return this.#proposeReattempt(conv, { day: day || pending.day, slot: slot || pending.slot }, replies);
          return this.#commit(conv, pending, replies);
        }
      }
      if (pending.action === 'address') {
        const pin = extractPincode(text);
        if ((pin && pin !== pending.address?.pincode) || (first.intent === 'address' && !isYes(text))) {
          return this.#proposeAddress(conv, this.#mergeAddress(pending.address, text), replies, pending.rejected);
        }
      }
      if (isYes(text)) return this.#commit(conv, pending, replies);
      if (isNo(text)) {
        if (pending.action === 'rto') {
          this.store.updateConversation(conv.id, { status: 'awaiting_details', pending: { action: 'reattempt' } });
          return reply('ask_day_slot');
        }
        this.store.updateConversation(conv.id, { status: 'awaiting_details', pending: { ...pending, date: null } });
        return reply('what_to_change');
      }
    }

    // 5. Collecting missing details for a partially specified action.
    if (conv.status === 'awaiting_details' && pending) {
      if (pending.action === 'reattempt') {
        const day = parseDay(text);
        const slot = parseSlot(text);
        if ((day || slot) && first.intent !== 'off_topic' && !['rto', 'prepaid', 'no_promise', 'address'].includes(first.intent)) {
          return this.#proposeReattempt(conv, { day: day || pending.day, slot: slot || pending.slot }, replies);
        }
      }
      if (pending.action === 'address' && !['rto', 'prepaid', 'no_promise'].includes(first.intent)) {
        const merged = this.#mergeAddress(pending.address, text);
        if (JSON.stringify(merged) !== JSON.stringify(pending.address || {})) {
          return this.#proposeAddress(conv, merged, replies, pending.rejected);
        }
      }
    }

    // 6. Fresh classification (with optional LLM fallback for unknowns).
    let cls = first;
    // Bare yes / no to the opener's question.
    if (cls.intent === 'unknown' && isYes(text) && !pending) {
      if (conv.reason_code === 'COD_NOT_READY') return this.#commit(conv, { action: 'prepaid' }, replies);
      if (conv.reason_code === 'ADDRESS_ISSUE') {
        this.store.updateConversation(conv.id, { status: 'awaiting_details', pending: { action: 'address', address: {} } });
        return reply('ask_address_missing', { missing: ['line1', 'landmark', 'pincode'] });
      }
      cls = { intent: 'want_delivery' };
    }
    if (cls.intent === 'unknown' && isNo(text) && !pending) {
      if (conv.reason_code === 'CUSTOMER_REFUSED') cls = { intent: 'rto' };
      else if (conv.reason_code === 'COD_NOT_READY') cls = { intent: 'want_delivery' };
    }
    if (cls.intent === 'unknown') {
      const llm = await this.llm(text, { names: [conv.customer_name], addressParts: [conv.address?.line1] });
      if (llm) {
        if (llm.usage) this.store.addLlmUsage(conv.id, { ...llm.usage, costInr: costInr(llm.usage) });
        this.#event(conv, 'intent_detected', { intent: llm.intent, engine: 'llm', masked_prompt: llm.maskedPrompt });
        if (llm.intent === 'opt_out') return this.#optOut(conv, replies);
        if (llm.intent === 'abuse') return this.#decide({ ...conv }, 'idiot', replies); // reuse abuse path
        if (llm.intent === 'address') cls = { intent: 'address', address: parseAddress(text) };
        else cls = { intent: llm.intent, day: llm.day, slot: llm.slot };
      }
    }

    switch (cls.intent) {
      case 'no_promise':
        this.#event(conv, 'promise_declined', {});
        return reply('no_promise');
      case 'rto':
        if (!this.#allowed(conv, 'rto')) return this.#handoff(conv, replies, 'action_not_allowed');
        this.store.updateConversation(conv.id, { status: 'awaiting_confirmation', pending: { action: 'rto', reason: text.slice(0, 120) } });
        return reply('confirm_rto');
      case 'prepaid':
        if (!this.#allowed(conv, 'prepaid')) return this.#handoff(conv, replies, 'action_not_allowed');
        this.store.updateConversation(conv.id, { status: 'awaiting_confirmation', pending: { action: 'prepaid' } });
        return reply('confirm_prepaid');
      case 'address':
        return this.#proposeAddress(conv, this.#mergeAddress(pending?.action === 'address' ? pending.address : {}, text, true), replies, pending?.rejected);
      case 'reattempt':
        return this.#proposeReattempt(conv, { day: cls.day, slot: cls.slot }, replies);
      case 'want_delivery':
        this.store.updateConversation(conv.id, { status: 'awaiting_details', pending: { action: 'reattempt' } });
        return reply('ask_day_slot');
      default: {
        const redirects = conv.redirects + 1;
        this.store.updateConversation(conv.id, { redirects });
        this.#event(conv, 'redirected', { count: redirects });
        if (redirects > this.settings.maxRedirects) return this.#handoff(conv, replies, 'too_many_redirects');
        return reply('redirect');
      }
    }
  }

  // Opt-out scope: 'shipment' (default; matches the TMS opt-out endpoint and the sandbox,
  // which reuses one phone number for every test NDR) or 'phone' (production: never
  // message this number again, across shipments).
  #optKey(conv) {
    return config.optOutScope === 'phone' ? `phone:${conv.phone_hash}` : `awb:${conv.tenant_id}:${conv.awb}`;
  }

  #allowed(conv, action) {
    return brandConfig(conv.brand).allowed_actions.includes(action);
  }

  // ---------------- proposals ----------------

  async #proposeReattempt(conv, { day, slot }, replies) {
    const c = this.store.getConversation(conv.id);
    const send = (key, extra) => replies.push(this.#send(c, 'bot', render(key, c.language, this.#ctx(c, extra))));
    if (!this.#allowed(c, 'reattempt')) return this.#handoff(c, replies, 'action_not_allowed');
    let date = null;
    let adjusted = null;
    if (day) {
      const r = resolveDate(day, this.now());
      if (!r.valid) {
        this.store.updateConversation(c.id, { status: 'awaiting_details', pending: { action: 'reattempt', slot } });
        this.#event(c, 'date_rejected', { reason: r.reason });
        if (r.reason === 'too_far') return send('date_too_far', { latest: r.latest });
        return send('ask_day_slot');
      }
      date = r.date;
      adjusted = r.adjusted;
    }
    if (!date && !slot) {
      this.store.updateConversation(c.id, { status: 'awaiting_details', pending: { action: 'reattempt' } });
      return send('ask_day_slot');
    }
    if (date && !slot) {
      this.store.updateConversation(c.id, { status: 'awaiting_details', pending: { action: 'reattempt', day, date } });
      return send('ask_slot', { date });
    }
    if (!date && slot) {
      this.store.updateConversation(c.id, { status: 'awaiting_details', pending: { action: 'reattempt', slot } });
      return send('ask_day', { slot });
    }
    this.store.updateConversation(c.id, { status: 'awaiting_confirmation', pending: { action: 'reattempt', day, date, slot, adjusted } });
    const note = adjusted === 'sunday' ? render('sunday_note', c.language) : '';
    return send('confirm_reattempt', { date, slot, note });
  }

  #mergeAddress(base = {}, text, fresh = false) {
    const commas = (String(text).match(/,/g) || []).length;
    const parsed = parseAddress(text);
    if (fresh || commas >= 2) {
      return {
        line1: parsed.line1 || base.line1 || null,
        landmark: parsed.landmark || base.landmark || null,
        pincode: parsed.pincode || base.pincode || null,
      };
    }
    // Short follow-up: e.g. "Sorry, 411021 hai" or "near SBI ATM".
    const out = { ...base };
    const pin = extractPincode(text);
    if (pin) out.pincode = pin;
    if (parsed.landmark) out.landmark = parsed.landmark;
    else if (!pin && base.line1 && !base.landmark && String(text).trim().length > 2) out.landmark = String(text).trim().replace(/[.।]$/, '');
    else if (!pin && !base.line1 && String(text).trim().length > 3) out.line1 = String(text).trim();
    return out;
  }

  async #proposeAddress(conv, addr, replies, rejected = []) {
    const c = this.store.getConversation(conv.id);
    const send = (key, extra) => replies.push(this.#send(c, 'bot', render(key, c.language, this.#ctx(c, extra))));
    if (!this.#allowed(c, 'address')) return this.#handoff(c, replies, 'action_not_allowed');
    const cfg = brandConfig(c.brand);
    rejected = [...(rejected || [])];

    if (addr.pincode && !isValidPincodeFormat(addr.pincode)) {
      rejected.push(addr.pincode);
      this.#event(c, 'pincode_rejected', { pincode: addr.pincode, reason: 'format' });
      this.store.updateConversation(c.id, { status: 'awaiting_details', pending: { action: 'address', address: { ...addr, pincode: null }, rejected } });
      return send('pincode_invalid', { pincode: addr.pincode });
    }
    const missing = [];
    if (!addr.line1) missing.push('line1');
    if (!addr.landmark && cfg.require_landmark) missing.push('landmark');
    if (!addr.pincode) missing.push('pincode');
    if (missing.length) {
      this.store.updateConversation(c.id, { status: 'awaiting_details', pending: { action: 'address', address: addr, rejected } });
      return send('ask_address_missing', { missing });
    }
    // Serviceability check before writing (Karan: "use the pincode endpoint").
    const svc = await this.#pincode(c, addr.pincode);
    if (svc && svc.valid === false) {
      rejected.push(addr.pincode);
      this.#event(c, 'pincode_rejected', { pincode: addr.pincode, reason: 'invalid' });
      this.store.updateConversation(c.id, { status: 'awaiting_details', pending: { action: 'address', address: { ...addr, pincode: null }, rejected } });
      return send('pincode_invalid', { pincode: addr.pincode });
    }
    if (svc && svc.serviceable === false) {
      rejected.push(addr.pincode);
      this.#event(c, 'pincode_rejected', { pincode: addr.pincode, reason: 'not_serviceable' });
      this.store.updateConversation(c.id, { status: 'awaiting_details', pending: { action: 'address', address: { ...addr, pincode: null }, rejected } });
      return send('pincode_unserviceable', { pincode: addr.pincode });
    }
    this.store.updateConversation(c.id, { status: 'awaiting_confirmation', pending: { action: 'address', address: addr, rejected } });
    return send('confirm_address', { ...addr, city: c.city });
  }

  async #pincode(conv, pin) {
    const key = `${conv.tenant_id}:${pin}`;
    if (this.pinCache.has(key)) return this.pinCache.get(key);
    const r = await this.tmsFor(conv).checkPincode(pin);
    this.#event(conv, 'pincode_checked', { pincode: pin, ok: r.ok, result: r.data || r.error });
    if (!r.ok) return null; // TMS down: the address write itself validates the pincode.
    this.pinCache.set(key, r.data);
    return r.data;
  }

  // ---------------- commits / write-backs ----------------

  async #commit(conv, pending, replies, { by = 'bot' } = {}) {
    const c = this.store.getConversation(conv.id);
    const send = (key, extra) => replies.push(this.#send(c, by === 'bot' ? 'bot' : 'ops', render(key, c.language, this.#ctx(c, extra))));
    const tms = this.tmsFor(c);
    const done = (outcome, detail, key, extra) => {
      this.store.updateConversation(c.id, { status: 'resolved', outcome, outcomeDetail: detail, pending: null, resolved_at: new Date().toISOString() });
      this.#event(c, 'resolved', { outcome, ...detail });
      send(key, extra);
    };

    if (pending.action === 'reattempt') {
      if (!pending.date || !pending.slot) return this.#proposeReattempt(c, pending, replies);
      if (daysBetween(istToday(this.now()), pending.date) < 0) return this.#proposeReattempt(c, { slot: pending.slot }, replies);
      const payload = { date: pending.date, slot: pending.slot, note: 'Customer confirmed via NDR Rescue chat' };
      const key = idempotencyKey(c.ndr_id, by === 'bot' ? 'reattempt' : 'reattempt-ops', { date: payload.date, slot: payload.slot });
      // Never double-book: the bot books at most one re-attempt per shipment.
      const prior = this.store.succeededWrites(c.tenant_id, c.awb, 'reattempt');
      if (by === 'bot' && prior.length && !prior.some((w) => w.idempotency_key === key)) {
        this.#event(c, 'double_booking_prevented', { existing: prior.map((w) => w.idempotency_key) });
        return this.#handoff(c, replies, 'reschedule_change_needs_ops');
      }
      const r = await this.#write(c, 'reattempt', key, payload, () => tms.reattempt(c.awb, payload, key), (s) => s?.next_attempt?.date === payload.date && s?.next_attempt?.slot === payload.slot);
      if (r.ok) return done('reattempt_scheduled', { date: payload.date, slot: payload.slot }, 'done_reattempt', { date: payload.date, slot: payload.slot });
      if (r.definitive) {
        this.store.updateConversation(c.id, { status: 'awaiting_details', pending: { action: 'reattempt', slot: pending.slot } });
        return send('ask_day_slot');
      }
      return this.#pendingWrite(c, replies);
    }

    if (pending.action === 'address') {
      const a = pending.address;
      const payload = { line1: a.line1, landmark: a.landmark, city: c.city, pincode: a.pincode };
      const key = idempotencyKey(c.ndr_id, 'address', payload);
      const r = await this.#write(c, 'address', key, payload, () => tms.updateAddress(c.awb, payload, key), (s) => s?.address?.pincode === payload.pincode && s?.address?.line1 === payload.line1);
      if (r.ok) return done('address_updated', payload, 'done_address');
      if (r.definitive) {
        const rejected = [...(pending.rejected || []), a.pincode];
        this.store.updateConversation(c.id, { status: 'awaiting_details', pending: { action: 'address', address: { ...a, pincode: null }, rejected } });
        return send(r.error?.code === 'NOT_SERVICEABLE' ? 'pincode_unserviceable' : 'pincode_invalid', { pincode: a.pincode });
      }
      return this.#pendingWrite(c, replies);
    }

    if (pending.action === 'prepaid') {
      if (!this.#allowed(c, 'prepaid')) return this.#handoff(c, replies, 'action_not_allowed');
      const key = idempotencyKey(c.ndr_id, 'payment-mode', { mode: 'prepaid' });
      const r = await this.#write(c, 'prepaid', key, { mode: 'prepaid' }, () => tms.setPaymentMode(c.awb, 'prepaid', key), (s) => /PREPAID/i.test(s?.payment_mode || ''));
      if (r.ok) {
        const link = r.data?.payment_link || `https://pay.dellivery.example/${c.awb}`;
        return done('prepaid', { payment_link: link }, 'done_prepaid', { link });
      }
      if (r.definitive) return this.#handoff(c, replies, `prepaid_rejected:${r.error?.code}`);
      return this.#pendingWrite(c, replies);
    }

    if (pending.action === 'rto') {
      const payload = { reason: `Customer requested return via chat: ${String(pending.reason || '').slice(0, 80)}` };
      const key = idempotencyKey(c.ndr_id, 'rto', {});
      const r = await this.#write(c, 'rto', key, payload, () => tms.rto(c.awb, payload.reason, key), (s) => /RTO/i.test(s?.status || ''));
      if (r.ok) return done('rto', {}, 'done_rto');
      if (r.definitive) return this.#handoff(c, replies, `rto_rejected:${r.error?.code}`);
      return this.#pendingWrite(c, replies);
    }
  }

  /**
   * Perform one idempotent TMS write and record it.
   * If retries are exhausted (ambiguous), read the shipment back to see whether the
   * write actually landed (the TMS sometimes loses the response to a successful write).
   */
  async #write(conv, action, key, payload, call, verify) {
    const tenantId = conv.tenant_id;
    const existing = this.store.getWrite(tenantId, key);
    if (existing?.status === 'succeeded') {
      this.#event(conv, 'tms_write_deduplicated', { action, idempotency_key: key });
      return { ok: true, data: existing.response, deduped: true };
    }
    this.store.upsertWrite({ key, tenantId, conversationId: conv.id, awb: conv.awb, action, payload, status: 'pending', attempts: 0 });
    this.#event(conv, 'tms_write_attempt', { action, idempotency_key: key, payload });
    const r = await call();
    if (r.ok) {
      this.store.upsertWrite({ key, tenantId, conversationId: conv.id, awb: conv.awb, action, payload, status: 'succeeded', attempts: r.attempts, response: r.data });
      this.#event(conv, 'tms_write_succeeded', { action, idempotency_key: key, attempts: r.attempts, tms_status: r.data?.status });
      return { ok: true, data: r.data };
    }
    if (r.definitive) {
      this.store.upsertWrite({ key, tenantId, conversationId: conv.id, awb: conv.awb, action, payload, status: 'failed', attempts: r.attempts, response: r.error });
      this.#event(conv, 'tms_write_rejected', { action, idempotency_key: key, status: r.status, error: r.error });
      return { ok: false, definitive: true, error: r.error };
    }
    this.#event(conv, 'tms_write_ambiguous', { action, idempotency_key: key, attempts: r.attempts, last_status: r.status, error: r.error });
    const s = await this.tmsFor(conv).getShipment(conv.awb);
    if (s.ok && verify(s.data)) {
      this.store.upsertWrite({ key, tenantId, conversationId: conv.id, awb: conv.awb, action, payload, status: 'succeeded', attempts: r.attempts, response: s.data });
      this.#event(conv, 'tms_write_verified', { action, idempotency_key: key });
      return { ok: true, data: s.data };
    }
    this.store.upsertWrite({ key, tenantId, conversationId: conv.id, awb: conv.awb, action, payload, status: 'unknown', attempts: r.attempts, response: r.error });
    return { ok: false, ambiguous: true };
  }

  #pendingWrite(conv, replies) {
    const c = this.store.getConversation(conv.id);
    replies.push(this.#send(c, 'bot', render('write_pending', c.language, this.#ctx(c))));
    this.store.updateConversation(c.id, { status: 'handed_to_ops', needs_ops: 1, outcome: 'write_pending' });
    this.#event(c, 'handed_to_ops', { reason: 'tms_unavailable_reconciler_will_retry' });
  }

  async #optOut(conv, replies) {
    const c = this.store.getConversation(conv.id);
    this.store.addOptOut(this.#optKey(c));
    const key = idempotencyKey(c.ndr_id, 'opt-out', {});
    // Confirm once, before marking opted-out (after that nothing may be sent).
    replies.push(this.#send(c, 'bot', render('opt_out_done', c.language, this.#ctx(c))));
    this.store.updateConversation(c.id, { status: 'opted_out', outcome: 'opt_out', pending: null, resolved_at: new Date().toISOString() });
    this.#event(c, 'opted_out', {});
    await this.#write(c, 'opt_out', key, {}, () => this.tmsFor(c).optOut(c.awb, key), (s) => s?.opted_out === true);
  }

  #handoff(conv, replies, reason) {
    const c = this.store.getConversation(conv.id);
    replies.push(this.#send(c, 'bot', render('handoff', c.language, this.#ctx(c))));
    this.store.updateConversation(c.id, { status: 'handed_to_ops', needs_ops: 1 });
    this.#event(c, 'handed_to_ops', { reason });
  }

  // ---------------- outbound ----------------

  #send(conv, sender, text) {
    if (conv.status === 'opted_out' && sender === 'bot') {
      this.#event(conv, 'outbound_blocked', { reason: 'opted_out' });
      return null;
    }
    const g = checkOutbound(text);
    if (!g.ok) {
      this.#event(conv, 'outbound_blocked', { reason: 'promise_guard', detail: g.reasons });
      if (sender === 'bot') text = render('handoff', conv.language, this.#ctx(conv));
      else return null;
    }
    this.store.addMessage(conv.id, 'out', sender, text);
    return text;
  }

  #event(conv, type, detail) {
    this.store.addEvent({ conversationId: conv.id, tenantId: conv.tenant_id, awb: conv.awb, type, detail });
  }

  // ---------------- scheduler: reminders, hand-off, reconciliation ----------------

  async tick(at = new Date()) {
    const now = at.getTime();
    for (const conv of this.store.conversationsDueForReminder()) {
      const lastOut = Date.parse(conv.last_outbound_at || conv.contacted_at || conv.created_at);
      const lastIn = conv.last_inbound_at ? Date.parse(conv.last_inbound_at) : 0;
      if (lastIn > lastOut) continue;
      const waited = now - lastOut;
      await this.withLock(conv.id, async () => {
        const c = this.store.getConversation(conv.id);
        if (c.mode !== 'bot' || !['awaiting_reply', 'awaiting_confirmation', 'awaiting_details'].includes(c.status)) return;
        if (c.reminders_sent === 0 && waited >= this.settings.reminderAfterMs) {
          if (this.store.isOptedOut(this.#optKey(c))) return;
          this.#send(c, 'bot', render('reminder', c.language, this.#ctx(c)));
          this.store.updateConversation(c.id, { reminders_sent: 1 });
          this.#event(c, 'reminder_sent', {});
        } else if (c.reminders_sent >= 1 && waited >= this.settings.handoffAfterReminderMs) {
          this.store.updateConversation(c.id, { status: 'handed_to_ops', needs_ops: 1, outcome: c.last_inbound_at ? 'stalled' : 'no_reply' });
          this.#event(c, 'handed_to_ops', { reason: c.last_inbound_at ? 'stalled_after_reminder' : 'no_reply_after_reminder' });
        }
      });
    }
    await this.reconcile();
  }

  // Retry writes whose outcome is unknown, with the SAME idempotency key.
  async reconcile() {
    const rows = this.store.raw().prepare(`SELECT * FROM writes WHERE status = 'unknown' AND updated_at > ?`).all(new Date(Date.now() - 86_400_000).toISOString());
    for (const w of rows) {
      const conv = this.store.getConversation(w.conversation_id);
      if (!conv) continue;
      const tms = this.tmsFor(conv);
      const p = JSON.parse(w.payload_json || '{}');
      const call = {
        reattempt: () => tms.reattempt(w.awb, p, w.idempotency_key),
        address: () => tms.updateAddress(w.awb, p, w.idempotency_key),
        prepaid: () => tms.setPaymentMode(w.awb, 'prepaid', w.idempotency_key),
        rto: () => tms.rto(w.awb, p.reason, w.idempotency_key),
        opt_out: () => tms.optOut(w.awb, w.idempotency_key),
      }[w.action];
      if (!call) continue;
      const r = await call();
      await this.withLock(conv.id, async () => {
        const c = this.store.getConversation(conv.id);
        if (r.ok) {
          this.store.upsertWrite({ key: w.idempotency_key, tenantId: w.tenant_id, conversationId: c.id, awb: c.awb, action: w.action, payload: p, status: 'succeeded', attempts: r.attempts, response: r.data });
          this.#event(c, 'tms_write_reconciled', { action: w.action, idempotency_key: w.idempotency_key });
          if (w.action === 'opt_out' || c.outcome !== 'write_pending') return;
          const map = { reattempt: ['reattempt_scheduled', 'done_reattempt', { date: p.date, slot: p.slot }], address: ['address_updated', 'done_address', {}], prepaid: ['prepaid', 'done_prepaid', { link: r.data?.payment_link || `https://pay.dellivery.example/${c.awb}` }], rto: ['rto', 'done_rto', {}] }[w.action];
          this.store.updateConversation(c.id, { status: 'resolved', outcome: map[0], outcomeDetail: p, needs_ops: 0, resolved_at: new Date().toISOString() });
          this.#event(c, 'resolved', { outcome: map[0], via: 'reconciler' });
          this.#send(this.store.getConversation(c.id), 'bot', render(map[1], c.language, this.#ctx(c, map[2])));
        } else if (r.definitive) {
          this.store.upsertWrite({ key: w.idempotency_key, tenantId: w.tenant_id, conversationId: c.id, awb: c.awb, action: w.action, payload: p, status: 'failed', attempts: r.attempts, response: r.error });
          this.#event(c, 'tms_write_rejected', { action: w.action, error: r.error, via: 'reconciler' });
        }
      });
    }
  }

  // ---------------- human takeover & ops actions ----------------

  async takeover(id, who = 'ops') {
    return this.withLock(id, async () => {
      const c = this.store.updateConversation(id, { mode: 'human' });
      this.#event(c, 'human_takeover', { by: who });
      return c;
    });
  }

  async release(id, who = 'ops') {
    return this.withLock(id, async () => {
      const c = this.store.updateConversation(id, { mode: 'bot', needs_ops: 0 });
      this.#event(c, 'released_to_bot', { by: who });
      return c;
    });
  }

  async opsSend(id, text, { force = false, who = 'ops' } = {}) {
    return this.withLock(id, async () => {
      const c = this.store.getConversation(id);
      if (c.status === 'opted_out') return { ok: false, error: 'Customer opted out. Messaging is blocked.' };
      const g = checkOutbound(text);
      if (!g.ok && !force) return { ok: false, error: 'Message looks like a refund/discount/free-delivery promise. Brands do not allow this.', reasons: g.reasons };
      this.store.addMessage(id, 'out', 'ops', text);
      this.#event(c, 'ops_message', { by: who, forced: !g.ok });
      return { ok: true };
    });
  }

  // Ops can perform a write-back directly (e.g. after a phone call).
  async opsAction(id, action, data = {}, who = 'ops') {
    return this.withLock(id, async () => {
      const c = this.store.getConversation(id);
      if (c.status === 'opted_out' && action !== 'rto') return { ok: false, error: 'opted out' };
      const replies = [];
      let pending;
      if (action === 'reattempt') {
        const r = resolveDate(data.date ? { dayOffset: daysBetween(istToday(this.now()), data.date) } : { dayOffset: 1 }, this.now());
        if (!r.valid || !['morning', 'afternoon', 'evening'].includes(data.slot)) return { ok: false, error: 'Pick a date today..+3 days (no Sunday) and a valid slot.' };
        pending = { action: 'reattempt', date: r.date, slot: data.slot };
      } else if (action === 'address') {
        if (!isValidPincodeFormat(data.pincode) || !data.line1) return { ok: false, error: 'line1 and a 6-digit pincode are required' };
        pending = { action: 'address', address: { line1: data.line1, landmark: data.landmark || '', pincode: data.pincode } };
      } else if (action === 'prepaid' || action === 'rto') {
        pending = { action, reason: data.reason || 'ops' };
      } else {
        return { ok: false, error: 'unknown action' };
      }
      this.#event(c, 'ops_action', { by: who, action, data });
      await this.#commit(c, pending, replies, { by: 'ops' });
      return { ok: true, conversation: this.store.getConversation(id), messages: replies.filter(Boolean) };
    });
  }
}
