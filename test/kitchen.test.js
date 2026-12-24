import test from 'node:test';
import assert from 'node:assert/strict';
import { createReceptionist } from '../src/kitchen.js';
import { createSession } from '../src/session.js';

const now = () => Date.parse('2027-01-14T08:15:00Z'); // 15:15 in Vietnam
const full = { intent: 'book', date: '2027-01-14', time: '18:00', party: 4, name: 'Demo An', phone: '2025550142' };

function fakeBookings(rows) {
  return {
    find(code, phone) {
      const row = rows.get(code);
      return row?.phone === phone ? row : undefined;
    },
    used({ date, time }, skip) {
      return [...rows.values()].filter(r => r.date === date && r.time === time && r.code !== skip)
        .reduce((n, row) => n + row.party, 0);
    },
    save(draft, saved, capacity) {
      if (saved && rows.get(saved.code) !== saved) return { stale: true };
      const free = capacity - this.used(draft, saved?.code);
      if (draft.party > free) return { free };
      const booking = { ...draft, code: saved?.code ?? String(100000 + rows.size), revision: Symbol() };
      rows.set(booking.code, booking);
      return { booking };
    },
    cancel(saved) {
      return rows.get(saved.code) === saved && rows.delete(saved.code);
    },
  };
}

async function call(inputs, bookings = new Map(), clock = now) {
  const output = [], errors = [];
  const extract = typeof inputs === 'function' ? inputs : async () => inputs.shift();
  const respond = createReceptionist({ extract, bookings: fakeBookings(bookings), now: clock, fastLocal: false });
  const s = createSession({ respond, send: m => output.push(m), onError: (...e) => errors.push(e) });
  await s.onMessage({ type: 'setup', callSid: 'CAdemo' });
  output.length = 0;
  return {
    output, bookings, errors, close: s.close,
    speaker: (name, value) => s.onMessage({ type: 'info', name, value }),
    interrupt: () => s.onMessage({ type: 'interrupt', utteranceUntilInterrupt: 'Table for' }),
    async say(voicePrompt, lang = 'en') {
      await s.onMessage({ type: 'prompt', voicePrompt, lang, last: true });
      return output.at(-1)?.token;
    },
  };
}

test('an English first turn, Vietnamese change during readback, explicit confirmation, edit and cancellation', async () => {
  const c = await call([
    { intent: 'book', date: full.date, party: 4 },
    { intent: 'details', time: '18:00' },
    { intent: 'details', name: full.name },
    { intent: 'change', time: '19:00' },
    { intent: 'change', time: '20:00' },
    { intent: 'cancel' }, { intent: 'cancel' },
  ]);
  assert.match(await c.say('book a table for four tonight'), /What time/);
  assert.match(await c.say('six'), /demo name/);
  assert.match(await c.say('Demo An'), /contact number/);
  assert.match(await c.say(full.phone), /4.*January 14, 2027.*18:00.*Demo An.*2 0 2 5 5 5 0 1 4 2.*confirm/);
  assert.equal(c.bookings.size, 0);
  await c.interrupt();
  assert.match(await c.say('đổi sang 7 giờ', 'vi'), /4 người.*14 tháng 1.*19 giờ.*Demo An.*xác nhận/);
  assert.equal(c.bookings.size, 0);
  const response = await c.say('Đúng rồi!', 'vi');
  const [code] = c.bookings.keys();
  assert.match(code, /^\d{6}$/);
  assert.ok(response.includes(code.split('').join(' ')));
  assert.equal(c.bookings.get(code).time, '19:00');
  assert.match(await c.say('change to eight'), /20:00.*confirm/);
  assert.equal(c.bookings.get(code).time, '19:00');
  assert.match(await c.say('Yes, please!'), /updated/);
  assert.equal(c.bookings.get(code).time, '20:00');
  assert.match(await c.say('cancel it'), /Shall I cancel/);
  await c.say('no');
  assert.equal(c.bookings.size, 1);
  assert.match(await c.say('hủy bàn', 'vi'), /xác nhận hủy/);
  assert.match(await c.say('xác nhận', 'vi'), /đã hủy/);
  assert.equal(c.bookings.size, 0);
  assert.deepEqual(c.output.filter(m => m.type === 'language'), ['en-US', 'vi-VN', 'en-US', 'vi-VN']
    .map(ttsLanguage => ({ type: 'language', ttsLanguage })));
  assert.deepEqual(c.errors, []);
});

test('aborting a slow extraction retains the first request and suppresses stale output', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const seen = [];
  const c = await call(async (text, signal, context) => {
    seen.push([text, context.now]);
    if (seen.length === 1) {
      await gate;
      return { ...full, time: '21:00' };
    }
    return { intent: 'change', party: 4, date: full.date, time: '19:00' };
  });
  const old = c.say('đặt bàn bốn người cho tối nay', 'vi');
  await c.interrupt();
  const reply = await c.say('change to seven');
  release();
  await old;
  assert.deepEqual(seen[1], ['đặt bàn bốn người cho tối nay\nchange to seven', '2027-01-14T15:15']);
  assert.match(reply, /name/);
  assert.equal(c.output.filter(m => m.type === 'text').length, 1);
  assert.equal(c.bookings.size, 0);
});

test('rejects past, invalid, closed and over-capacity slots while keeping other fields', async () => {
  const c = await call([
    { ...full, date: '2027-01-13' }, { date: '2027-02-30' },
    { date: full.date, time: '14:00' }, { time: '22:00' }, { time: '19:30' },
    { time: '17:00', party: 9 }, { intent: 'change', time: '19:00' },
  ]);
  assert.match(await c.say('yesterday'), /past/);
  assert.match(await c.say('February 30'), /invalid/);
  assert.match(await c.say('today at two'), /passed/);
  assert.match(await c.say('ten pm'), /11 AM to 9 PM/);
  assert.match(await c.say('half past seven'), /on the hour/);
  assert.match(await c.say('nine guests at five'), /8 seats left/);
  assert.match(await c.say('change to seven'), /9.*19:00.*Demo An/);
  assert.equal(c.bookings.size, 0);
});

