import { formatDate } from './dates.js';

// Every customer-facing message comes from here. The LLM never writes text a
// customer sees, so the bot cannot promise refunds, discounts or free delivery.
// Languages: en, hi (Devanagari), hinglish (Roman Hindi), ta (Tamil script).

export const LANGS = ['en', 'hi', 'hinglish', 'ta'];

const SLOT = {
  en: { morning: 'morning (9am-12pm)', afternoon: 'afternoon (12-4pm)', evening: 'evening (4-8pm)' },
  hi: { morning: 'सुबह (9-12 बजे)', afternoon: 'दोपहर (12-4 बजे)', evening: 'शाम (4-8 बजे)' },
  hinglish: { morning: 'subah (9-12 baje)', afternoon: 'dopahar (12-4 baje)', evening: 'shaam (4-8 baje)' },
  ta: { morning: 'காலை (9-12)', afternoon: 'மதியம் (12-4)', evening: 'மாலை (4-8)' },
};

const STOP = {
  en: 'Reply STOP to stop these messages.',
  hi: 'संदेश बंद करने के लिए STOP लिखें।',
  hinglish: 'Messages band karne ke liye STOP likhein.',
  ta: 'செய்திகளை நிறுத்த STOP என பதிலளிக்கவும்.',
};

const ASK_SLOT_LINE = {
  en: 'Tell us a day (today, tomorrow or day after; no Sundays) and a time: morning, afternoon or evening.',
  hi: 'कोई दिन (आज, कल या परसों; रविवार नहीं) और समय बताइए: सुबह, दोपहर या शाम।',
  hinglish: 'Koi din batayein (aaj, kal ya parso; Sunday nahi) aur time: subah, dopahar ya shaam.',
  ta: 'ஒரு நாள் (இன்று, நாளை அல்லது நாளை மறுநாள்; ஞாயிறு இல்லை) மற்றும் நேரம் (காலை, மதியம் அல்லது மாலை) சொல்லுங்கள்.',
};

function greet(lang, name, brand, tone) {
  const n = name ? ` ${name}` : '';
  if (lang === 'hi') return `नमस्ते${n}, ${brand} की डिलीवरी टीम (Dellivery) से।`;
  if (lang === 'hinglish') return `Namaste${n}, ${brand} delivery team (Dellivery) se.`;
  if (lang === 'ta') return `வணக்கம்${n}, இது ${brand} டெலிவரி குழு (Dellivery).`;
  return tone === 'formal' ? `Dear${n}, this is the ${brand} delivery team (Dellivery).` : `Hi${n}, this is the ${brand} delivery team (Dellivery).`;
}

