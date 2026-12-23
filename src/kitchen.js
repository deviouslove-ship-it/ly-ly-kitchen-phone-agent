// Fictional menu. All prices are whole euros.
const MENU = [
  ['Gỏi cuốn', 'Fresh spring rolls', 6],
  ['Phở bò', 'Beef pho', 12],
  ['Bún chả', 'Grilled pork with rice noodles', 13],
  ['Chả giò', 'Crispy spring rolls', 7],
  ['Cơm gà', 'Chicken rice', 11],
  ['Bánh xèo', 'Vietnamese crispy pancake', 10],
  ['Phở chay', 'Vegetarian pho', 10],
  ['Đậu hũ sả', 'Lemongrass tofu', 9],
  ['Chè dừa', 'Coconut pudding', 5],
];
const dishes = MENU.map(([vi, en], i) => [i + 1, vi, en]);
const fields = ['party', 'date', 'time', 'name', 'phone'];
const YES = /^(?:yes|yes please|yes confirm|yes that['’]s (?:right|correct)|confirm|i confirm|correct|that['’]s correct|ok(?:ay)?|(?:dạ |vâng )?đúng(?: rồi)?|đồng ý|xác nhận|vâng|dạ|ừ|chốt)(?: (?:ạ|nhé|đi|please))?$/iu;
const NO = /^(?:no|no thanks|no thank you|never mind|không|thôi|không ạ|không đồng ý)$/iu;
const spokenDigits = value => value.split('').join(' ');

// Vietnam observes UTC+7 year-round. ISO minute strings compare in restaurant time.
function kitchenTime(now) {
  return new Date(now() + 7 * 3600000).toISOString().slice(0, 16);
}