test('last available seats are rechecked at confirmation, freed by cancellation and never double counted', async () => {
  const store = new Map();
  const a = await call([{ ...full, party: 16 }, { intent: 'change', name: 'Mai' }, { intent: 'cancel' }], store);
  const b = await call([full, { time: full.time }], store);
  await a.say('sixteen'); await b.say('four');
  await a.say('confirm');
  assert.match(await b.say('yes'), /0 seats/);
  await a.say('change the name to Mai');
  assert.match(await a.say('yes'), /updated/);
  assert.equal(store.size, 1);
  await a.say('cancel'); await a.say('confirm');
  await b.say('six'); await b.say('yes');
  assert.equal(store.size, 1);
  assert.equal([...store.values()][0].party, 4);
});

test('invalid guest details cannot be confirmed and a slot can expire during readback', async () => {
  let ms = now();
  const c = await call([{ ...full, party: 0, name: '**', phone: '12' }, { party: 4 }, { name: 'Lan' }], new Map(), () => ms);
  assert.match(await c.say('zero guests'), /one to sixteen/);
  assert.match(await c.say('four'), /name/);
  assert.match(await c.say('Lan'), /contact number/);
  assert.match(await c.say(full.phone), /confirm/);
  ms += 3 * 3600000;
  assert.match(await c.say('yes'), /passed/);
  assert.equal(c.bookings.size, 0);
});

test('another call needs both code and matching contact number to cancel', async () => {
  const a = await call([full]);
  await a.say('reserve'); await a.say('yes');
  const [code] = a.bookings.keys();
  const b = await call([{ intent: 'cancel', code }, { phone: '2025550100' },
    { intent: 'cancel', code, phone: full.phone }], a.bookings);
  assert.match(await b.say('cancel with code'), /phone number/);
  assert.doesNotMatch(await b.say('wrong phone'), /Demo An/);
  assert.equal(a.bookings.size, 1);
  assert.match(await b.say('cancel with both'), /Shall I cancel/);
  await b.say('yes');
  assert.equal(a.bookings.size, 0);
});

