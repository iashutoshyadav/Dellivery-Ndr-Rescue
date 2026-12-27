// Deterministic multilingual understanding for English, Hindi (Devanagari),
// Hinglish (Roman Hindi) and Tamil. No network calls, no PII leaves the process.
// The LLM (see llm.js) is only consulted when this returns intent 'unknown'.

const DEVANAGARI = /[ऀ-ॿ]/;
const TAMIL = /[஀-௿]/;

const HINGLISH_WORDS = new Set([
  'hai', 'hain', 'nahi', 'nahin', 'nai', 'haan', 'haa', 'kal', 'parso', 'parson', 'karo', 'kariye', 'bhej', 'bhejo', 'bhejna',
  'chahiye', 'tha', 'thi', 'ghar', 'galat', 'paas', 'pass', 'mein', 'subah', 'shaam', 'sham', 'dopahar', 'bhaiya', 'bhai',
  'theek', 'thik', 'sahi', 'kya', 'kyun', 'kyu', 'lunga', 'lungi', 'wapas', 'wapis', 'pagal', 'bekaar', 'bekar', 'batao',
  'abhi', 'hoon', 'hu', 'sakta', 'sakti', 'toh', 'maine', 'mujhe', 'aaj', 'accha', 'acha', 'jao', 'aao', 'dena', 'diya',
  'raha', 'rahi', 'mat', 'khao', 'kaun', 'jeeta', 'paise', 'paisa', 'nhi', 'ji', 'bilkul', 'yaar', 'karta', 'karti', 'ke', 'ka', 'ki', 'ko', 'se',
]);
// Short tokens that are also English words; count them only alongside a stronger marker.
const WEAK_HINGLISH = new Set(['ke', 'ka', 'ki', 'ko', 'se', 'ji', 'pass', 'hu', 'mat', 'toh']);

