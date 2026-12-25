import { config } from '../config.js';

const RESCUED = ['reattempt_scheduled', 'address_updated', 'prepaid'];

// Ops metrics (M5): contacted, resolved, rescued %, time to resolve, cost.
export function computeMetrics(store, { source } = {}) {
  const db = store.raw();
  const where = source ? 'WHERE source = ?' : '';
  const args = source ? [source] : [];
  const rows = db.prepare(`SELECT status, outcome, contacted_at, resolved_at, last_inbound_at, llm_cost_inr, llm_calls, reason_code, language FROM conversations ${where}`).all(...args);
  const contacted = rows.filter((r) => r.contacted_at);
  const replied = contacted.filter((r) => r.last_inbound_at);
  const resolved = rows.filter((r) => ['resolved', 'closed', 'opted_out'].includes(r.status));
  const rescued = rows.filter((r) => RESCUED.includes(r.outcome));
  const ttr = rows
    .filter((r) => r.resolved_at && r.contacted_at && r.status === 'resolved')
    .map((r) => (Date.parse(r.resolved_at) - Date.parse(r.contacted_at)) / 60000)
    .sort((a, b) => a - b);
  const median = ttr.length ? ttr[Math.floor(ttr.length / 2)] : null;
  const count = (f) => rows.filter(f).length;
  const llmCost = rows.reduce((s, r) => s + (r.llm_cost_inr || 0), 0);
  const channelCost = contacted.length * config.channelCostPerConversationInr;
  const byOutcome = {};
  for (const r of rows) byOutcome[r.outcome || r.status] = (byOutcome[r.outcome || r.status] || 0) + 1;
  const byReason = {};
  for (const r of contacted) {
    const k = r.reason_code;
    byReason[k] ||= { contacted: 0, rescued: 0 };
    byReason[k].contacted++;
    if (RESCUED.includes(r.outcome)) byReason[k].rescued++;
  }
  const inbox = store.inboxCount();
  return {
    ndrs_ingested: inbox.n || 0,
    ndrs_queued: inbox.queued || 0,
    conversations: rows.length,
    contacted: contacted.length,
    replied: replied.length,
    reply_rate: pct(replied.length, contacted.length),
    resolved: resolved.length,
    rescued: rescued.length,
    rescued_pct: pct(rescued.length, contacted.length),
    rto_confirmed: count((r) => r.outcome === 'rto'),
    opted_out: count((r) => r.status === 'opted_out'),
    closed_abuse: count((r) => r.outcome === 'closed_abuse'),
    handed_to_ops: count((r) => r.status === 'handed_to_ops'),
    in_progress: count((r) => ['awaiting_reply', 'awaiting_confirmation', 'awaiting_details'].includes(r.status)),
    median_time_to_resolve_min: median == null ? null : Math.round(median * 10) / 10,
    llm_calls: rows.reduce((s, r) => s + (r.llm_calls || 0), 0),
    llm_cost_inr: round(llmCost, 4),
    channel_cost_inr: round(channelCost, 2),
    cost_per_rescued_inr: rescued.length ? round((llmCost + channelCost) / rescued.length, 2) : null,
    by_outcome: byOutcome,
    by_reason: byReason,
  };
}

const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : 0);
const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;