test('menu and hours are bilingual, priced in euros and independent of the draft', async () => {
  const c = await call([{ intent: 'book', date: full.date, party: 4 }, { intent: 'hours' },
    { intent: 'menu' }, { intent: 'more' }, { intent: 'more' }, { intent: 'menu', dish: 2 },
    { time: '19:00', name: 'Lan', phone: full.phone }]);
  await c.say('đặt bàn 4 người tối nay', 'vi');
  assert.match(await c.say('hours'), /11 AM to 10 PM/);
  assert.match(await c.say('thực đơn', 'vi'), /Phở bò 12 euro/);
  assert.match(await c.say('more'), /Chicken rice 11 euros/);
  assert.match(await c.say('more'), /Coconut pudding 5 euros/);
  assert.match(await c.say('how much is beef pho'), /Beef pho 12 euros/);
  assert.match(await c.say('seven, Lan and phone'), /4.*January 14.*19:00.*Lan/);
  assert.doesNotMatch(JSON.stringify(c.output), /VND|₫|[*#]/);
});


test('a confirmed change from another call invalidates a pending cancellation', async () => {
  const a = await call([full, { intent: 'cancel' }]);
  await a.say('reserve');
  await a.say('yes');
  const [code] = a.bookings.keys();
  await a.say('cancel it');
  const b = await call([{ intent: 'change', code, phone: full.phone, time: '20:00' }], a.bookings);
  await b.say('please move my table to eight');
  assert.match(await b.say('yes'), /updated/);
  assert.match(await a.say('yes'), /booking has changed/);
  assert.equal(a.bookings.get(code).time, '20:00');
});

test('a caller interrupting an approved write sees the committed booking before making changes', async () => {
  const rows = new Map();
  const bookings = fakeBookings(rows);
  let finish;
  const gate = new Promise(resolve => { finish = resolve; });
  const save = bookings.save.bind(bookings);
  bookings.save = async (...args) => { await gate; return save(...args); };
  const turns = [full, { intent: 'change', time: '19:00' }];
  const respond = createReceptionist({ extract: async () => turns.shift(), bookings, now });
  const first = new AbortController();
  await Array.fromAsync(respond('reserve', first.signal, 'en-US'));
  const approved = Array.fromAsync(respond('yes', first.signal, 'en-US'));
  first.abort();
  const next = Array.fromAsync(respond('change to seven', new AbortController().signal, 'en-US'));
  finish();
  await approved;
  assert.match((await next)[0], /19:00.*confirm/);
  assert.equal(rows.size, 1);
  assert.equal([...rows.values()][0].time, '18:00');
});

const initial = { intent: 'book', party: 4, date: full.date, time: '18:00', spokenLanguage: 'vi' };

test('a free-form time correction during the name question keeps the draft despite an incorrect STT tag', async () => {
  const seen = [];
  const turns = [initial, { intent: 'change', time: '19:00', spokenLanguage: 'vi' },
    { intent: 'details', name: 'Lan', spokenLanguage: 'neutral' }];
  const c = await call(async (text, signal, context) => {
    seen.push({ text, ...context });
    return turns.shift();
  });
  assert.match(await c.say('Đặt bàn cho bốn người lúc sáu giờ tối', 'vi'), /xin tên/);
  await c.interrupt();
  assert.match(await c.say('đổi sang 7h', 'en'), /19 giờ.*xin tên/);
  assert.equal(seen[1].text, 'đổi sang 7h');
  assert.equal(seen[1].expected, 'name');
  assert.equal(seen[1].languageHint, 'vi');
  assert.deepEqual(seen[1].draft, { party: 4, date: full.date, time: '18:00', hasName: false, hasPhone: false });
  assert.match(await c.say('Lan', 'en'), /số liên hệ/);
  assert.match(await c.say(full.phone, 'en'), /4 người.*14 tháng 1.*19 giờ.*Lan.*xác nhận/);
  assert.equal(c.bookings.size, 0);
  await c.say('xác nhận', 'vi');
  assert.equal([...c.bookings.values()][0].time, '19:00');
  assert.deepEqual(c.output.filter(m => m.type === 'language'), []);
  assert.deepEqual(c.errors, []);
});

test('a caller can correct several fields, switch languages or ask to replace an unspecified value at any step', async () => {
  const seen = [];
  const turns = [initial,
    { intent: 'change', needsValue: 'time', spokenLanguage: 'vi' },
    { intent: 'details', name: 'Mai', spokenLanguage: 'neutral' },
    { intent: 'change', party: 6, date: '2027-01-15', time: '13:00', spokenLanguage: 'en' },
    { intent: 'change', needsValue: 'name', spokenLanguage: 'vi' },
    { intent: 'details', name: 'An', spokenLanguage: 'neutral' },
    { intent: 'change', needsValue: 'party', spokenLanguage: 'en' },
    { intent: 'details', party: 3, spokenLanguage: 'en' },
  ];
  const c = await call(async (text, signal, context) => {
    seen.push(context);
    return turns.shift();
  });
  await c.say('đặt bàn 4 người lúc sáu giờ tối', 'vi');
  assert.match(await c.say('Cho mình chọn giờ khác', 'en'), /mấy giờ/);
  assert.match(await c.say('8h', 'en'), /20 giờ.*xin tên/);
  await c.say('Mai', 'en');
  await c.interrupt();
  assert.match(await c.say('Actually make it six people tomorrow at one in the afternoon', 'vi'),
    /6 guests.*January 15.*13:00.*contact number/);
  assert.equal(seen.at(-1).expected, 'phone');
  assert.equal(seen.at(-1).draft.time, '20:00');
  assert.equal(seen.at(-1).draft.hasName, true);
  assert.ok(!JSON.stringify(seen.at(-1).draft).includes('Mai'));
  assert.match(await c.say('sua lai ten giup minh', 'en'), /xin tên/);
  await c.say('An', 'en');
  assert.match(await c.say(full.phone, 'en'), /6 người.*15 tháng 1.*13 giờ.*An.*xác nhận/);
  assert.match(await c.say('Actually the party size changed', 'vi'), /How many guests/);
  assert.match(await c.say('three', 'en'), /3.*January 15.*13:00.*An.*confirm/);
  assert.equal(c.bookings.size, 0);
  await c.say('yes');
  assert.equal([...c.bookings.values()][0].party, 3);
  assert.deepEqual(c.output.filter(m => m.type === 'language').map(m => m.ttsLanguage), ['en-US', 'vi-VN', 'en-US']);
  assert.deepEqual(c.errors, []);
});

test('numeric time corrections at the name step recheck minutes, past times and capacity without model calls', async () => {
  const c = await call([initial], new Map([['123456', { ...full, code: '123456', time: '19:00', party: 16 }]]));
  await c.say('đặt bàn lúc sáu giờ tối', 'vi');
  assert.match(await c.say('7h30'), /giờ tròn/);
  assert.match(await c.say('22:00'), /giờ tròn/);
  assert.match(await c.say('14h'), /14 giờ hôm nay đã qua/);
  assert.match(await c.say('7h'), /còn 0 chỗ/);
  assert.match(await c.say('8'), /20 giờ.*xin tên/);
  assert.equal(c.bookings.size, 1);
  assert.deepEqual(c.errors, []);
});

test('an unclear edit needs clarification and a verified lookup phone never becomes the new contact', async () => {
  const a = await call([full, { intent: 'change' }]);
  await a.say('reserve');
  assert.match(await a.say('Wait, I need to fix something'), /like to change/);
  assert.match(await a.say('yes'), /confirm/);
  assert.equal(a.bookings.size, 0);
  await a.say('yes');
  const [code] = a.bookings.keys();
  const b = await call([{ intent: 'change', needsValue: 'phone', code }], a.bookings);
  assert.match(await b.say('Change my contact number for this code'), /phone number did you use/);
  assert.match(await b.say(full.phone), /fictional number/);
  assert.match(await b.say('2025550100'), /2 0 2 5 5 5 0 1 0 0.*confirm/);
  assert.equal(a.bookings.get(code).phone, full.phone);
  await b.say('yes');
  assert.equal(a.bookings.get(code).phone, '2025550100');
});


test('Gemini decides when a confirmed caller is done, including short replies and a language switch', async () => {
  for (const [words, language, farewell] of [['Không', 'vi', /Hẹn gặp lại/], ['I am all set, cheers', 'en', /Thanks for calling/]]) {
    const contexts = [];
    const c = await call(async (text, signal, context) => {
      contexts.push([text, context.expected]);
      return contexts.length === 1 ? full : { intent: 'finish', spokenLanguage: language };
    });
    await c.say('reserve');
    assert.match(await c.say('yes'), /code.*anything else/i);
    assert.match(await c.say(words), farewell);
    assert.deepEqual(contexts[1], [words, 'more help']);
    assert.equal(c.output.at(-1).interruptible, false);
    await c.speaker('agentSpeaking', false);
    assert.equal(c.output.at(-1).type, 'end');
    assert.equal(c.bookings.size, 1);
  }
});

test('after playback, two independent ten-second waits lead to one reminder and a completed goodbye', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tick = ms => t.mock.timers.tick(ms);
  const c = await call([full]);
  await c.say('reserve');
  tick(30000);
  assert.match(c.output.at(-1).token, /confirm/);
  assert.match(await c.say('xác nhận', 'vi'), /Mã đặt bàn.*hỗ trợ/);
  await c.speaker('agentSpeaking', true);
  tick(11000);
  assert.match(c.output.at(-1).token, /Mã đặt bàn/);
  for (const reply of [/còn ở đó/, /Hẹn gặp lại/]) {
    await c.speaker('agentSpeaking', false);
    const size = c.output.length;
    tick(9999);
    assert.equal(c.output.length, size);
    tick(1);
    assert.match(c.output.at(-1).token, reply);
    await c.speaker('agentSpeaking', true);
    tick(2000);
  }
  await c.speaker('agentSpeaking', false);
  tick(30000);
  assert.equal(c.output.at(-1).type, 'end');
  assert.equal(c.output.filter(m => m.type === 'end').length, 1);
  assert.equal(c.bookings.size, 1);
});

test('speech prevents timeout and a new request takes priority over thanks, even after a reminder', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tick = ms => t.mock.timers.tick(ms);
  const c = await call([full, { intent: 'help', spokenLanguage: 'en' },
    { intent: 'change', time: '20:00', spokenLanguage: 'vi' }]);
  await c.say('reserve');
  await c.say('yes');
  await c.speaker('agentSpeaking', false);
  tick(10000);
  assert.match(c.output.at(-1).token, /still there/);
  await c.speaker('agentSpeaking', false);
  tick(9900);
  await c.speaker('clientSpeaking', true);
  tick(15000);
  assert.match(await c.say('yes'), /What else/);
  await c.interrupt();
  assert.match(await c.say('Cảm ơn, mà cho mình dời lại hai tiếng nhé'), /20 giờ.*xác nhận/);
  tick(40000);
  assert.match(c.output.at(-1).token, /xác nhận/);
  assert.equal([...c.bookings.values()][0].time, '18:00');
  await c.say('xác nhận', 'vi');
  assert.match(c.output.at(-1).token, /đổi bàn.*hỗ trợ/);
  c.close();
  const size = c.output.length;
  tick(60000);
  assert.equal(c.output.length, size);
});


