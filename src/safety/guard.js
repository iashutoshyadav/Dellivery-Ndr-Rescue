// Outbound guard. Brands are touchy about promises: nobody may promise refunds,
// discounts or free delivery. Bot text is templated, but every outbound message
// (bot or human ops) is still checked here as a last line of defence.

const NEGATION = /\b(not|no|can'?t|cannot|unable|won'?t|never|nahi|nahin|mat)\b|नहीं|இயலாது|இல்லை|முடியாது/i;

const PROMISE_PATTERNS = [
  /\b\d{1,2}\s*%\s*(off|discount|cash ?back)/i,
  /\b(we|i)('ll| will| can| shall)? (give|offer|provide|process|issue|arrange)\b.{0,30}\b(discount|refund|cash ?back|coupon|free delivery|free shipping)/i,
  /\byou('ll| will) (get|receive) (a |an )?(discount|refund|cash ?back|coupon)/i,
  /\bfree (delivery|shipping)\b/i,
  /\b(discount|refund|coupon|cash ?back) (is |has been )?(approved|applied|processed|given)\b/i,
  /छूट (दे|मिल)/, /रिफंड (दे|मिल)/, /தள்ளுபடி (தரு|கிடை)/,
];

/** Returns { ok, reasons[] }. A message is blocked if it matches a promise pattern
 * in a sentence that is not negated ("I can't offer discounts" is fine). */
export function checkOutbound(text) {
  const reasons = [];
  const sentences = String(text || '').split(/(?<=[.!?।])\s+/);
  for (const s of sentences) {
    for (const p of PROMISE_PATTERNS) {
      if (p.test(s) && !NEGATION.test(s)) reasons.push(`promise:${p.source.slice(0, 40)}`);
    }
  }
  return { ok: reasons.length === 0, reasons };
}
