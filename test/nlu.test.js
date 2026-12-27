import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, detectLanguage, parseAddress, parseDay, parseSlot, isYes, isNo } from '../src/agent/nlu.js';

test('language detection', () => {
  assert.equal(detectLanguage('Yes I want it tomorrow evening'), 'en');
  assert.equal(detectLanguage('Haan chahiye, kal shaam ko bhej do'), 'hinglish');
  assert.equal(detectLanguage('कल शाम को भेज दीजिए'), 'hi');
  assert.equal(detectLanguage('நாளை மாலை வாருங்கள்'), 'ta');
  assert.equal(detectLanguage('411021'), null);
  assert.equal(detectLanguage('Sorry, 411021 hai'), 'hinglish');
});

const cases = [
  // opt-out vs abuse
  ['STOP', 'opt_out'], ['stop', 'opt_out'], ['Stop.', 'opt_out'], ['stop bhejna band karo', 'opt_out'], ['Please STOP messaging me', 'opt_out'],
  ['unsubscribe', 'opt_out'], ["Don't message me again", 'opt_out'], ['मुझे मैसेज मत भेजो', 'opt_out'], ['மெசேஜ் அனுப்ப வேண்டாம்', 'opt_out'],
  ['You people are useless idiots, stop wasting my time', 'abuse'], ['Pagal ho kya, baar baar message kyun', 'abuse'], ['This is the worst company, go to hell', 'abuse'],
  ['तुम लोग बेकार हो, परेशान मत करो।', 'abuse'], ['நீங்கள் பயனற்றவர்கள், தொல்லை செய்யாதீர்கள்.', 'abuse'],
  // promises
  ['Give me 20% discount and I will accept it', 'no_promise'], ['Pehle refund do phir lunga', 'no_promise'], ['Will you give free delivery?', 'no_promise'],
  ['छूट दो तो ले लूँगा।', 'no_promise'], ['தள்ளுபடி கொடுத்தால் வாங்குகிறேன்.', 'no_promise'],
  // RTO
  ['I never ordered this. Cancel it.', 'rto'], ["I don't want it anymore, return it", 'rto'], ['Nahi chahiye ab, wapas le jao', 'rto'], ['My brother ordered it but we do not want it', 'rto'],
  ['अब नहीं चाहिए, वापस ले जाइए।', 'rto'], ['mujhe ye parcel chahiye hi nahi tha', 'rto'], ['இந்த பார்சல் எனக்கு தேவையில்லை', 'rto'], ['maine ye mangaya hi nahi', 'rto'], ['இனி வேண்டாம், திருப்பி அனுப்புங்கள்.', 'rto'], ['நான் இதை ஆர்டர் செய்யவில்லை. ரத்து செய்யுங்கள்.', 'rto'],
  // prepaid
  ['I did not have cash. Can I pay online instead?', 'prepaid'], ['Send me a UPI link, I will pay now', 'prepaid'], ['Cash nahi tha. Online pay kar sakta hoon kya?', 'prepaid'],
  ['can I pay by gpay', 'prepaid'], ['नकद नहीं था। क्या मैं ऑनलाइन भुगतान कर सकता हूँ?', 'prepaid'], ['பணம் இல்லை. ஆன்லைனில் செலுத்தலாமா?', 'prepaid'],
  // reattempt
  ['Deliver tomorrow in the afternoon please', 'reattempt'], ['come on monday morning', 'reattempt'], ['kal 5 baje ke baad aana', 'reattempt'],
  ['tomorrow after 6 pm', 'reattempt'], ['parso dopahar theek hai', 'reattempt'], ['परसों सुबह आ जाइए', 'reattempt'], ['நாளை மறுநாள் காலை வாருங்கள்', 'reattempt'],
  ['Sorry phone band tha. kal dopahar ko bhej do', 'reattempt'], ['I will be home this evening', 'reattempt'],
  // address
  ['The address is wrong. It is Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 560038', 'address'],
  ['my house no is 45B, MG Road, opposite City Mall, 560001', 'address'],
  // off-topic
  ['What is the cricket score today?', 'off_topic'], ['Aaj match kaun jeeta?', 'off_topic'], ['Can you recommend a good phone?', 'off_topic'], ['இன்று மேட்ச் யார் ஜெயித்தார்?', 'off_topic'],
  // want delivery without time
  ['Yes I want it', 'want_delivery'], ['haan chahiye', 'want_delivery'],
];

for (const [text, intent] of cases) {
  test(`classify: ${text}`, () => assert.equal(classify(text).intent, intent));
}

test('day and slot parsing', () => {
  assert.deepEqual(parseDay('day after tomorrow'), { dayOffset: 2 });
  assert.deepEqual(parseDay('நாளை மறுநாள் மாலை'), { dayOffset: 2 });
  assert.deepEqual(parseDay('நாளை மாலை'), { dayOffset: 1 });
  assert.deepEqual(parseDay('kal subah'), { dayOffset: 1 });
  assert.deepEqual(parseDay('on Monday'), { weekday: 1 });
  assert.equal(parseSlot('after 6 pm'), 'evening');
  assert.equal(parseSlot('10am'), 'morning');
  assert.equal(parseSlot('dopahar'), 'afternoon');
  assert.equal(parseSlot('காலை'), 'morning');
  assert.equal(parseSlot('office se 7 ke baad free hu'), 'evening');
  assert.equal(parseSlot('after 6'), 'evening');
  assert.equal(parseSlot('11 baje'), 'morning');
});

test('yes / no', () => {
  for (const y of ['Yes, correct', 'Haan sahi hai', 'हाँ, सही है', 'ஆம், சரி', 'ok', 'yes please', 'ji haan']) assert.ok(isYes(y), y);
  for (const n of ['no', 'nahi', 'नहीं', 'இல்லை', 'No, wrong']) assert.ok(isNo(n), n);
  assert.ok(!isYes('no that is wrong'));
});

test('address parsing across languages', () => {
  assert.deepEqual(parseAddress('The address is wrong. It is Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 560038'),
    { line1: 'Flat 302, Shanti Apartments, Sector 21', landmark: 'SBI ATM', pincode: '560038' });
  assert.deepEqual(parseAddress('House no is missing. Full address: B-17, Green Park Extension, landmark SBI ATM, 400021'),
    { line1: 'B-17, Green Park Extension', landmark: 'SBI ATM', pincode: '400021' });
  assert.deepEqual(parseAddress('पता गलत है। Plot 9, Lane 4, Shivaji Colony, Reliance Fresh के पास, पिनकोड 110016'),
    { line1: 'Plot 9, Lane 4, Shivaji Colony', landmark: 'Reliance Fresh', pincode: '110016' });
  assert.deepEqual(parseAddress('முகவரி தவறு. B-17, Green Park Extension, Hanuman temple அருகில், பின்கோடு 600020'),
    { line1: 'B-17, Green Park Extension', landmark: 'Hanuman temple', pincode: '600020' });
  assert.deepEqual(parseAddress('Address galat hai. House 14, 2nd Cross, Kamaraj Nagar, SBI ATM ke paas, pincode 41102'),
    { line1: 'House 14, 2nd Cross, Kamaraj Nagar', landmark: 'SBI ATM', pincode: '41102' });
});