test('missing playback events still lead to a reminder, a goodbye and a single end', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const c = await call([full]);
  await c.say('reserve');
  await c.say('yes');
  t.mock.timers.tick(25000);
  assert.match(c.output.at(-1).token, /still there/);
  t.mock.timers.tick(20000);
  assert.match(c.output.at(-1).token, /Thanks for calling/);
  t.mock.timers.tick(8000);
  assert.equal(c.output.at(-1).type, 'end');
  assert.equal(c.bookings.size, 1);
});

test('specific menu invitation accepts yes without committing or guessing details', async () => {
  const c = await call([{ intent: 'menu', dish: 2 }, { intent: 'details', party: 4, date: full.date, time: full.time }]);
  assert.match(await c.say('phở bò bao nhiêu tiền', 'vi'), /12 euro.*đặt bàn/);
  assert.match(await c.say('Đúng rồi', 'vi'), /mấy người/);
  assert.equal(c.bookings.size, 0);
  assert.match(await c.say('bốn người tối nay lúc sáu giờ', 'vi'), /tên/);
  assert.equal(c.bookings.size, 0);
  c.close();
});

test('repeat on a later call authenticates code and phone and only reads the booking', async () => {
  const rows = new Map([['123456', { ...full, code: '123456', revision: 'r1' }]]);
  const c = await call([{ intent: 'repeat' }, { intent: 'details', phone: '2025550199' }], rows);
  assert.match(await c.say('check my reservation'), /six digit code/);
  assert.match(await c.say('123456'), /phone number/);
  assert.match(await c.say('my number is 2025550199'), /could not match/);
  assert.match(await c.say('123456'), /phone number/);
  const reply = await c.say(full.phone);
  assert.match(reply, /Table for 4.*18:00.*Your code is 1 2 3 4 5 6/);
  assert.equal(rows.get('123456').revision, 'r1');
  c.close();
});

test('availability question across turns asks date and time, reads actual occupancy and offers booking', async () => {
  const rows = new Map([['123456', { ...full, code: '123456', party: 6 }]]);
  const c = await call([
    { intent: 'availability' }, { intent: 'details', date: full.date },
    { intent: 'availability', party: 3, time: '18:00' }
  ], rows);
  assert.match(await c.say('Do you have a table?'), /What day/);
  assert.match(await c.say('today'), /What time/);
  assert.match(await c.say('six pm for three'), /10 seats.*Would you like to book/);
  assert.match(await c.say('yes'), /demo name/);
  assert.equal(rows.size, 1);
  c.close();
});

test('full slots offer only genuinely available future alternatives; never book one automatically', async () => {
  const rows = new Map([
    ['123456', { ...full, code: '123456', party: 16 }],
    ['234567', { ...full, code: '234567', party: 16, time: '19:00' }],
  ]);
  const c = await call([{ intent: 'book', party: 4, date: full.date, time: full.time }], rows);
  const answer = await c.say('Book a table for four at six');
  assert.match(answer, /0 seats left/);
  assert.match(answer, /17:00/);
  assert.doesNotMatch(answer, /19:00/);
  assert.equal(rows.size, 2);
  c.close();
});

test('unrelated speech keeps missing field; noise and weak acknowledgments never commit', async () => {
  const c = await call([
    { intent: 'book', date: full.date, time: full.time, party: full.party },
    { intent: 'smalltalk' }, { intent: 'details', name: full.name },
    { intent: 'unclear', phone: '2025550142', party: 16 },
    { intent: 'other', time: '21:00', name: 'Wrong' }
  ]);
  assert.match(await c.say('đặt bàn', 'vi'), /tên/);
  assert.match(await c.say('Hôm nay bạn khỏe không', 'vi'), /trò chuyện.*tên/);
  assert.match(await c.say('Demo An', 'vi'), /số liên hệ/);
  assert.match(await c.say('tiếng nhiễu', 'vi'), /chưa nghe rõ.*số điện thoại/);
  assert.match(await c.say(full.phone, 'vi'), /4 người.*18 giờ.*xác nhận/);
  assert.match(await c.say('dạ', 'vi'), /chưa nghe rõ.*18 giờ.*xác nhận/);
  assert.equal(c.bookings.size, 0);
  assert.match(await c.say('Nói về bóng đá', 'vi'), /chỉ hỗ trợ.*18 giờ.*xác nhận/);
  assert.equal(c.bookings.size, 0);
  assert.match(await c.say('xác nhận', 'vi'), /thành công/);
  assert.equal([...c.bookings.values()][0].party, 4);
  assert.equal([...c.bookings.values()][0].time, '18:00');
  c.close();
});