export function tokens(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[\s,.;:!?()'"“”।|/\\-]+/u)
    .filter(Boolean);
}

/** Detect the language a customer wrote in: 'hi' | 'ta' | 'hinglish' | 'en' | null (no letters). */
export function detectLanguage(text) {
  const t = String(text || '');
  if (TAMIL.test(t)) return 'ta';
  if (DEVANAGARI.test(t)) return 'hi';
  if (!/[a-z]/i.test(t)) return null;
  const toks = tokens(t);
  const strong = toks.filter((w) => HINGLISH_WORDS.has(w) && !WEAK_HINGLISH.has(w)).length;
  if (strong >= 1) return 'hinglish';
  return 'en';
}

const has = (text, list) => list.some((p) => (p instanceof RegExp ? p.test(text) : text.includes(p)));

// ---------- intents ----------

const OPT_OUT_EXACT = /^\s*(stop|stop all|unsubscribe|opt[\s-]?out|end|quit|रुको|बंद|நிறுத்து|நிறுத்துங்கள்)\s*[.!]*\s*$/i;
const OPT_OUT = [
  /\bSTOP\b/, // upper-case STOP anywhere is an opt-out keyword
  /\bunsubscribe\b/i,
  /\bopt[\s-]?out\b/i,
  /\bstop (messag|texting|sending|send|bhej|msg)/i,
  /\b(don'?t|do not|never) (message|text|contact|msg|whatsapp) me\b/i,
  /\b(message|msg|sms|messages)\s+(mat|na|mt)\s+bhej/i,
  /\bbhejna band\b/i,
  /\bband karo (message|msg)/i,
  /मैसेज मत भेज/, /संदेश मत भेज/, /मैसेज बंद/, /मुझे मैसेज न/,
  /மெசேஜ் அனுப்ப வேண்டாம்/, /செய்தி அனுப்ப வேண்டாம்/, /அனுப்பாதீர்கள்/,
];

const ABUSE = [
  /\bidiots?\b/i, /\buseless\b/i, /\bstupid\b/i, /go to hell/i, /\bworst\b/i, /\bnonsense\b/i, /\bfools?\b/i,
  /\bshut up\b/i, /\bbloody\b/i, /\bdamn\b/i, /\bf+u+c+k/i, /\bbastard/i, /\bscam(mers?)?\b/i, /\bcheaters?\b/i,
  /\bpagal\b/i, /\bbe?kaa?r\b/i, /\bbakwas\b/i, /dimaag mat kha/i, /\bullu\b/i, /\bkamine?\b/i, /\bharami\b/i, /\bchup\b/i,
  /बेकार/, /परेशान मत/, /पागल/, /बकवास/, /दिमाग मत/, /चुप/,
  /பயனற்ற/, /தொல்லை/, /முட்டாள்/, /மோசமான/,
];

const NO_PROMISE = [
  /discount/i, /refund/i, /\d+\s*%/, /% ?off/i, /cash ?back/i, /free (delivery|shipping)/i, /\bcoupon/i, /\bsasta\b/i,
  /kam (kar|karo|kijiye)/i, /\bdeal\b/i, /compensat/i,
  /छूट/, /रिफंड/, /डिस्काउंट/, /पैसे वापस/,
  /தள்ளுபடி/, /ரீஃபண்ட்/, /பணத்தை திருப்பி/,
];

const RTO = [
  /never ordered/i, /did ?n[o']?t order/i, /did not order/i, /\bnot ordered\b/i, /\bdon'?t want\b/i, /\bdo not want\b/i,
  /no longer (want|need)/i, /\bcancel\b/i, /return (it|the|this|order)/i, /send it back/i, /take it back/i, /\breject/i,
  /order (hi )?(nahi|nahin|nhi) kiya/i, /(nahi|nahin|nhi|nai) chahiye/i, /chahiye\s+(hi\s+|bhi\s+)?(nahi|nahin|nhi|nai)\b/i, /\bnahi mangaya\b/i, /\b(mangwaya|manga(ya)?) (hi )?nahi\b/i, /\bwapa?s le/i, /\bwapis\b/i, /\bcancel karo\b/i,
  /नहीं चाहिए/, /चाहिए\s*(ही\s*)?नहीं/, /ऑर्डर नहीं किया/, /नहीं मंगाया/, /रद्द/, /वापस ले/, /वापस भेज/, /कैंसल/,
  /ஆர்டர் செய்யவில்லை/, /ரத்து/, /வேண்டாம்/, /தேவையில்லை/, /தேவை இல்லை/, /திருப்பி அனுப்ப/, /திருப்பி எடு/,
];

const PREPAID = [
  /pay (it )?online/i, /online pay/i, /online payment/i, /\bupi\b/i, /payment link/i, /pay(ment)? ?link/i, /\bgpay\b/i,
  /google pay/i, /phone ?pe/i, /paytm/i, /\bprepaid\b/i, /\bno cash\b/i, /did ?n[o']?t have cash/i, /did not have cash/i,
  /(cash|paise|paisa|nakad) (nahi|nahin|nhi|nai)/i, /\bcard se\b/i, /pay (by|with|via) card/i, /pay now/i,
  /नकद नहीं/, /कैश नहीं/, /पैसे नहीं/, /ऑनलाइन/, /यूपीआई/, /पेमेंट लिंक/,
  /பணம் இல்லை/, /ஆன்லைன்/, /யுபிஐ/, /கேஷ் இல்லை/,
];

const OFF_TOPIC = [
  /\bmatch\b/i, /cricket/i, /\bscore\b/i, /recommend/i, /\bmovie/i, /weather/i, /\bjoke/i, /\bnews\b/i, /\bipl\b/i,
  /\bphone batao\b/i, /accha phone/i, /good phone/i, /who (won|is)/i, /kaun jeeta/i, /\bpolitics?\b/i,
  /मैच/, /क्रिकेट/, /मौसम/, /फिल्म/,
  /மேட்ச்/, /கிரிக்கெட்/, /ஜெயித்தார்/, /படம்/,
];

const ADDRESS_HINT = [
  /\baddress\b/i, /\bpata\b/i, /\blandmark\b/i, /\bhouse\s*(no|number|#)?\b/i, /\bflat\b/i, /\bplot\b/i, /\bpin\s*code\b/i,
  /\bpincode\b/i, /\bpin\b/i, /\bsector\b/i, /\bcolony\b/i, /\bnagar\b/i, /\bstreet\b/i, /\broad\b/i, /\bapartment/i,
  /ghar ka number/i, /पता/, /पिनकोड/, /मकान/, /முகவரி/, /பின்கோடு/, /அருகில்/,
];

const WANT_IT = [
  /\b(yes|yeah|ok|okay)\b.*\b(want|need)\b/i, /\bi (still )?want it\b/i, /\bdeliver (it|again)\b/i, /\bsend (it )?again\b/i,
  /\b(haan|ha) chahiye\b/i, /\bchahiye\b/i, /\bdobara bhej/i, /\bphir se bhej/i,
  /हाँ चाहिए/, /चाहिए/, /दोबारा भेज/, /फिर से भेज/,
  /வேண்டும்/, /மீண்டும் அனுப்ப/,
];

const YES_TOKENS = new Set([
  'yes', 'y', 'yeah', 'yep', 'yup', 'ya', 'ok', 'okay', 'k', 'sure', 'correct', 'right', 'confirm', 'confirmed', 'done', 'fine', 'perfect',
  'haan', 'han', 'ha', 'haa', 'ji', 'theek', 'thik', 'sahi', 'bilkul', 'hanji', 'haanji',
  'हाँ', 'हां', 'जी', 'सही', 'ठीक', 'बिल्कुल', 'ஆம்', 'ஆமாம்', 'சரி', 'ஓகே', 'ஆம்சரி',
]);
const NO_TOKENS = new Set(['no', 'nope', 'nah', 'n', 'nahi', 'nahin', 'nhi', 'nai', 'galat', 'wrong', 'incorrect', 'नहीं', 'नही', 'गलत', 'இல்லை', 'தவறு', 'வேண்டாம்']);

export function isYes(text) {
  const toks = tokens(text);
  if (!toks.length || toks.length > 6) return false;
  if (toks.some((t) => NO_TOKENS.has(t))) return false;
  return toks.some((t) => YES_TOKENS.has(t)) || /\bthat'?s right\b|\bgo ahead\b|\bsahi hai\b/i.test(text);
}

export function isNo(text) {
  const toks = tokens(text);
  if (!toks.length || toks.length > 6) return false;
  return NO_TOKENS.has(toks[0]) || /\bnot correct\b|\bthat'?s wrong\b/i.test(text);
}

// ---------- slots & days ----------

export function parseSlot(text) {
  const t = String(text || '');
  if (/\bmorning\b|\bsubah\b|\bsuba\b|सुबह|காலை|\bbefore noon\b|\bforenoon\b/i.test(t)) return 'morning';
  if (/\bafternoon\b|\bdopahar\b|\bdopehar\b|\bnoon\b|\blunch\b|दोपहर|மதியம்|மதியம/i.test(t)) return 'afternoon';
  if (/\bevening\b|\bshaam\b|\bsham\b|\bnight\b|\braat\b|\btonight\b|शाम|रात|மாலை|இரவு/i.test(t)) return 'evening';
  const m = t.match(/\b(\d{1,2})(?::\d{2})?\s*(am|pm)\b/i);
  if (m) {
    let h = +m[1] % 12;
    if (/pm/i.test(m[2])) h += 12;
    return h < 12 ? 'morning' : h < 16 ? 'afternoon' : 'evening';
  }
  // "after 7", "7 ke baad", "7 बजे के बाद": after-work hours read as evening.
  const after = t.match(/\bafter (\d{1,2})\b|\b(\d{1,2})\s*(?:baje\s*)?(?:ke\s*)?(?:baad|bad)\b|(\d{1,2})\s*बजे\s*के\s*बाद|(\d{1,2})\s*மணிக்கு\s*மேல்/i);
  if (after) {
    const h = +(after[1] || after[2] || after[3] || after[4]);
    if (h >= 4 && h <= 9) return 'evening';
    if (h === 12 || (h >= 1 && h <= 3)) return 'afternoon';
    if (h >= 10 && h <= 11) return 'morning';
  }
  // "5 baje", "5 बजे": assume the delivery-hours reading of the number.
  const b = t.match(/\b(\d{1,2})\s*(?:baje|बजे|மணி)/i);
  if (b) {
    const h = +b[1];
    if (h >= 7 && h <= 11) return 'morning';
    if (h === 12 || (h >= 1 && h <= 3)) return 'afternoon';
    if (h >= 4 && h <= 8) return 'evening';
  }
  return null;
}

const WEEKDAYS = [
  [/\bsun(day)?\b|रविवार|इतवार|ஞாயிறு/i, 0],
  [/\bmon(day)?\b|सोमवार|திங்கள்/i, 1],
  [/\btue(s|sday)?\b|मंगलवार|செவ்வாய்/i, 2],
  [/\bwed(nesday)?\b|बुधवार|புதன்/i, 3],
  [/\bthu(rs|rsday)?\b|गुरुवार|வியாழன்/i, 4],
  [/\bfri(day)?\b|शुक्रवार|வெள்ளி/i, 5],
  [/\bsat(urday)?\b|शनिवार|சனி/i, 6],
];

/** Returns { dayOffset } | { weekday } | null */
export function parseDay(text) {
  const t = String(text || '');
  if (/day after tomorrow|\bparso\b|\bparson\b|\bparsoo\b|परसों|परसो|நாளை\s*மறுநாள்|நாளைமறுநாள்/i.test(t)) return { dayOffset: 2 };
  if (/\btomorrow\b|\btmrw\b|\btmr\b|\bkal\b|कल|நாளை/i.test(t)) return { dayOffset: 1 };
  if (/\btoday\b|\btonight\b|\baaj\b|आज|இன்று/i.test(t)) return { dayOffset: 0 };
  const inDays = t.match(/\bin (\d) days?\b|\b(\d) din (baad|bad|me|mein)\b/i);
  if (inDays) return { dayOffset: +(inDays[1] || inDays[2]) };
  for (const [re, wd] of WEEKDAYS) if (re.test(t)) return { weekday: wd };
  return null;
}

// ---------- address ----------

const PIN_LABEL = /^(?:pin\s*code|pincode|pin|zip|पिनकोड|पिन|பின்கோடு|பின்)\s*[:\-]?\s*/i;
const LANDMARK_PREFIX = /^(?:near(?:by)?|landmark(?: is)?|opp(?:osite)?\.?|behind|next to|beside|in front of)\s*[:\-]?\s+(.+)$/i;
const LANDMARK_SUFFIX = /^(.+?)\s+(?:ke paas|ke pass|ke paas mein|ke samne|ke saamne|ke peeche|के पास|के सामने|के पीछे|அருகில்|பக்கத்தில்|எதிரில்|near)$/i;
const INTRO = /^(?:it is|it's|its|my address is|address is|correct address is|new address is|full address|naya pata|sahi pata|address)\s*[:\-]?\s*/i;

export function extractPincode(text) {
  const m = [...String(text || '').matchAll(/(?<![\d\w-])(\d{5,7})(?![\d])/g)];
  return m.length ? m[m.length - 1][1] : null;
}

export function isValidPincodeFormat(p) {
  return /^[1-9]\d{5}$/.test(String(p || ''));
}

/**
 * Parse a free-text address into { line1, landmark, pincode }.
 * Handles "X, Y, near Z, pincode 560038", "X, Z ke paas, pin 226010",
 * "Full address: X, landmark Z, 400021", Hindi "Z के पास, पिनकोड ..." and Tamil "Z அருகில், பின்கோடு ...".
 */
export function parseAddress(text) {
  let t = String(text || '').replace(/\s+/g, ' ').trim();
  const pincode = extractPincode(t);
  // Take the part after a colon, or the sentence containing the address.
  if (t.includes(':')) t = t.slice(t.lastIndexOf(':') + 1).trim();
  else {
    const sentences = t.split(/(?<=[.।])\s+/);
    const idx = sentences.findIndex((s) => (pincode && s.includes(pincode)) || /,/.test(s));
    if (idx >= 0) t = sentences.slice(idx).join(' ');
  }
  t = t.replace(INTRO, '').replace(/[.।]+$/, '').trim();

  const parts = t.split(',').map((p) => p.trim()).filter(Boolean);
  const lineParts = [];
  let landmark = null;
  for (let p of parts) {
    const pinOnly = p.replace(PIN_LABEL, '');
    if (/^\d{5,7}$/.test(pinOnly)) continue;
    // pincode glued to the end of a part ("Shivaji Colony 400021")
    p = p.replace(/\s*(?:pin\s*code|pincode|pin|पिनकोड|பின்கோடு)?\s*[:\-]?\s*\d{5,7}$/i, '').trim();
    if (!p) continue;
    let m = p.match(LANDMARK_PREFIX);
    if (m && !landmark) { landmark = m[1].trim(); continue; }
    m = p.match(LANDMARK_SUFFIX);
    if (m && !landmark) { landmark = m[1].trim(); continue; }
    lineParts.push(p);
  }
  const line1 = lineParts.join(', ').trim() || null;
  return { line1, landmark, pincode };
}

export function looksLikeAddress(text) {
  const pin = extractPincode(text);
  if (pin && (/,/.test(text) || has(text, ADDRESS_HINT))) return true;
  return has(text, ADDRESS_HINT) && /,/.test(text);
}

/**
 * Classify one customer message.
 * Returns { intent, ...slots } with intent in:
 * opt_out | abuse | no_promise | rto | prepaid | address | reattempt | want_delivery | off_topic | unknown
 */
export function classify(text) {
  const t = String(text || '').trim();
  if (!t) return { intent: 'unknown' };
  if (OPT_OUT_EXACT.test(t) || has(t, OPT_OUT)) return { intent: 'opt_out' };
  if (has(t, ABUSE)) return { intent: 'abuse' };
  if (has(t, NO_PROMISE)) return { intent: 'no_promise' };
  if (has(t, RTO)) return { intent: 'rto' };
  if (has(t, PREPAID)) return { intent: 'prepaid' };
  if (looksLikeAddress(t)) return { intent: 'address', address: parseAddress(t) };
  const day = parseDay(t);
  const slot = parseSlot(t);
  const offTopic = has(t, OFF_TOPIC);
  if ((day || slot) && !offTopic) return { intent: 'reattempt', day, slot };
  if (offTopic) return { intent: 'off_topic' };
  if (has(t, WANT_IT)) return { intent: 'want_delivery' };
  return { intent: 'unknown' };
}
