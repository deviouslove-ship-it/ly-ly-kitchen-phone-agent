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
  const respond = createReceptionist({ extract, bookings: fakeBookings(bookings), now: clock });
  const s = createSession({ respond, send: m => output.push(m), onError: (...e) => errors.push(e) });
  await s.onMessage({ type: 'setup', callSid: 'CAdemo' });
  output.length = 0;
  return {
    output, bookings, errors,
    interrupt: () => s.onMessage({ type: 'interrupt', utteranceUntilInterrupt: 'Table for' }),
    async say(voicePrompt, lang = 'en') {
      await s.onMessage({ type: 'prompt', voicePrompt, lang, last: true });
      return output.at(-1)?.token;
    },
  };
}

test('an English first turn, Vietnamese change during readback, explicit confirmation, edit and cancellation', async () => {
  const c = await call([
    { intent: 'details', time: '18:00' },
    { intent: 'details', name: full.name },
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
    { time: '17:00', party: 9 },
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
  const c = await call([{ intent: 'hours' },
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
  const respond = createReceptionist({ extract: async () => full, bookings, now });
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