test('unrelated question while cancellation is pending repeats cancellation, not edit or save', async () => {
  const c = await call([full, { intent: 'cancel' }, { intent: 'other', party: 16 }]);
  await c.say('book'); await c.say('confirm');
  assert.match(await c.say('cancel'), /Shall I cancel/);
  assert.match(await c.say('tell me a joke'), /only help.*Shall I cancel/);
  assert.equal(c.bookings.size, 1);
  assert.match(await c.say('yes'), /cancelled/);
  assert.equal(c.bookings.size, 0);
  c.close();
});

test('restaurant information is grounded and does not promise actual staff, address or allergy safety', async () => {
  const c = await call([
    { intent: 'restaurant_info', topic: 'vegetarian' },
    { intent: 'restaurant_info', topic: 'allergies' },
    { intent: 'restaurant_info', topic: 'location' },
    { intent: 'restaurant_info', topic: 'seating' },
    { intent: 'restaurant_info', topic: 'handoff' },
  ]);
  assert.match(await c.say('vegetarian?'), /vegetarian pho/);
  assert.match(await c.say('peanut allergy'), /cannot verify/);
  assert.match(await c.say('where are you'), /no real address/);
  assert.match(await c.say('high chair'), /cannot confirm/);
  assert.match(await c.say('staff please'), /not connected to a real staff/);
  assert.equal(c.bookings.size, 0);
  c.close();
});

test('repeated irrelevant or abusive requests are bounded, and valid requests reset the counter', async () => {
  const c = await call([
    { intent: 'other' }, { intent: 'abuse' }, { intent: 'hours' },
    { intent: 'other' }, { intent: 'abuse' }, { intent: 'other' }
  ]);
  assert.match(await c.say('unrelated'), /only help/);
  assert.match(await c.say('rude words'), /respectful.*end the call shortly/);
  assert.match(await c.say('hours'), /11 AM to 10 PM/);
  assert.match(await c.say('unrelated again'), /only help/);
  assert.match(await c.say('rude again'), /respectful/);
  await c.say('unrelated a third time');
  assert.match(c.output.at(-1).token, /Thanks for calling/);
  assert.equal(c.bookings.size, 0);
  c.close();
});

test('availability check during pending approval is read only then explicitly repeats original booking', async () => {
  const c = await call([full, { intent: 'availability', date: full.date, time: '20:00' }]);
  assert.match(await c.say('book for four at six'), /18:00.*confirm/);
  const reply = await c.say('is eight available');
  assert.match(reply, /16 seats available.*18:00.*confirm/);
  assert.equal(c.bookings.size, 0);
  await c.say('confirm');
  assert.equal([...c.bookings.values()][0].time, '18:00');
  c.close();
});

test('checking another time over multiple turns does not mutate a booking or approve a pending edit', async () => {
  const c = await call([
    full, { intent: 'availability' }, { intent: 'details', date: full.date },
    { intent: 'details', time: '20:00' }
  ]);
  await c.say('book');
  assert.match(await c.say('any other availability?'), /What day/);
  assert.match(await c.say('today'), /What time/);
  assert.match(await c.say('eight'), /16 seats available.*18:00.*confirm/);
  assert.equal(c.bookings.size, 0);
  assert.match(await c.say('confirm'), /confirmed/);
  assert.equal([...c.bookings.values()][0].time, '18:00');
  c.close();
});

test('cancelling remains pending across an interrupted readback but weak consent never deletes', async () => {
  const c = await call([full, { intent: 'cancel' }]);
  await c.say('book'); await c.say('confirm');
  assert.match(await c.say('cancel'), /Shall I cancel/);
  assert.match(await c.say('okay'), /repeat it.*Shall I cancel/);
  assert.equal(c.bookings.size, 1);
  assert.match(await c.say('confirm'), /cancelled/);
  assert.equal(c.bookings.size, 0);
  c.close();
});

test('production local FAQ shortcuts eliminate model calls and use neutral polite Vietnamese address', async () => {
  let calls = 0;
  const respond = createReceptionist({ bookings: fakeBookings(new Map()), now,
    extract: async () => { calls++; throw new Error('read-only FAQs should be local'); } });
  const say = async (text, lang = 'vi-VN') => (await Array.fromAsync(respond(text, new AbortController().signal, lang)))
    .filter(x => typeof x === 'string').join('');
  assert.match(await say('Anh hỏi quán mở cửa lúc mấy giờ'), /^Dạ, quán em.*11 giờ.*21 giờ ạ/);
  assert.match(await say('Phở bò bao nhiêu tiền'), /Dạ, phở bò bên em giá 12 euro.*quý khách muốn đặt bàn/i);
  assert.match(await say('what time do you close','en-US'), /We open daily.*10 PM/);
  assert.equal(calls,0);
});