function validDate(value) {
  if (!/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const day = new Date(value + 'T00:00:00Z');
  return Number.isFinite(day.getTime()) && day.toISOString().startsWith(value);
}

function capacity(time) {
  if (time < '14:00') return 12;
  if (time < '18:00') return 8;
  return 16;
}

// Common short turns can be resolved without asking the model to infer a date or digits.
function shortcut(phrase, local, expected) {
  if (/^(?:book a table for (?:four|4) tonight|đặt bàn (?:4|bốn) người tối nay)$/u.test(phrase)) {
    return { intent: 'book', party: 4, date: local.slice(0, 10) };
  }
  if (/^(?:change to (?:seven|7)(?: pm)?|đổi sang (?:7|bảy) giờ(?: tối)?)$/u.test(phrase)) {
    return { intent: 'change', time: '19:00' };
  }
  if (expected === 'phone' && normalizePhone(phrase)) return { intent: 'details', phone: normalizePhone(phrase) };
  if (expected === 'code' && /^\d{6}$/.test(phrase.replace(/\s/g, ''))) return { intent: 'details', code: phrase };
}

function normalizePhone(value) {
  const digits = String(value).replace(/[\s().-]/g, '').replace(/^\+/, '');
  return /^\d{8,15}$/.test(digits) ? digits : '';
}

function readback(b, en) {
  const [year, month, day] = b.date.split('-');
  const phone = spokenDigits(b.phone);
  const date = new Date(b.date + 'T00:00:00Z');
  const englishDate = date.toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' });
  return en
    ? 'Table for ' + b.party + ' on ' + englishDate + ' at ' + b.time + ', under ' + b.name + ', phone ' + phone + '.'
    : 'Bàn cho ' + b.party + ' người, ngày ' + Number(day) + ' tháng ' + Number(month) + ' năm ' + year +
      ' lúc ' + parseInt(b.time, 10) + ' giờ, tên ' + b.name + ', số điện thoại ' + phone + '.';
}

export function createReceptionist({ extract, bookings, now = Date.now }) {
  // Each socket owns its draft. Only confirmed bookings are shared across calls.
  let draft = {}, saved, lookup, pending, expected, menuPage = 0, unfinished = '', writing;

  async function answer(text, signal, en) {
    const say = (vi, english) => en ? english : vi;
    const local = kitchenTime(now);
    const phrase = text.toLowerCase().replace(/[.,!?]/g, '').trim();
    const yes = YES.test(phrase);
    const no = NO.test(phrase);
    const continuing = Boolean(unfinished);
    const confirming = pending && yes && !continuing;
    const action = pending;
    pending = undefined;
    if (no && action) {
      if (action === 'cancel') draft = { ...saved };
      return say('Em chưa thay đổi gì. Bạn muốn sửa thông tin nào?', 'Nothing has changed. What would you like to adjust?');
    }
    if (confirming && action === 'cancel') {
      if (!await bookings.cancel(saved)) return stale();
      saved = undefined;
      draft = {};
      expected = undefined;
      return say('Em đã hủy bàn. Cảm ơn bạn đã báo trước!', 'Your reservation is cancelled. Thanks for letting us know!');
    }

    let request = { intent: 'details' };
    if (!confirming && !yes && !no) {
      // Preserve an utterance interrupted while the extractor was still streaming.
      unfinished = (unfinished ? unfinished + '\n' + text : text).slice(-2000);
      try {
        const quick = !continuing && shortcut(phrase, local, expected);
        request = quick || await extract(unfinished, signal, {
          now: local, expected, dishes, hasBooking: Boolean(saved), language: en ? 'en' : 'vi',
        });
        signal.throwIfAborted();
        unfinished = '';
      } catch (error) {
        if (!signal.aborted) unfinished = '';
        throw error;
      }
    }
    signal.throwIfAborted();
    const { intent } = request;
    if (intent === 'hours') {
      return say('Quán mở cửa mỗi ngày từ 11 giờ đến 22 giờ, theo giờ Việt Nam. Lượt đặt cuối lúc 21 giờ.',
        'We open daily from 11 AM to 10 PM, Vietnam time. Our last seating is at 9 PM.');
    }
    if (intent === 'menu' || intent === 'more') {
      const item = i => MENU[i][en ? 1 : 0] + ' ' + MENU[i][2] + say(' euro', ' euros');
      if (request.dish != null) {
        if (!Number.isInteger(request.dish) || !MENU[request.dish - 1]) {
          return say('Món đó chưa có trong thực đơn. Bạn muốn nghe món khác không?', 'That dish is unavailable. Would you like another suggestion?');
        }
        return item(request.dish - 1) + say('. Bạn muốn đặt bàn không?', '. Would you like a table?');
      }
      menuPage = intent === 'more' ? (menuPage + 1) % 3 : 0;
      const start = menuPage * 3;
      return [start, start + 1, start + 2].map(item).join(', ') +
        say('. Bạn muốn nghe thêm hay đặt bàn?', '. Would you like more options or a table?');
    }
    if (intent === 'other' || (!saved && !lookup && !Object.keys(draft).length && (yes || no))) {
      return say('Em có thể giới thiệu món, giờ mở cửa hoặc đặt bàn. Bạn cần gì ạ?',
        'I can help with our menu, hours or reservations. What would you like?');
    }
    if (saved && !confirming) {
      const latest = await bookings.find(saved.code, saved.phone);
      signal.throwIfAborted();
      if (latest?.revision !== saved.revision) return stale();
    }
    if (!saved && !lookup && (intent === 'cancel' || intent === 'change' || request.code)) {
      if (Object.keys(draft).length && intent === 'cancel') {
        draft = {};
        expected = undefined;
        return say('Em đã bỏ yêu cầu đang nhập. Chưa có bàn nào được đặt.', 'I discarded the draft. No table was booked.');
      }
      if (!Object.keys(draft).length && !(continuing && intent === 'change' && !request.code)) lookup = { intent: intent === 'cancel' ? 'cancel' : 'change' };
    }
    if (lookup) {
      if (intent === 'cancel' || intent === 'change') lookup.intent = intent;
      if (request.code) lookup.code = String(request.code).replace(/[\s-]/g, '');
      if (request.phone) lookup.phone = normalizePhone(request.phone);
      for (const key of ['time', 'date', 'party']) if (request[key] != null) lookup[key] = request[key];
      if (!lookup.code || !lookup.phone) {
        expected = !lookup.code ? 'code' : 'phone';
        return expected === 'code'
          ? say('Em cần kiểm tra đặt bàn. Bạn đọc mã sáu chữ số nhé.', 'Let me look that up. What is the six digit code?')
          : say('Em đã nghe mã. Bạn đọc số điện thoại đã đặt nhé.', 'I have the code. What phone number did you use?');
      }
      const match = await bookings.find(lookup.code, lookup.phone);
      signal.throwIfAborted();
      if (!match) {
        lookup = undefined;
        expected = undefined;
        return say('Em chưa tìm thấy thông tin khớp. Bạn thử lại mã và số điện thoại nhé.',
          'I could not match those details. Please try the code and phone number again.');
      }
      saved = match;
      draft = { ...match };
      request = { ...lookup };
      lookup = undefined;
    }
    if (request.intent === 'cancel' && saved) {
      pending = 'cancel';
      expected = 'confirm cancellation';
      return readback(saved, en) + say(' Bạn xác nhận hủy bàn này chứ?', ' Shall I cancel this reservation?');
    }
    if (saved && request.intent === 'repeat' && !action && fields.every(key => saved[key] === draft[key])) {
      return readback(saved, en) + say(' Mã đặt bàn là ', ' Your code is ') + spokenDigits(saved.code) + '.';
    }
    if (saved && request.intent === 'change' && !fields.some(k => request[k] != null)) {
      expected = 'change';
      return say('Em đã tìm thấy bàn. Bạn muốn đổi gì ạ?', 'I found your reservation. What would you like to change?');
    }
    for (const key of fields) {
      if (request[key] != null) draft[key] = request[key];
    }
    const reject = (key, vi, english) => {
      delete draft[key];
      expected = key;
      return say(vi, english);
    };
    if (draft.party != null && (!Number.isInteger(draft.party) || draft.party < 1 || draft.party > 16)) {
      return reject('party', 'Quán nhận từ 1 đến 16 khách. Bạn cho em xin lại số người nhé.',
        'We can seat one to sixteen guests. How many will be joining us?');
    }
    if (draft.date && (typeof draft.date !== 'string' || !validDate(draft.date) || draft.date < local.slice(0, 10))) {
      return reject('date', 'Ngày đó không hợp lệ hoặc đã qua. Bạn chọn ngày khác nhé.',
        'That date is invalid or in the past. Could you choose another day?');
    }
    if (draft.time && (typeof draft.time !== 'string' || !/^(1[1-9]|2[01]):00$/.test(draft.time))) {
      return reject('time', 'Quán nhận bàn vào giờ tròn từ 11 đến 21 giờ. Bạn chọn giờ khác nhé.',
        'We seat on the hour from 11 AM to 9 PM. Could you pick another time?');
    }
    const expired = () => reject('time', 'Giờ đó đã qua. Bạn chọn giờ muộn hơn hoặc ngày khác nhé.',
      'That time has passed. Could you choose a later time or another day?');
    const full = free => reject('time', 'Khung giờ đó còn ' + free + ' chỗ. Bạn chọn giờ khác nhé.',
      'We have ' + free + ' seats left at that time. Could you choose another hour?');
    if (draft.date && draft.time && draft.date + 'T' + draft.time <= kitchenTime(now)) return expired();
    if (!confirming && draft.date && draft.time) {
      const free = capacity(draft.time) - await bookings.used(draft, saved?.code);
      signal.throwIfAborted();
      if (draft.party > free || free === 0) return full(free);
      if (request.intent === 'availability') {
        return say('Khung giờ đó còn ' + free + ' chỗ. Bạn muốn đặt bàn không?',
          'We have ' + free + ' seats available then. Would you like to book?');
      }
    }
    if (draft.name && (typeof draft.name !== 'string' || !/^[\p{L}\p{M}][\p{L}\p{M} ’'-]{0,49}$/u.test(draft.name))) delete draft.name;
    if (draft.phone) draft.phone = normalizePhone(draft.phone);
    expected = fields.find(key => !draft[key]);
    if (expected) return {
      party: say('Em giúp bạn đặt bàn nhé. Mình có mấy người ạ?', 'I can help with that. How many guests?'),
      date: say('Em đã ghi số người. Bạn muốn đến ngày nào?', 'I have the party size. What day would you like?'),
      time: say('Bạn muốn đến lúc mấy giờ? Quán nhận bàn theo giờ tròn từ 11 đến 21 giờ.',
        'What time would you like? We seat on the hour from 11 AM to 9 PM.'),
      name: say('Khung giờ đó còn bàn. Bạn cho em xin tên giả lập nhé.', 'We have room. What demo name should I use?'),
      phone: say('Em cần số liên hệ. Bạn đọc số giả lập từ 8 đến 15 chữ số nhé.',
        'I need a contact number. Please give a fictional number with 8 to 15 digits.'),
    }[expected];

    if (!confirming) {
      pending = 'save';
      expected = 'confirm details or correct a field';
      return readback(draft, en) + say(' Bạn xác nhận thông tin này chứ?', ' Shall I confirm these details?');
    }
    const editing = Boolean(saved);
    const result = await bookings.save({ ...draft }, saved, capacity(draft.time));
    if (result.stale) return stale();
    if (result.expired) return expired();
    if (result.free != null) return full(result.free);
    saved = result.booking;
    const { code } = saved;
    expected = undefined;
    return say(editing ? 'Em đã đổi bàn.' : 'Em đã đặt bàn thử thành công.',
      editing ? 'Your booking is updated.' : 'Your demo table is confirmed.') +
      say(' Mã đặt bàn là ', ' Your code is ') + spokenDigits(code) + '.';

    function stale() {
      saved = undefined;
      draft = {};
      expected = undefined;
      return say('Đặt bàn đã thay đổi. Bạn kiểm tra lại mã nhé.', 'The booking has changed. Please check the code again.');
    }
  }

  return async function* respond(text, signal, language) {
    // A caller can interrupt speech, but an approved database write must settle
    // before the next turn examines the same draft.
    if (writing) await writing;
    signal.throwIfAborted();
    const committing = pending && YES.test(text.replace(/[.,!?]/g, '').trim());
    const reply = answer(text, signal, language === 'en-US');
    if (committing) writing = reply;
    try {
      yield await reply;
    } finally {
      if (writing === reply) writing = undefined;
    }
  };
}
