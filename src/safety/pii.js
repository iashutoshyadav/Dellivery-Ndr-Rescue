import crypto from 'node:crypto';

// PII masking. Used for (a) anything sent to a third-party LLM and (b) all logs.
// Legal brief: no customer phone numbers or addresses in third-party AI logs.

const PHONE = /(?:\+?91[\s-]?)?(?<!\d)[6-9]\d{9}(?!\d)/g;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
const LONG_NUMBER = /(?<!\d)\d{3,}(?!\d)/g; // house numbers, pincodes, flat numbers
const UPI = /[\w.-]+@(?:ok\w+|ybl|paytm|upi|ibl|axl|apl)\b/gi;

export function maskPhone(phone) {
  if (!phone) return '';
  const s = String(phone);
  return s.length >= 4 ? `${'x'.repeat(Math.max(0, s.length - 4))}${s.slice(-4)}` : 'xxxx';
}

export function hashPhone(phone) {
  return crypto.createHash('sha256').update(String(phone || '')).digest('hex').slice(0, 24);
}

// For logs: hide phones, e-mails, UPI ids.
export function maskForLog(text) {
  if (text == null) return text;
  return String(text).replace(UPI, '<UPI>').replace(EMAIL, '<EMAIL>').replace(PHONE, '<PHONE>');
}

// For LLM prompts: additionally hide every number of 3+ digits (house/flat numbers,
// pincodes) and any known personal tokens (customer name, address line).
export function maskForLlm(text, { names = [], addressParts = [] } = {}) {
  let out = maskForLog(text);
  for (const n of names.filter(Boolean)) {
    for (const part of String(n).split(/\s+/).filter((p) => p.length > 2)) {
      out = out.replace(new RegExp(escapeRe(part), 'gi'), '<NAME>');
    }
  }
  for (const a of addressParts.filter(Boolean)) {
    out = out.replace(new RegExp(escapeRe(String(a)), 'gi'), '<ADDRESS>');
  }
  return out.replace(LONG_NUMBER, '<NUM>');
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function log(level, msg, extra) {
  const line = { t: new Date().toISOString(), level, msg: maskForLog(msg) };
  if (extra !== undefined) line.extra = JSON.parse(maskForLog(JSON.stringify(extra)));
  // eslint-disable-next-line no-console
  console.log(JSON.stringify(line));
}