test('fast exact party answer, contact-only capacity cache and compound safety preserve final authorization', async () => {
  let calls = 0, reads = 0;
  const rows = new Map(), book = fakeBookings(rows);
  const counted = {...book, used(...args) { reads++; return book.used(...args); }};
  const respond = createReceptionist({ bookings: counted, now, extract: async text => {
    calls++;
    if (text.includes('đặt bàn')) return { intent: 'book', date: full.date, time: full.time, spokenLanguage:'vi' };
    if (text.includes('tên')) return { intent: 'details', name: full.name, spokenLanguage:'vi' };
    if (text.toLowerCase().includes('đổi')) return { intent: 'change', party: 5, time:'20:00', spokenLanguage:'vi' };
    throw Error('unexpected '+text);
  }});
  const say = async text => (await Array.fromAsync(respond(text,new AbortController().signal,'vi-VN'))).filter(x=>typeof x==='string').join('');
  assert.match(await say('Anh muốn đặt bàn tối nay'), /em xin hỏi quý khách có mấy người/i);
  const beforeParty = calls;
  assert.match(await say('4 người'), /tên/);
  assert.equal(calls,beforeParty);
  const beforeContact = reads;
  assert.match(await say('tên là Demo An'), /số liên hệ/);
  assert.equal(reads,beforeContact); // same slot and party; contact-only turn
  assert.match(await say(full.phone), /em xin nhắc lại.*4 người.*18 giờ.*quý khách xác nhận/i);
  assert.equal(reads,beforeContact);
  assert.equal(rows.size,0);
  assert.match(await say('Đổi sang 20 giờ và 5 người'), /5 người.*20 giờ.*xác nhận/);
  assert.ok(reads>beforeContact);
  assert.equal(rows.size,0);
  assert.match(await say('xác nhận'), /em đã đặt bàn.*thành công/);
  assert.equal([...rows.values()][0].party,5);
  assert.equal([...rows.values()][0].time,'20:00');
});

test('local menu pattern never consumes a compound or corrective request', async () => {
  let extracted;
  const respond = createReceptionist({ bookings: fakeBookings(new Map()), now,
    extract: async text => { extracted=text; return {intent:'book',party:3,date:full.date,time:'18:00',spokenLanguage:'vi'}; } });
  const res = await Array.fromAsync(respond('Phở bò bao nhiêu tiền và đặt bàn ba người',new AbortController().signal,'vi-VN'));
  assert.equal(extracted,'Phở bò bao nhiêu tiền và đặt bàn ba người');
  assert.match(res.at(-1),/tên/);
});

test('cached availability cannot overbook if another caller reserves before confirmation', async () => {
  let calls=0; const rows=new Map();
  const respond=createReceptionist({bookings:fakeBookings(rows),now,extract:async text=>{
    calls++;
    if(text==='reserve')return {intent:'book',party:4,date:full.date,time:full.time,spokenLanguage:'en'};
    if(text==='Demo An')return {intent:'details',name:full.name,spokenLanguage:'en'};
    throw Error(text);
  }});
  const say=async text=>(await Array.fromAsync(respond(text,new AbortController().signal,'en-US'))).filter(x=>typeof x==='string').join('');
  assert.match(await say('reserve'),/demo name/);
  rows.set('other',{...full,party:16,code:'other',revision:'r'});
  assert.match(await say('Demo An'),/contact number/);
  assert.match(await say(full.phone),/confirm/);
  assert.match(await say('yes'),/0 seats left/);
  assert.equal(rows.size,1);
  assert.equal(calls,2);
});

test('polite address adjustment does not alter a caller name inside readback', async () => {
  const rows=new Map();
  const respond=createReceptionist({bookings:fakeBookings(rows),now,extract:async ()=>({...full,name:'Bạn An',spokenLanguage:'vi'})});
  const answer=(await Array.fromAsync(respond('Anh muốn đặt bàn',new AbortController().signal,'vi-VN'))).filter(x=>typeof x==='string').join('');
  assert.match(answer,/tên Bạn An/);
  assert.match(answer,/Quý khách xác nhận/);
  assert.equal(rows.size,0);
});

test('all callers receive the same quý khách honorific regardless of self-address', async () => {
  const make = () => createReceptionist({bookings:fakeBookings(new Map()), now, extract:async ()=>({...full,spokenLanguage:'vi'})});
  const outputs=[];
  for(const text of ['Anh muốn đặt bàn','Chị muốn đặt bàn','Tôi muốn đặt bàn']){
    const response=(await Array.fromAsync(make()(text,new AbortController().signal,'vi-VN'))).filter(x=>typeof x==='string').join('');
    assert.match(response,/Dạ, em xin nhắc lại.*Quý khách xác nhận/);
    assert.doesNotMatch(response,/Anh xác nhận|Chị xác nhận|Mình xác nhận/);
    outputs.push(response);
  }
  assert.equal(new Set(outputs).size,1);
});

test('friendly Vietnamese confirmation is spoken only after real save and preserves code', async () => {
  const c = await call([full]);
  const draft = await c.say('Đặt bàn tối nay', 'vi');
  assert.match(draft, /Quý khách xác nhận/);
  assert.equal(c.bookings.size, 0);
  const reply = await c.say('xác nhận', 'vi');
  assert.match(reply, /em đã đặt bàn thử thành công rồi ạ/i);
  assert.match(reply, /Mã đặt bàn là 1 0 0 0 0 0/);
  assert.equal(c.bookings.size, 1);
  c.close();
});