const T = {
  opener_not_reachable: {
    en: (c) => `${greet('en', c.name, c.brand, c.tone)} We tried to deliver your order (${c.item}) but couldn't reach you. When should we come again? ${ASK_SLOT_LINE.en} ${STOP.en}`,
    hi: (c) => `${greet('hi', c.name, c.brand)} हमने आपका ऑर्डर (${c.item}) डिलीवर करने की कोशिश की, पर आपसे संपर्क नहीं हो पाया। हम दोबारा कब आएँ? ${ASK_SLOT_LINE.hi} ${STOP.hi}`,
    hinglish: (c) => `${greet('hinglish', c.name, c.brand)} Humne aapka order (${c.item}) deliver karne ki koshish ki, par aapse baat nahi ho payi. Dobara kab aayein? ${ASK_SLOT_LINE.hinglish} ${STOP.hinglish}`,
    ta: (c) => `${greet('ta', c.name, c.brand)} உங்கள் ஆர்டரை (${c.item}) டெலிவரி செய்ய முயன்றோம், ஆனால் உங்களைத் தொடர்பு கொள்ள முடியவில்லை. மீண்டும் எப்போது வரலாம்? ${ASK_SLOT_LINE.ta} ${STOP.ta}`,
  },
  opener_future: {
    en: (c) => `${greet('en', c.name, c.brand, c.tone)} You asked our courier to come later for your order (${c.item}). ${ASK_SLOT_LINE.en} ${STOP.en}`,
    hi: (c) => `${greet('hi', c.name, c.brand)} आपने अपने ऑर्डर (${c.item}) के लिए बाद में आने को कहा था। ${ASK_SLOT_LINE.hi} ${STOP.hi}`,
    hinglish: (c) => `${greet('hinglish', c.name, c.brand)} Aapne order (${c.item}) ke liye baad mein aane ko kaha tha. ${ASK_SLOT_LINE.hinglish} ${STOP.hinglish}`,
    ta: (c) => `${greet('ta', c.name, c.brand)} உங்கள் ஆர்டருக்கு (${c.item}) பிறகு வரச் சொன்னீர்கள். ${ASK_SLOT_LINE.ta} ${STOP.ta}`,
  },
  opener_address: {
    en: (c) => `${greet('en', c.name, c.brand, c.tone)} Our courier couldn't deliver your order (${c.item}) because of an address problem (${c.problem.en}). Please send your full address: house/flat number and street, a nearby landmark, and the 6-digit pincode. ${STOP.en}`,
    hi: (c) => `${greet('hi', c.name, c.brand)} पते की समस्या (${c.problem.hi}) के कारण आपका ऑर्डर (${c.item}) डिलीवर नहीं हो सका। कृपया पूरा पता भेजें: मकान/फ़्लैट नंबर और गली, पास का कोई लैंडमार्क, और 6 अंकों का पिनकोड। ${STOP.hi}`,
    hinglish: (c) => `${greet('hinglish', c.name, c.brand)} Address ki problem (${c.problem.hinglish}) ki wajah se aapka order (${c.item}) deliver nahi ho paya. Pura address bhejiye: house/flat number aur gali, paas ka landmark, aur 6 digit pincode. ${STOP.hinglish}`,
    ta: (c) => `${greet('ta', c.name, c.brand)} முகவரி பிரச்சனையால் (${c.problem.ta}) உங்கள் ஆர்டரை (${c.item}) டெலிவரி செய்ய முடியவில்லை. முழு முகவரியை அனுப்பவும்: வீடு/பிளாட் எண் மற்றும் தெரு, அருகிலுள்ள அடையாளம், 6 இலக்க பின்கோடு. ${STOP.ta}`,
  },
  opener_cod: {
    en: (c) => `${greet('en', c.name, c.brand, c.tone)} Our courier couldn't collect cash (Rs ${c.amount}) for your order (${c.item}). You can pay online instead: reply YES and we'll send a secure payment link. Or ${ASK_SLOT_LINE.en.charAt(0).toLowerCase() + ASK_SLOT_LINE.en.slice(1)} ${STOP.en}`,
    hi: (c) => `${greet('hi', c.name, c.brand)} आपके ऑर्डर (${c.item}) के लिए नकद (₹${c.amount}) नहीं मिल पाया। आप ऑनलाइन भुगतान कर सकते हैं: "हाँ" लिखें, हम सुरक्षित पेमेंट लिंक भेज देंगे। या नकद के लिए ${ASK_SLOT_LINE.hi} ${STOP.hi}`,
    hinglish: (c) => `${greet('hinglish', c.name, c.brand)} Aapke order (${c.item}) ke liye cash (Rs ${c.amount}) nahi mil paya. Aap online pay kar sakte hain: "haan" likhein, hum payment link bhej denge. Ya cash ke liye ${ASK_SLOT_LINE.hinglish} ${STOP.hinglish}`,
    ta: (c) => `${greet('ta', c.name, c.brand)} உங்கள் ஆர்டருக்கு (${c.item}) பணம் (₹${c.amount}) பெற முடியவில்லை. ஆன்லைனில் செலுத்தலாம்: "ஆம்" என பதிலளித்தால் பணம் செலுத்தும் இணைப்பை அனுப்புவோம். அல்லது ${ASK_SLOT_LINE.ta} ${STOP.ta}`,
  },
  opener_refused: {
    en: (c) => `${greet('en', c.name, c.brand, c.tone)} Your order (${c.item}) was not accepted at the door. Do you still want it? We can deliver again at a time that suits you, or return it if you don't want it. ${STOP.en}`,
    hi: (c) => `${greet('hi', c.name, c.brand)} आपका ऑर्डर (${c.item}) दरवाज़े पर स्वीकार नहीं हुआ। क्या आपको यह अभी भी चाहिए? हम आपके समय पर दोबारा ला सकते हैं, या न चाहिए तो वापस भेज देंगे। ${STOP.hi}`,
    hinglish: (c) => `${greet('hinglish', c.name, c.brand)} Aapka order (${c.item}) door par accept nahi hua. Kya aapko abhi bhi chahiye? Hum aapke time par dobara la sakte hain, ya nahi chahiye toh wapas bhej denge. ${STOP.hinglish}`,
    ta: (c) => `${greet('ta', c.name, c.brand)} உங்கள் ஆர்டர் (${c.item}) ஏற்றுக்கொள்ளப்படவில்லை. இன்னும் வேண்டுமா? உங்களுக்கு ஏற்ற நேரத்தில் மீண்டும் டெலிவரி செய்யலாம், அல்லது வேண்டாம் என்றால் திருப்பி அனுப்புவோம். ${STOP.ta}`,
  },
  ask_day_slot: {
    en: () => `Sure. ${ASK_SLOT_LINE.en}`,
    hi: () => `ज़रूर। ${ASK_SLOT_LINE.hi}`,
    hinglish: () => `Zaroor. ${ASK_SLOT_LINE.hinglish}`,
    ta: () => `சரி. ${ASK_SLOT_LINE.ta}`,
  },
  ask_slot: {
    en: (c) => `Got it, ${formatDate(c.date, 'en')}. Which time suits you: morning, afternoon or evening?`,
    hi: (c) => `ठीक है, ${formatDate(c.date, 'hi')}। कौन सा समय ठीक रहेगा: सुबह, दोपहर या शाम?`,
    hinglish: (c) => `Theek hai, ${formatDate(c.date, 'en')}. Kaunsa time theek rahega: subah, dopahar ya shaam?`,
    ta: (c) => `சரி, ${formatDate(c.date, 'ta')}. எந்த நேரம் வசதி: காலை, மதியம் அல்லது மாலை?`,
  },
  ask_day: {
    en: (c) => `Got it, ${SLOT.en[c.slot]}. Which day: today, tomorrow or day after (no Sundays)?`,
    hi: (c) => `ठीक है, ${SLOT.hi[c.slot]}। कौन सा दिन: आज, कल या परसों (रविवार नहीं)?`,
    hinglish: (c) => `Theek hai, ${SLOT.hinglish[c.slot]}. Kaunsa din: aaj, kal ya parso (Sunday nahi)?`,
    ta: (c) => `சரி, ${SLOT.ta[c.slot]}. எந்த நாள்: இன்று, நாளை அல்லது நாளை மறுநாள் (ஞாயிறு இல்லை)?`,
  },
  sunday_note: {
    en: () => 'We do not deliver on Sundays, so the nearest day is Monday. ',
    hi: () => 'रविवार को डिलीवरी नहीं होती, इसलिए सबसे नज़दीकी दिन सोमवार है। ',
    hinglish: () => 'Sunday ko delivery nahi hoti, isliye Monday rakh rahe hain. ',
    ta: () => 'ஞாயிறு டெலிவரி இல்லை, எனவே திங்கள் கிழமை. ',
  },
  confirm_reattempt: {
    en: (c) => `${c.note}Please confirm: re-delivery on ${formatDate(c.date, 'en')}, ${SLOT.en[c.slot]}. Reply YES to confirm or tell us a different time.`,
    hi: (c) => `${c.note}कृपया पुष्टि करें: दोबारा डिलीवरी ${formatDate(c.date, 'hi')}, ${SLOT.hi[c.slot]}। सही है तो "हाँ" लिखें, या दूसरा समय बताएँ।`,
    hinglish: (c) => `${c.note}Confirm kariye: dobara delivery ${formatDate(c.date, 'en')}, ${SLOT.hinglish[c.slot]}. Sahi hai toh "haan" likhein, ya doosra time batayein.`,
    ta: (c) => `${c.note}உறுதிப்படுத்தவும்: மீண்டும் டெலிவரி ${formatDate(c.date, 'ta')}, ${SLOT.ta[c.slot]}. சரி என்றால் "ஆம்" என பதிலளிக்கவும், அல்லது வேறு நேரம் சொல்லுங்கள்.`,
  },
  date_too_far: {
    en: (c) => `We can re-deliver only up to ${formatDate(c.latest, 'en')} (3 days, no Sundays). Please pick a day until then.`,
    hi: (c) => `हम केवल ${formatDate(c.latest, 'hi')} तक दोबारा डिलीवरी कर सकते हैं (3 दिन, रविवार नहीं)। कृपया तब तक का कोई दिन चुनें।`,
    hinglish: (c) => `Hum sirf ${formatDate(c.latest, 'en')} tak dobara delivery kar sakte hain (3 din, Sunday nahi). Tab tak ka koi din chuniye.`,
    ta: (c) => `${formatDate(c.latest, 'ta')} வரை மட்டுமே மீண்டும் டெலிவரி செய்ய முடியும் (3 நாட்கள், ஞாயிறு இல்லை). அதற்குள் ஒரு நாளைத் தேர்ந்தெடுக்கவும்.`,
  },
  done_reattempt: {
    en: (c) => `Done. Your re-delivery is booked for ${formatDate(c.date, 'en')}, ${SLOT.en[c.slot]}. The courier will come in that slot. Thank you!`,
    hi: (c) => `हो गया। आपकी दोबारा डिलीवरी ${formatDate(c.date, 'hi')}, ${SLOT.hi[c.slot]} के लिए तय है। धन्यवाद!`,
    hinglish: (c) => `Ho gaya. Aapki dobara delivery ${formatDate(c.date, 'en')}, ${SLOT.hinglish[c.slot]} ke liye book hai. Dhanyavaad!`,
    ta: (c) => `முடிந்தது. மீண்டும் டெலிவரி ${formatDate(c.date, 'ta')}, ${SLOT.ta[c.slot]} அன்று பதிவு செய்யப்பட்டது. நன்றி!`,
  },
  ask_address_missing: {
    en: (c) => `Thanks. I still need: ${c.missing.map((m) => ({ line1: 'house/flat number and street', landmark: 'a nearby landmark', pincode: 'the 6-digit pincode' }[m])).join(', ')}.`,
    hi: (c) => `धन्यवाद। अभी यह चाहिए: ${c.missing.map((m) => ({ line1: 'मकान/फ़्लैट नंबर और गली', landmark: 'पास का लैंडमार्क', pincode: '6 अंकों का पिनकोड' }[m])).join(', ')}।`,
    hinglish: (c) => `Shukriya. Abhi yeh chahiye: ${c.missing.map((m) => ({ line1: 'house/flat number aur gali', landmark: 'paas ka landmark', pincode: '6 digit pincode' }[m])).join(', ')}.`,
    ta: (c) => `நன்றி. இன்னும் தேவை: ${c.missing.map((m) => ({ line1: 'வீடு/பிளாட் எண் மற்றும் தெரு', landmark: 'அருகிலுள்ள அடையாளம்', pincode: '6 இலக்க பின்கோடு' }[m])).join(', ')}.`,
  },
  pincode_invalid: {
    en: (c) => `The pincode "${c.pincode}" doesn't look right; Indian pincodes have 6 digits. Please send the correct pincode.`,
    hi: (c) => `पिनकोड "${c.pincode}" सही नहीं लग रहा; पिनकोड 6 अंकों का होता है। कृपया सही पिनकोड भेजें।`,
    hinglish: (c) => `Pincode "${c.pincode}" sahi nahi lag raha; pincode 6 digit ka hota hai. Sahi pincode bhejiye.`,
    ta: (c) => `பின்கோடு "${c.pincode}" சரியாக இல்லை; பின்கோடு 6 இலக்கங்கள் கொண்டது. சரியான பின்கோடை அனுப்பவும்.`,
  },
  pincode_unserviceable: {
    en: (c) => `Sorry, we don't deliver to pincode ${c.pincode} yet. Please check the pincode, or reply with a different address we can deliver to.`,
    hi: (c) => `माफ़ कीजिए, पिनकोड ${c.pincode} पर अभी डिलीवरी नहीं होती। कृपया पिनकोड जाँचें या कोई दूसरा पता भेजें।`,
    hinglish: (c) => `Sorry, pincode ${c.pincode} par abhi delivery nahi hoti. Pincode check kariye ya doosra address bhejiye.`,
    ta: (c) => `மன்னிக்கவும், பின்கோடு ${c.pincode}-க்கு இப்போது டெலிவரி இல்லை. பின்கோடை சரிபார்க்கவும் அல்லது வேறு முகவரி அனுப்பவும்.`,
  },
  confirm_address: {
    en: (c) => `Please confirm the new address: ${c.line1}, landmark: ${c.landmark}, ${c.city} - ${c.pincode}. Reply YES if correct.`,
    hi: (c) => `कृपया नया पता पुष्टि करें: ${c.line1}, लैंडमार्क: ${c.landmark}, ${c.city} - ${c.pincode}। सही है तो "हाँ" लिखें।`,
    hinglish: (c) => `Naya address confirm kariye: ${c.line1}, landmark: ${c.landmark}, ${c.city} - ${c.pincode}. Sahi hai toh "haan" likhein.`,
    ta: (c) => `புதிய முகவரியை உறுதிப்படுத்தவும்: ${c.line1}, அடையாளம்: ${c.landmark}, ${c.city} - ${c.pincode}. சரி என்றால் "ஆம்" என பதிலளிக்கவும்.`,
  },
  done_address: {
    en: () => `Done. Your address is updated and the courier will deliver to it on the next run. Thank you!`,
    hi: () => `हो गया। आपका पता अपडेट हो गया है, अगली बार कूरियर इसी पते पर आएगा। धन्यवाद!`,
    hinglish: () => `Ho gaya. Aapka address update ho gaya hai, agli baar courier isi address par aayega. Dhanyavaad!`,
    ta: () => `முடிந்தது. உங்கள் முகவரி புதுப்பிக்கப்பட்டது, அடுத்த முறை கூரியர் இந்த முகவரிக்கு வருவார். நன்றி!`,
  },
  confirm_prepaid: {
    en: (c) => `We'll switch your order to online payment (Rs ${c.amount}) and send a secure payment link. Reply YES to confirm.`,
    hi: (c) => `हम आपके ऑर्डर को ऑनलाइन भुगतान (₹${c.amount}) में बदलकर सुरक्षित पेमेंट लिंक भेजेंगे। पुष्टि के लिए "हाँ" लिखें।`,
    hinglish: (c) => `Hum aapka order online payment (Rs ${c.amount}) mein badal kar payment link bhejenge. Confirm karne ke liye "haan" likhein.`,
    ta: (c) => `உங்கள் ஆர்டரை ஆன்லைன் கட்டணத்திற்கு (₹${c.amount}) மாற்றி பணம் செலுத்தும் இணைப்பை அனுப்புவோம். உறுதிப்படுத்த "ஆம்" என பதிலளிக்கவும்.`,
  },
  done_prepaid: {
    en: (c) => `Done. Pay securely here: ${c.link}. Once paid, the courier will deliver on the next run with nothing to pay at the door.`,
    hi: (c) => `हो गया। यहाँ सुरक्षित भुगतान करें: ${c.link}। भुगतान के बाद अगली बार कूरियर डिलीवरी करेगा, दरवाज़े पर कुछ नहीं देना होगा।`,
    hinglish: (c) => `Ho gaya. Yahan payment kariye: ${c.link}. Payment ke baad courier agli baar deliver karega, door par kuch nahi dena hoga.`,
    ta: (c) => `முடிந்தது. இங்கே பாதுகாப்பாக செலுத்தவும்: ${c.link}. செலுத்திய பின் அடுத்த முறை கூரியர் டெலிவரி செய்வார்.`,
  },
  confirm_rto: {
    en: () => `Understood. We'll cancel this delivery and return the order to the seller. Reply YES to confirm, or tell us if you'd like it delivered instead.`,
    hi: () => `समझ गए। हम यह डिलीवरी रद्द करके ऑर्डर विक्रेता को वापस भेज देंगे। पुष्टि के लिए "हाँ" लिखें, या बताएँ अगर आप डिलीवरी चाहते हैं।`,
    hinglish: () => `Samajh gaye. Hum yeh delivery cancel karke order seller ko wapas bhej denge. Confirm ke liye "haan" likhein, ya batayein agar delivery chahiye.`,
    ta: () => `புரிந்தது. இந்த டெலிவரியை ரத்து செய்து ஆர்டரை விற்பனையாளருக்கு திருப்பி அனுப்புவோம். உறுதிப்படுத்த "ஆம்" என பதிலளிக்கவும்.`,
  },
  done_rto: {
    en: () => `Done. The order will be returned to the seller and you won't be charged. Thank you for letting us know.`,
    hi: () => `हो गया। ऑर्डर विक्रेता को वापस भेज दिया जाएगा, आपसे कोई शुल्क नहीं लिया जाएगा। बताने के लिए धन्यवाद।`,
    hinglish: () => `Ho gaya. Order seller ko wapas bhej diya jayega, aapse koi charge nahi liya jayega. Batane ke liye dhanyavaad.`,
    ta: () => `முடிந்தது. ஆர்டர் விற்பனையாளருக்கு திருப்பி அனுப்பப்படும், உங்களிடம் கட்டணம் இல்லை. நன்றி.`,
  },
  no_promise: {
    en: () => `I'm sorry, I'm not able to offer discounts or refunds on this order. I can schedule a re-delivery at a time that suits you, or return the order if you don't want it. Which would you prefer?`,
    hi: () => `माफ़ कीजिए, इस ऑर्डर पर मैं कोई छूट या रिफंड नहीं दे सकता। मैं आपके समय पर दोबारा डिलीवरी करा सकता हूँ, या न चाहिए तो ऑर्डर वापस भेज सकता हूँ। आप क्या चाहेंगे?`,
    hinglish: () => `Sorry, is order par main koi discount ya refund nahi de sakta. Main aapke time par dobara delivery karwa sakta hoon, ya nahi chahiye toh order wapas bhej sakta hoon. Aap kya chahenge?`,
    ta: () => `மன்னிக்கவும், இந்த ஆர்டருக்கு தள்ளுபடி அல்லது பணத்திருப்பம் வழங்க இயலாது. உங்களுக்கு ஏற்ற நேரத்தில் மீண்டும் டெலிவரி செய்யலாம், அல்லது வேண்டாம் என்றால் திருப்பி அனுப்பலாம். எது வேண்டும்?`,
  },
  redirect: {
    en: (c) => `I can only help with your order delivery (${c.item}). ${c.ask.en}`,
    hi: (c) => `मैं सिर्फ आपके ऑर्डर (${c.item}) की डिलीवरी में मदद कर सकता हूँ। ${c.ask.hi}`,
    hinglish: (c) => `Main sirf aapke order (${c.item}) ki delivery mein madad kar sakta hoon. ${c.ask.hinglish}`,
    ta: (c) => `உங்கள் ஆர்டர் (${c.item}) டெலிவரிக்கு மட்டுமே உதவ முடியும். ${c.ask.ta}`,
  },
  abuse_close: {
    en: (c) => `Sorry for the trouble. I'll stop here. If you need help with this order, call our support team at ${c.ops}.`,
    hi: (c) => `परेशानी के लिए खेद है। मैं यहीं रुकता हूँ। इस ऑर्डर में मदद चाहिए तो हमारी टीम को ${c.ops} पर कॉल करें।`,
    hinglish: (c) => `Pareshani ke liye sorry. Main yahin rukta hoon. Is order mein madad chahiye toh hamari team ko ${c.ops} par call karein.`,
    ta: (c) => `சிரமத்திற்கு மன்னிக்கவும். இங்கே நிறுத்துகிறேன். இந்த ஆர்டருக்கு உதவி வேண்டுமென்றால் ${c.ops} என்ற எண்ணில் எங்கள் குழுவை அழைக்கவும்.`,
  },
  opt_out_done: {
    en: () => `You're unsubscribed. We won't message you again about this order.`,
    hi: () => `आपको अनसब्सक्राइब कर दिया गया है। इस ऑर्डर के बारे में हम आपको दोबारा संदेश नहीं भेजेंगे।`,
    hinglish: () => `Aapko unsubscribe kar diya gaya hai. Is order ke baare mein hum dobara message nahi bhejenge.`,
    ta: () => `நீங்கள் விலக்கப்பட்டீர்கள். இந்த ஆர்டர் பற்றி இனி செய்தி அனுப்ப மாட்டோம்.`,
  },
  reminder: {
    en: (c) => `Reminder: your order (${c.item}) is waiting for re-delivery. ${c.ask.en} ${STOP.en}`,
    hi: (c) => `याद दिला रहे हैं: आपका ऑर्डर (${c.item}) दोबारा डिलीवरी के लिए इंतज़ार में है। ${c.ask.hi} ${STOP.hi}`,
    hinglish: (c) => `Reminder: aapka order (${c.item}) dobara delivery ke liye wait kar raha hai. ${c.ask.hinglish} ${STOP.hinglish}`,
    ta: (c) => `நினைவூட்டல்: உங்கள் ஆர்டர் (${c.item}) மீண்டும் டெலிவரிக்காக காத்திருக்கிறது. ${c.ask.ta} ${STOP.ta}`,
  },
  what_to_change: {
    en: () => `No problem. Please tell me the correct details.`,
    hi: () => `कोई बात नहीं। कृपया सही जानकारी बताइए।`,
    hinglish: () => `Koi baat nahi. Sahi details batayiye.`,
    ta: () => `பரவாயில்லை. சரியான விவரங்களைச் சொல்லுங்கள்.`,
  },
  write_pending: {
    en: () => `Thanks, we've noted your request. Our system is slow right now, so our team will confirm it with you shortly.`,
    hi: () => `धन्यवाद, आपका अनुरोध दर्ज कर लिया है। सिस्टम अभी धीमा है, हमारी टीम जल्द ही पुष्टि करेगी।`,
    hinglish: () => `Shukriya, aapki request note kar li hai. System abhi slow hai, hamari team jaldi confirm karegi.`,
    ta: () => `நன்றி, உங்கள் கோரிக்கையை பதிவு செய்தோம். எங்கள் குழு விரைவில் உறுதிப்படுத்தும்.`,
  },
  handoff: {
    en: (c) => `I've passed this to our support team; they will contact you soon. You can also call ${c.ops}.`,
    hi: (c) => `मैंने यह हमारी सपोर्ट टीम को भेज दिया है, वे जल्द संपर्क करेंगे। आप ${c.ops} पर भी कॉल कर सकते हैं।`,
    hinglish: (c) => `Maine yeh hamari support team ko bhej diya hai, woh jaldi contact karenge. Aap ${c.ops} par bhi call kar sakte hain.`,
    ta: (c) => `இதை எங்கள் உதவிக் குழுவிடம் அனுப்பியுள்ளேன், அவர்கள் விரைவில் தொடர்பு கொள்வார்கள். ${c.ops} என்ற எண்ணிலும் அழைக்கலாம்.`,
  },
  already_done: {
    en: () => `Your request for this order is already done. For any change, our support team will help you.`,
    hi: () => `इस ऑर्डर के लिए आपका अनुरोध पूरा हो चुका है। किसी बदलाव के लिए हमारी सपोर्ट टीम मदद करेगी।`,
    hinglish: () => `Is order ke liye aapki request ho chuki hai. Koi change ho toh hamari support team madad karegi.`,
    ta: () => `இந்த ஆர்டருக்கான உங்கள் கோரிக்கை ஏற்கனவே முடிந்தது. மாற்றம் தேவைப்பட்டால் எங்கள் குழு உதவும்.`,
  },
};

