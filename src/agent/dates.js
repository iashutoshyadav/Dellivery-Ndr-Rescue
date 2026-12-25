// Date helpers. All business dates are in IST (Asia/Kolkata).
// Rules from the brief: re-attempt from today up to 3 days ahead, never Sunday,
// slots morning | afternoon | evening.

export const SLOTS = ['morning', 'afternoon', 'evening'];
export const MAX_DAYS_AHEAD = 3;

// Returns {y, m, d, weekday(0=Sun)} for the IST calendar day of the given instant.
export function istParts(date = new Date()) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' });
  const parts = Object.fromEntries(f.formatToParts(date).map((p) => [p.type, p.value]));
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return { y: +parts.year, m: +parts.month, d: +parts.day, weekday: wd };
}

export function istToday(now = new Date()) {
  const p = istParts(now);
  return isoDate(p.y, p.m, p.d);
}

export function isoDate(y, m, d) {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return isoDate(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

export function weekdayOf(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function daysBetween(fromIso, toIso) {
  const a = Date.UTC(...fromIso.split('-').map((x, i) => (i === 1 ? x - 1 : +x)));
  const b = Date.UTC(...toIso.split('-').map((x, i) => (i === 1 ? x - 1 : +x)));
  return Math.round((b - a) / 86_400_000);
}

/**
 * Turn a customer request into a bookable date.
 * request: { dayOffset?: number, weekday?: number(0-6) }
 * Returns { date, requestedDate, adjusted: 'sunday'|null, valid, reason }
 */
export function resolveDate(request, now = new Date()) {
  const today = istToday(now);
  let requested;
  if (Number.isInteger(request?.dayOffset)) {
    requested = addDays(today, request.dayOffset);
  } else if (Number.isInteger(request?.weekday)) {
    const wdToday = weekdayOf(today);
    let delta = (request.weekday - wdToday + 7) % 7;
    requested = addDays(today, delta);
  } else {
    return { valid: false, reason: 'no_date' };
  }
  let date = requested;
  let adjusted = null;
  if (weekdayOf(date) === 0) {
    date = addDays(date, 1); // no Sunday deliveries: offer Monday
    adjusted = 'sunday';
  }
  const ahead = daysBetween(today, date);
  if (ahead < 0) return { valid: false, reason: 'past', requestedDate: requested };
  if (ahead > MAX_DAYS_AHEAD) return { valid: false, reason: 'too_far', requestedDate: requested, date, latest: lastBookableDate(now) };
  return { valid: true, date, requestedDate: requested, adjusted };
}

export function lastBookableDate(now = new Date()) {
  const today = istToday(now);
  let d = addDays(today, MAX_DAYS_AHEAD);
  if (weekdayOf(d) === 0) d = addDays(d, -1);
  return d;
}

// Human readable date in the customer's language, e.g. "Mon, 28 Dec".
export function formatDate(iso, lang = 'en') {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 6));
  const locale = { en: 'en-IN', hinglish: 'en-IN', hi: 'hi-IN', ta: 'ta-IN' }[lang] || 'en-IN';
  return new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(dt);
}