test('Vietnamese customer interrupts name question for menu; wrong STT and model labels cannot switch voice or lose draft', async () => {
  const rows = new Map(), seen = [], out = [];
  const respond = createReceptionist({bookings:fakeBookings(rows), now,
    extract: async (text, signal, ctx) => {
      seen.push({text, ...ctx});
      if (text === 'Đặt bàn bốn người lúc sáu giờ tối') return {...initial, spokenLanguage:'vi'};
      if (text === 'Cho anh hỏi menu có món gì ngon?') return {intent:'menu', spokenLanguage:'en'};
      if (text === 'Alex') return {intent:'details', name:'Alex', spokenLanguage:'en'};
      if (text === 'Would you tell me your opening hours?') return {intent:'hours', spokenLanguage:'vi'};
      if (text === 'Quán có phở bò không?') return {intent:'menu',dish:2,spokenLanguage:'en'};
      throw Error('unexpected '+text);
    }});
  const s=createSession({respond,send:m=>out.push(m)});
  await s.onMessage({type:'setup',callSid:'CAregression'});
  out.length=0;
  const say = async (voicePrompt, lang='en') => {
    await s.onMessage({type:'prompt',voicePrompt,lang,last:true});
    return out.at(-1).token;
  };
  assert.match(await say('Đặt bàn bốn người lúc sáu giờ tối'),/xin tên/);
  await s.onMessage({type:'interrupt',utteranceUntilInterrupt:'Quý khách cho em xin tên'});
  assert.match(await say('Cho anh hỏi menu có món gì ngon?'),/Phở bò.*xin tên/);
  assert.match(await say('menu'),/Phở bò.*xin tên/);
  assert.deepEqual(seen.at(-1).draft,{party:4,date:full.date,time:full.time,hasName:false,hasPhone:false});
  assert.match(await say('Alex'),/số liên hệ/);
  assert.equal(out.filter(m=>m.type==='language').length,0);
  assert.match(await say('Would you tell me your opening hours?','vi'),/We open daily.*contact number/);
  assert.match(await say('Quán có phở bò không?','en'),/phở bò.*số điện thoại/i);
  assert.match(await say(full.phone,'en'),/4 người.*18 giờ.*Alex.*xác nhận/);
  assert.deepEqual(out.filter(m=>m.type==='language').map(m=>m.ttsLanguage),['en-US','vi-VN']);
  assert.equal(rows.size,0);
  assert.match(await say('xác nhận','en'),/Mã đặt bàn/);
  assert.equal(rows.size,1);
  assert.deepEqual({...rows.values().next().value,revision:undefined,code:undefined},
    {date:full.date,time:full.time,party:4,name:'Alex',phone:full.phone,revision:undefined,code:undefined});
  s.close();
});

test('mid-dialogue questions and corrections resume any missing field, not only the menu/name example', async () => {
  const cases = [
    [{party:4,date:full.date,time:full.time}, 'Quán mở cửa giờ nào vậy?', {intent:'hours'}, /mở cửa.*xin tên/],
    [{party:4,date:full.date,time:full.time,name:'Alex'}, 'Bên quán có món chay không?', {intent:'restaurant_info',topic:'vegetarian'}, /phở chay.*số điện thoại/],
    [{party:4,date:full.date}, 'Quán mình nằm ở đâu?', {intent:'restaurant_info',topic:'location'}, /địa chỉ.*mấy giờ/],
    [{party:4,date:full.date,time:full.time}, '19 giờ có còn bàn cho hai người không?', {intent:'availability',date:full.date,time:'19:00',party:2}, /còn 16 chỗ.*xin tên/],
    [{party:4,date:full.date,time:full.time,name:'Alex'}, 'Đổi sang bảy giờ tối giúp em', {intent:'change',time:'19:00'}, /19 giờ.*số liên hệ/],
    [{party:4,date:full.date,time:full.time}, 'Hôm nay ngoài trời đẹp quá', {intent:'other'}, /chỉ hỗ trợ.*xin tên/],
    [{party:4,date:full.date,time:full.time,name:'Alex'}, 'Món này có gây dị ứng không?', {intent:'restaurant_info',topic:'allergies'}, /chưa có thông tin.*số điện thoại/],
  ];
  for (const [draft, question, intent, expected] of cases) {
    const c=await call([{intent:'book',spokenLanguage:'vi',...draft},{...intent,spokenLanguage:'en'}]);
    await c.say('Em cần đặt một bàn', 'vi');
    await c.interrupt();
    const reply=await c.say(question,'en');
    assert.match(reply,expected,question);
    assert.equal(c.output.filter(m=>m.type==='language').length,0,question);
    assert.equal(c.bookings.size,0,question);
    c.close();
  }
});

test('natural affirmations with self-reference and repeated words approve once and only speak receipt', async () => {
  for(const phrase of ['anh xác nhận','Dạ, tôi xác nhận thông tin này','chị đồng ý nhé','Đúng rồi, xác nhận','yes, I confirm','mình chốt']) {
    const c=await call([{...full,spokenLanguage:'vi'}]);
    assert.match(await c.say('Đặt bàn bốn người', 'vi'), /Quý khách xác nhận/);
    assert.equal(c.bookings.size,0,phrase);
    const reply=await c.say(phrase, phrase.startsWith('yes')?'en':'vi');
    assert.match(reply,/Mã đặt bàn|Your code/);
    assert.doesNotMatch(reply,/Quý khách xác nhận|Shall I confirm|Demo An|2 0 2 5 5 5 0 1 4 2/);
    assert.equal(c.bookings.size,1,phrase);
    const repeat=await c.say('anh xác nhận','vi');
    assert.match(repeat,/đã lưu đặt bàn.*Mã đặt bàn/);
    assert.doesNotMatch(repeat,/Demo An|Quý khách xác nhận/);
    assert.equal(c.bookings.size,1);
    c.close();
  }
});