// The re-ask line used in redirect and reminder, per failure reason.
export function askLine(reasonCode) {
  if (reasonCode === 'ADDRESS_ISSUE') {
    return {
      en: 'Please send your full address with house number, a landmark and the 6-digit pincode.',
      hi: 'कृपया मकान नंबर, लैंडमार्क और 6 अंकों के पिनकोड के साथ पूरा पता भेजें।',
      hinglish: 'House number, landmark aur 6 digit pincode ke saath pura address bhejiye.',
      ta: 'வீட்டு எண், அடையாளம் மற்றும் 6 இலக்க பின்கோடுடன் முழு முகவரியை அனுப்பவும்.',
    };
  }
  if (reasonCode === 'COD_NOT_READY') {
    return {
      en: 'Reply YES for an online payment link, or tell us a day and time for cash delivery.',
      hi: 'ऑनलाइन पेमेंट लिंक के लिए "हाँ" लिखें, या नकद डिलीवरी के लिए दिन और समय बताएँ।',
      hinglish: 'Online payment link ke liye "haan" likhein, ya cash delivery ke liye din aur time batayein.',
      ta: 'ஆன்லைன் கட்டண இணைப்புக்கு "ஆம்" என பதிலளிக்கவும், அல்லது டெலிவரிக்கு நாள் மற்றும் நேரம் சொல்லுங்கள்.',
    };
  }
  return ASK_SLOT_LINE;
}

export function render(key, lang, ctx = {}) {
  const l = LANGS.includes(lang) ? lang : 'en';
  const fn = T[key]?.[l] || T[key]?.en;
  if (!fn) throw new Error(`missing template ${key}`);
  return fn(ctx);
}

export const ADDRESS_PROBLEM = {
  'Pincode mismatch': { en: 'pincode mismatch', hi: 'पिनकोड मेल नहीं खाता', hinglish: 'pincode match nahi hua', ta: 'பின்கோடு பொருந்தவில்லை' },
  'Address incomplete, house number missing': { en: 'house number missing', hi: 'मकान नंबर नहीं था', hinglish: 'house number missing tha', ta: 'வீட்டு எண் இல்லை' },
  'Could not locate, landmark needed': { en: 'could not find the address, landmark needed', hi: 'पता नहीं मिला, लैंडमार्क चाहिए', hinglish: 'address nahi mila, landmark chahiye', ta: 'முகவரி கிடைக்கவில்லை, அடையாளம் தேவை' },
  default: { en: 'incomplete address', hi: 'पता अधूरा', hinglish: 'address adhoora', ta: 'முழுமையற்ற முகவரி' },
};
