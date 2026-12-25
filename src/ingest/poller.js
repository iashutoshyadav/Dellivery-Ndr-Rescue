import { config } from '../config.js';
import { log } from '../safety/pii.js';

/**
 * NDR ingestion. The kick-off call says the webhook drops events, so we poll the
 * paginated feed and use the webhook only as a fast path. Both paths dedupe on
 * (tenant, ndr_id) through the ndr_inbox table.
 *
 * NDRs whose failed attempt is within the auto-contact window are contacted
 * immediately; older ones are queued for the ops desk to release in bulk.
 */
export class Ingestor {
  constructor({ agent, store, tmsFactory, apiKey }) {
    this.agent = agent;
    this.store = store;
    this.tmsFactory = tmsFactory;
    this.apiKey = apiKey;
    this.running = false;
    this.lastRun = null;
  }

  isFresh(ndr) {
    const t = Date.parse(ndr.attempted_at || '');
    return Number.isFinite(t) && Date.now() - t <= config.autoContactWindowMinutes * 60_000;
  }

  async ingest(ndr, via) {
    const tenantId = this.store.upsertTenant(this.apiKey);
    if (!this.store.inboxInsert(tenantId, ndr, via)) return { duplicate: true };
    this.store.addEvent({ tenantId, awb: ndr.awb, type: 'ndr_ingested', detail: { via, ndr_id: ndr.ndr_id, reason: ndr.reason_code } });
    if (this.isFresh(ndr) || via === 'webhook' || via === 'demo') {
      const r = await this.agent.startConversation({ ndr, apiKey: this.apiKey, source: via });
      return { started: r.conversation.id };
    }
    return { queued: true };
  }

  async pollOnce() {
    if (!this.apiKey || this.running) return null;
    this.running = true;
    const stats = { seen: 0, new: 0, started: 0 };
    try {
      const tms = this.tmsFactory(this.apiKey);
      for await (const ndr of tms.iterateNdr({ status: 'open', perPage: 50 })) {
        stats.seen++;
        const r = await this.ingest(ndr, 'poller');
        if (!r.duplicate) stats.new++;
        if (r.started) stats.started++;
      }
      this.lastRun = { at: new Date().toISOString(), ...stats };
      log('info', 'poll complete', stats);
    } catch (err) {
      this.lastRun = { at: new Date().toISOString(), error: String(err?.message || err), ...stats };
      log('warn', 'poll failed', this.lastRun);
    } finally {
      this.running = false;
    }
    return this.lastRun;
  }

  // Ops releases queued (older) NDRs for contact.
  async contactQueued(limit = 20) {
    const tenantId = this.store.upsertTenant(this.apiKey);
    const items = this.store.inboxUncontacted(tenantId, limit);
    let started = 0;
    for (const ndr of items) {
      const tms = this.tmsFactory(this.apiKey);
      const fresh = await tms.getNdrByAwb(ndr.awb);
      if (fresh.ok && fresh.data && fresh.data.status && fresh.data.status !== 'open') continue;
      const tenant = tenantId;
      const conv = await this.agent.startConversation({ ndr, apiKey: this.apiKey, source: 'poller' });
      this.store.inboxLink(tenant, ndr.ndr_id, conv.conversation.id);
      started++;
    }
    return { started };
  }

  start() {
    if (!this.apiKey || !config.pollerEnabled) return;
    setTimeout(() => this.pollOnce(), 5_000);
    setInterval(() => this.pollOnce(), config.pollIntervalMs).unref();
  }
}