test('semantic answers are judged against active approval, never commit mixed, unrelated, conditional, wrong-target, or question', async () => {
  const samples=[
    ['Hôm nay trời đẹp quá',{intent:'confirm',confirmationTarget:'save'},false],
    ['Anh xác nhận nhưng muốn dời sang 7 giờ',{intent:'change',time:'19:00'},false],
    ['Anh chưa đồng ý',{intent:'confirm',confirmationTarget:'save'},false],
    ['OK nha',{intent:'confirm',confirmationTarget:'save'},false],
    ['Anh xác nhận?',{intent:'confirm',confirmationTarget:'save'},false],
    ['Nếu còn chỗ thì anh đồng ý',{intent:'confirm',confirmationTarget:'save'},false],
    ['Anh đồng ý hủy bàn này',{intent:'confirm',confirmationTarget:'cancel'},false],
    ['Quán có món chay không?',{intent:'restaurant_info',topic:'vegetarian'},false],
    ['Mọi thông tin em vừa đọc đều chính xác, cứ tiến hành giúp anh',{intent:'confirm',confirmationTarget:'save'},true],
    ['Anh nhất trí với toàn bộ thông tin em vừa nói',{intent:'confirm',confirmationTarget:'save'},true]
  ];
  for(const [phrase,decision,approve] of samples) {
    const seen=[];
    const c=await call(async (txt,sig,ctx)=>{
      seen.push(ctx);
      return seen.length===1?{...full,spokenLanguage:'vi'}:{...decision,spokenLanguage:'vi'};
    });
    await c.say('Đặt bàn bốn người','vi');
    const reply=await c.say(phrase,'vi');
    assert.equal(c.bookings.size,Number(approve),phrase);
    if(!['Anh xác nhận?','OK nha'].includes(phrase)) assert.equal(seen.at(-1).pendingAction,'save',phrase);
    if(approve) assert.match(reply,/Mã đặt bàn/);
    else assert.match(reply,/xác nhận|món chay|phở chay/);
    if(decision.intent==='change') {
      assert.match(reply,/19 giờ/);assert.match(await c.say('anh xác nhận','vi'),/Mã đặt bàn/);
      assert.equal([...c.bookings.values()][0].time,'19:00');
    }
    c.close();
  }
});

test('semantic approval cannot create a booking without the active question and must match cancellation target',async()=>{
  const c=await call([{intent:'confirm',confirmationTarget:'save',spokenLanguage:'vi'}]);
  assert.match(await c.say('Anh nhất trí với thông tin','vi'),/chưa nghe rõ/);
  assert.equal(c.bookings.size,0);c.close();
  const d=await call([{...full,spokenLanguage:'vi'},{intent:'cancel',spokenLanguage:'vi'},
    {intent:'confirm',confirmationTarget:'save',spokenLanguage:'vi'},{intent:'confirm',confirmationTarget:'cancel',spokenLanguage:'vi'}]);
  await d.say('Đặt bàn','vi');await d.say('anh xác nhận','vi');
  assert.match(await d.say('Anh muốn hủy bàn','vi'),/xác nhận hủy/);
  assert.match(await d.say('Anh nhất trí với thông tin','vi'),/xác nhận hủy/);
  assert.equal(d.bookings.size,1);
  assert.match(await d.say('Anh đồng ý hủy bàn này','vi'),/đã hủy/);
  assert.equal(d.bookings.size,0);d.close();
});

test('a semantically unrelated or ambiguous answer cannot become a booking field or approval', async () => {
  const c=await call([
    {...initial,relation:'new_request'},
    {intent:'details',relation:'side_question',name:'Cho anh hỏi món ăn',spokenLanguage:'vi'},
    {intent:'details',relation:'answers_current',name:'Demo An',spokenLanguage:'vi'},
    {intent:'details',relation:'answers_current',phone:full.phone,spokenLanguage:'vi'},
    {intent:'confirm',relation:'side_question',confirmationTarget:'save',spokenLanguage:'vi'},
  ]);
  assert.match(await c.say('Đặt bàn bốn người vào sáu giờ tối','vi'),/xin tên/);
  assert.match(await c.say('Cho anh hỏi món ăn','vi'),/xin tên/);
  assert.match(await c.say('Tên Demo An','vi'),/số liên hệ/);
  assert.match(await c.say(full.phone,'vi'),/Demo An.*xác nhận/);
  assert.match(await c.say('Anh hỏi thông tin xác nhận thế nào','vi'),/xác nhận/);
  assert.equal(c.bookings.size,0);
  assert.match(await c.say('anh xác nhận','vi'),/Mã đặt bàn/);
  assert.equal(c.bookings.size,1);
  c.close();
});

test('partial recognition cannot commit a reservation; the entire final utterance determines intent',async()=>{
  const rows=new Map(),out=[],metrics=[],calls=[];
  const respond=createReceptionist({bookings:fakeBookings(rows),now,extract:async(text)=>{
    calls.push(text);if(calls.length===1)return {...full,spokenLanguage:'vi'};
    return {intent:'change',relation:'corrects_prior',time:'19:00',spokenLanguage:'vi'};
  }});
  const s=createSession({respond,send:m=>out.push(m),onTiming:(event,data)=>metrics.push([event,data])});
  await s.onMessage({type:'setup',callSid:'CApartial'});
  const say=async (voicePrompt,last=true,turnState='end')=>s.onMessage({type:'prompt',voicePrompt,lang:'vi',last,turnState});
  await say('Đặt bàn cho bốn người');
  assert.match(out.at(-1).token,/Quý khách xác nhận/);
  const spoken=out.length;
  await say('Anh xác nhận',false,'start');
  await say('Anh xác nhận nhưng',false,'interim');
  assert.equal(out.length,spoken);assert.equal(rows.size,0);
  await say('Anh xác nhận nhưng đổi sang bảy giờ',true,'end');
  assert.match(out.at(-1).token,/19 giờ.*xác nhận/);assert.equal(rows.size,0);
  assert.equal(calls.length,2);
  const stat=metrics.filter(([e])=>e==='stt_final').at(-1)[1];
  assert.equal(stat.partialCount,2);assert.ok(stat.finalChars>stat.longestPartial);
  assert.doesNotMatch(JSON.stringify(stat),/Anh|xác nhận|bảy giờ/);
  await say('Anh xác nhận',false,'interim');await say('',true,'end');
  assert.equal(rows.size,0);assert.equal(calls.length,2); // don't trust a fragment or echo
  await say('Anh xác nhận',true,'end');assert.equal(rows.size,1);
  assert.equal([...rows.values()][0].time,'19:00');
  s.close();
});
