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

// Only handle standalone numbers locally. Free speech can correct several fields at once.
function numericAnswer(phrase, expected) {
  if (expected === 'phone' && normalizePhone(phrase)) return { intent: 'details', phone: normalizePhone(phrase) };
  if (expected === 'code' && /^\d{6}$/.test(phrase.replace(/\s/g, ''))) return { intent: 'details', code: phrase };
  const clock = phrase.match(/^(\d{1,2})(?:\s*(?:h|:)\s*(\d{2})?)?$/);
  if (clock && (expected === 'time' || /[h:]/.test(phrase))) {
    let hour = Number(clock[1]);
    if (hour >= 1 && hour <= 10) hour += 12;
    return { intent: 'details', time: String(hour).padStart(2, '0') + ':' + (clock[2] ?? '00') };
  }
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

  async function answer(text, signal, en, selectLanguage) {
    const say = (vi, english) => en ? english : vi;
    const local = kitchenTime(now);
    const phrase = text.toLowerCase().normalize('NFC').replace(/[.,!?]/g, '').replace(/\s+/g, ' ').trim();
    const followingUp = expected === 'more help';
    const yes = !followingUp && YES.test(phrase);
    const no = !followingUp && NO.test(phrase);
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
        const quick = !followingUp && !continuing && numericAnswer(phrase, expected);
        request = quick || await extract(unfinished, signal, {
          now: local, expected, dishes, hasBooking: Boolean(saved), languageHint: en ? 'en' : 'vi',
          draft: {
            party: draft.party, date: draft.date, time: draft.time,
            hasName: Boolean(draft.name), hasPhone: Boolean(draft.phone),
          },
        });
        signal.throwIfAborted();
        if (selectLanguage) en = selectLanguage(quick ? 'neutral' : request.spokenLanguage) === 'en-US';
        unfinished = '';
      } catch (error) {
        if (!signal.aborted) unfinished = '';
        throw error;
      }
    }
    signal.throwIfAborted();
    const { intent } = request;
    if (intent === 'finish') return { goodbye: true };
    const emptyDetails = intent === 'details' && !fields.some(key => request[key] != null);
    if (intent === 'help' || (followingUp && (intent === 'other' || emptyDetails))) {
      return say('Bạn muốn em hỗ trợ thêm gì ạ?', 'What else can I help you with?');
    }
    if (followingUp && intent === 'book') {
      saved = undefined;
      draft = {};
      expected = undefined;
    }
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
      if (request.needsValue) lookup.needsValue = request.needsValue;
      for (const key of ['time', 'date', 'party', 'name']) if (request[key] != null) lookup[key] = request[key];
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
      // The matching phone verifies ownership. It is not a replacement contact.
      delete request.phone;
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
    const missing = fields.includes(request.needsValue) && request[request.needsValue] == null
      ? request.needsValue : undefined;
    if (request.intent === 'change' && !missing && !fields.some(k => request[k] != null)) {
      expected = 'change';
      return say('Bạn muốn sửa thông tin nào ạ?', 'What would you like to change?');
    }
    if (missing) delete draft[missing];
    const changed = fields.filter(key => draft[key] != null && request[key] != null && request[key] !== draft[key]);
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
    const expired = () => reject('time', parseInt(draft.time, 10) + ' giờ hôm nay đã qua. Bạn chọn giờ muộn hơn hoặc ngày khác nhé.',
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
    expected = missing ?? fields.find(key => !draft[key]);
    if (expected) {
      const changes = [];
      for (const key of changed) {
        if (!draft[key]) continue;
        if (key === 'name') changes.push(say('tên mới', 'the new name'));
        if (key === 'phone') changes.push(say('số liên hệ mới', 'the new phone number'));
        if (key === 'party') changes.push(draft.party + say(' người', ' guests'));
        if (key === 'date') {
          const day = new Date(draft.date + 'T00:00:00Z');
          changes.push(day.toLocaleDateString(en ? 'en-US' : 'vi-VN', { dateStyle: 'long', timeZone: 'UTC' }));
        }
        if (key === 'time') changes.push(say(parseInt(draft.time, 10) + ' giờ', draft.time));
      }
      const recap = changes.length ? say('Em đã ghi nhận ', 'I have ') + changes.join(', ') + '. ' : '';
      const question = {
        party: say('Mình có mấy người ạ?', 'How many guests?'),
        date: say('Bạn muốn đến ngày nào?', 'What day would you like?'),
        time: say('Bạn muốn đến lúc mấy giờ? Quán nhận bàn theo giờ tròn từ 11 đến 21 giờ.',
          'What time would you like? We seat on the hour from 11 AM to 9 PM.'),
        name: say('Bạn cho em xin tên giả lập nhé.', 'What demo name should I use?'),
        phone: say('Em cần số liên hệ. Bạn đọc số giả lập từ 8 đến 15 chữ số nhé.',
          'I need a contact number. Please give a fictional number with 8 to 15 digits.'),
      }[expected];
      const available = expected === 'name' && draft.date && draft.time && draft.party
        ? say(parseInt(draft.time, 10) + ' giờ còn bàn. ', 'We have room at ' + draft.time + '. ') : '';
      return (recap || available) + question;
    }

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
    expected = 'more help';
    return say(editing ? 'Em đã đổi bàn.' : 'Em đã đặt bàn thử thành công.',
      editing ? 'Your booking is updated.' : 'Your demo table is confirmed.') +
      say(' Mã đặt bàn là ', ' Your code is ') + spokenDigits(code) + '.' +
      say(' Bạn còn cần em hỗ trợ gì nữa không ạ?', 'Is there anything else I can help you with?');

    function stale() {
      saved = undefined;
      draft = {};
      expected = undefined;
      return say('Đặt bàn đã thay đổi. Bạn kiểm tra lại mã nhé.', 'The booking has changed. Please check the code again.');
    }
  }

  return async function* respond(text, signal, language, selectLanguage) {
    // A caller can interrupt speech, but an approved database write must settle
    // before the next turn examines the same draft.
    if (writing) await writing;
    signal.throwIfAborted();
    const committing = pending && YES.test(text.replace(/[.,!?]/g, '').trim());
    const reply = answer(text, signal, language === 'en-US', selectLanguage);
    if (committing) writing = reply;
    try {
      const result = await reply;
      if (typeof result === 'string' && expected === 'more help') yield { followUp: true };
      yield result;
    } finally {
      if (writing === reply) writing = undefined;
    }
  };
}
