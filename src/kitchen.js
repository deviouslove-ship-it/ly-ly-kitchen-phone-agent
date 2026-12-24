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
// A whole-utterance fast path for ordinary affirmations. Other phrasings are
// interpreted semantically against the currently pending action, never against
// an older question. No substring can approve a mixed correction or query.
const VI_SUBJECT = '(?:(?:anh|chị|em|tôi|mình|quý khách|chúng tôi|chúng mình) )?';
const VI_ATOM = '(?:đúng(?: rồi| hết| tất cả)?|xác nhận(?: thông tin(?: này)?)?|đồng ý|chốt)';
const YES = new RegExp(`^(?:yes|yes please|yes confirm|yes i confirm|yes that['’]s (?:right|correct)|confirm|i confirm|correct|that['’]s correct|ok(?:ay)?|vâng|dạ|ừ|(?:(?:dạ|vâng|ừ) )?${VI_SUBJECT}${VI_ATOM}(?: ${VI_SUBJECT}${VI_ATOM}){0,2})(?: (?:ạ|nhé|nha|đi|please))?$`, 'iu');
const WEAK_CONFIRM = /^(?:dạ|vâng|ừ|ok(?:ay)?)(?: (?:ạ|nhé|nha|đi|please))?$/iu;
const NO = /^(?:no|no thanks|no thank you|never mind|không|thôi|không ạ|không đồng ý)$/iu;
const normalizeReply = text => text.toLowerCase().normalize('NFC').replace(/[.,!?;]+/g,' ').replace(/\s+/g,' ').trim();
// Model approval is only accepted for the active question, without a
// contradictory condition, correction, question, or different action.
function semanticConsent(request, action, phrase, continuing, raw) {
  if (!action || continuing || request?.intent !== 'confirm' || request.confirmationTarget !== action ||
      (request.relation && request.relation !== 'explicit_confirmation') ||
      WEAK_CONFIRM.test(phrase) || raw.includes('?') || fields.some(k => request[k] != null) || request.needsValue || request.code) return false;
  if (/(?:^| )(?:không|chưa|nhưng|nếu|khoan|đợi|chờ|đừng|sửa|đổi|but|if|not|don't|do not|wait|before|instead|change|edit)(?: |$)/iu.test(phrase) ||
      /(?:^| )(?:có phải|phải không|được không|đúng không|thế nào|bao nhiêu|mấy giờ|tại sao|hay không|is it|can you|could you|what|when|why|how)(?: |$)/iu.test(phrase)) return false;
  // Phrase-level evidence independently corroborates the model's judgment.
  if (!/(?:^| )(?:xác nhận|đồng ý|nhất trí|chấp thuận|chính xác|đúng|chuẩn|chốt|được rồi|ổn rồi|cứ (?:làm|tiến hành|đặt|hủy|huỷ)|tiến hành|confirm|agree|approve|correct|right|yes|go ahead|proceed|sounds good)(?: |$)/iu.test(phrase)) return false;
  if (action === 'save' && /(?:^| )(?:hủy|huỷ|cancel)(?: |$)/iu.test(phrase)) return false;
  if (action === 'cancel' && /(?:^| )(?:giữ bàn|đặt bàn mới|book another|keep the reservation|confirm the reservation)(?: |$)/iu.test(phrase)) return false;
  return true;
}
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

// Conservative local fast paths cover only complete, unambiguous read-only
// questions (or the single missing party size); all compound requests stay with Gemini.
const fold = value => value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
  .replace(/đ/g, 'd').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
function localQuestion(text, expected) {
  const v = fold(text).replace(/^(?:da |xin |(?:cho )?(?:anh|chi|em|minh) (?:muon )?hoi )+/, '')
    .replace(/(?: a| nhe| nha| please)$/, '').trim();
  if (/^(?:gio mo cua|quan mo cua luc may gio|quan mo cua may gio|quan dong cua luc may gio|hom nay quan mo cua may gio|may gio quan mo cua|quan mo cua tu may gio)$/.test(v))
    return { intent: 'hours', spokenLanguage: 'vi' };
  if (/^(?:hours|opening hours|what time do you open|when do you open|what time do you close|when do you close|are you open today)$/.test(v))
    return { intent: 'hours', spokenLanguage: 'en' };
  if (/^(?:thuc don|xem thuc don|cho (?:anh|chi|minh|em) xem thuc don|quan co mon gi|nghe them mon)$/.test(v))
    return { intent: v === 'nghe them mon' ? 'more' : 'menu', spokenLanguage: 'vi' };
  if (v === 'menu') return { intent: 'menu', spokenLanguage: 'neutral' };
  if (/^(?:show me the menu|what is on the menu|more dishes|more options)$/.test(v))
    return { intent: /more/.test(v) ? 'more' : 'menu', spokenLanguage: 'en' };
  for (let i = 0; i < MENU.length; i++) {
    const vi = fold(MENU[i][0]), en = fold(MENU[i][1]);
    if ([vi + ' bao nhieu tien', vi + ' gia bao nhieu', 'gia ' + vi, vi + ' bao nhieu'].includes(v))
      return { intent: 'menu', dish: i + 1, spokenLanguage: 'vi' };
    if (['how much is ' + en, 'how much is the ' + en, en + ' price', 'price of ' + en].includes(v))
      return { intent: 'menu', dish: i + 1, spokenLanguage: 'en' };
  }
  if (expected === 'party') {
    const number = v.match(/^(?:for )?(\d{1,2})(?: nguoi| guests| people)?$/);
    if (number && +number[1] >= 1 && +number[1] <= 16)
      return { intent: 'details', party: +number[1], spokenLanguage: /nguoi/.test(v) ? 'vi' : /for |guests|people/.test(v) ? 'en' : 'neutral' };
    const vi = ['mot','hai','ba','bon','nam','sau','bay','tam','chin','muoi'];
    const en = ['one','two','three','four','five','six','seven','eight','nine','ten'];
    const cleaned = v.replace(/^(?:for )/, '').replace(/ (?:nguoi|guests|people)$/, '');
    const a = vi.indexOf(cleaned), b = en.indexOf(cleaned);
    if (a >= 0) return { intent: 'details', party: a + 1, spokenLanguage: 'vi' };
    if (b >= 0) return { intent: 'details', party: b + 1, spokenLanguage: 'en' };
  }
}
// Format only the generated sentence prefix; never rewrite caller names or data.
function politeVietnamese(reply) {
  if (/^Bàn cho /u.test(reply)) return 'Dạ, em xin nhắc lại: ' + reply[0].toLowerCase() + reply.slice(1);
  if (/^Dạ[, ]/u.test(reply)) return reply;
  return 'Dạ, ' + reply[0].toLowerCase() + reply.slice(1);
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

export function createReceptionist({ extract, bookings, now = Date.now, fastLocal = true }) {
  // Each socket owns its draft. Only confirmed bookings are shared across calls.
  let draft = {}, saved, lookup, pending, expected, menuPage = 0, unfinished = '', writing;
  let offer, availabilityQuery, offTopic = 0, lastCapacity;

  async function answer(text, signal, en, selectLanguage) {
    const say = (vi, english) => en ? english : vi;
    const local = kitchenTime(now);
    const phrase = normalizeReply(text);
    const followingUp = expected === 'more help';
    if (followingUp && saved && YES.test(phrase) && !WEAK_CONFIRM.test(phrase) &&
        /(?:xác nhận|confirm|chốt|đồng ý)/iu.test(phrase)) {
      return say('Em đã lưu đặt bàn rồi ạ. Mã đặt bàn là ', 'Your reservation is already saved. Your code is ') +
        spokenDigits(saved.code) + '.';
    }
    const yes = !followingUp && YES.test(phrase);
    const no = !followingUp && NO.test(phrase);
    const continuing = Boolean(unfinished);
    const weakConsent = pending && (WEAK_CONFIRM.test(phrase) || (YES.test(phrase) && text.includes('?')));
    let confirming = Boolean(pending && yes && !weakConsent && !continuing);
    const action = pending;
    const priorExpected = expected;
    const currentOffer = offer;
    offer = undefined;
    if (no && action) {
      pending = undefined;
      if (action === 'cancel') draft = { ...saved };
      expected = 'change';
      return say('Em chưa thay đổi gì. Quý khách muốn sửa thông tin nào?', 'Nothing has changed. What would you like to adjust?');
    }


    let request = { intent: weakConsent ? 'unclear' : 'details' };
    if (!confirming && !action && currentOffer && yes) {
      // Only an explicit reply to the immediately preceding invitation starts a draft.
      request = { intent: 'book', ...currentOffer };
      saved = undefined;
      draft = {};
      expected = undefined;
    } else if (!action && currentOffer && no) {
      return say('Dạ, quý khách cần em hỗ trợ thêm gì không ạ?', 'Of course. Is there anything else I can help with?');
    }
    if (!confirming && !yes && !no) {
      // Preserve an utterance interrupted while the extractor was still streaming.
      unfinished = (unfinished ? unfinished + '\n' + text : text).slice(-2000);
      try {
        const quick = !continuing && ((!followingUp && numericAnswer(phrase, expected)) || (fastLocal && localQuestion(phrase, expected)));
        request = quick || await extract(unfinished, signal, {
          now: local, expected, pendingAction: action ?? null, dishes, hasBooking: Boolean(saved), languageHint: en ? 'en' : 'vi',
          draft: {
            party: availabilityQuery?.party ?? draft.party, date: availabilityQuery?.date ?? draft.date, time: availabilityQuery?.time ?? draft.time,
            hasName: Boolean(draft.name), hasPhone: Boolean(draft.phone),
          },
        });
        signal.throwIfAborted();
        if (selectLanguage) {
          const nameOnly = request?.intent === 'details' && typeof request.name === 'string' &&
            fold(request.name) === fold(text) && !fields.some(k => k !== 'name' && request[k] != null);
          en = selectLanguage(quick ? (quick.spokenLanguage ?? 'neutral') : request?.spokenLanguage, nameOnly) === 'en-US';
        }
        unfinished = '';
      } catch (error) {
        if (!signal.aborted) unfinished = '';
        throw error;
      }
    }
    signal.throwIfAborted();
    if (!request || typeof request !== 'object' || Array.isArray(request)) request = { intent: 'unclear' };
    // A side question, acknowledgment or uncertain turn cannot fill or modify
    // a form field just because a different field was expected.
    if (['side_question','unrelated','ambiguous'].includes(request.relation) &&
        ['details','book','change','cancel','confirm','decline'].includes(request.intent)) {
      request = { intent: 'unclear' };
    }
        // Resolve the meaning only after extraction and validate it against the
    // active pending action. The model never writes or confirms on its own.
    if (!confirming && semanticConsent(request, action, phrase, continuing, text)) confirming = true;
    pending = undefined;
    if (request.intent === 'decline' && action && request.confirmationTarget === action &&
        (!request.relation || request.relation === 'explicit_confirmation') &&
        /(?:^| )(?:không|chưa|thôi|từ chối|no|not|decline|don't)(?: |$)/iu.test(phrase) && !text.includes('?') &&
        !fields.some(k => request[k] != null)) {
      if (action === 'cancel') draft = { ...saved };
      expected = 'change';
      return say('Em chưa thay đổi gì. Quý khách muốn sửa thông tin nào?', 'Nothing has changed. What would you like to adjust?');
    }
    if (confirming && action === 'cancel') {
      if (!await bookings.cancel(saved)) return stale();
      saved = undefined;
      draft = {};
      expected = undefined;
      return say('Em đã hủy bàn cho quý khách rồi ạ. Cảm ơn quý khách đã báo trước!', 'Your reservation is cancelled. Thanks for letting us know!');
    }
    if (request.intent === 'confirm' || request.intent === 'decline') {
      // A repeated explicit confirmation after a completed booking is an
      // acknowledgment, not a new draft or a request to repeat all details.
      if (!action && followingUp && saved && request.intent === 'confirm' &&
          request.confirmationTarget === 'save' && !fields.some(k => request[k] != null)) {
        return say('Em đã lưu đặt bàn rồi ạ. Mã đặt bàn là ', 'Your reservation is already saved. Your code is ') +
          spokenDigits(saved.code) + '.';
      }
      request = { intent: confirming ? 'details' : 'unclear' };
    }
    const knownIntents = ['book', 'change', 'cancel', 'details', 'hours', 'menu', 'more', 'availability', 'repeat', 'help', 'finish', 'other', 'restaurant_info', 'smalltalk', 'unclear', 'abuse'];
    const intent = knownIntents.includes(request.intent) ? request.intent
      : !request.intent && fields.some(k => request[k] != null) ? 'details' : 'unclear';
    request.intent = intent;
    const resume = (reply) => {
      // Re-read an interrupted approval instead of letting an unrelated affirmative
      // silently commit; preserve the draft and expected missing field.
      if (action === 'cancel' && saved) {
        pending = action;
        return reply + ' ' + readback(saved, en) + say(' Quý khách xác nhận hủy bàn này chứ?', ' Shall I cancel this reservation?');
      }
      if (action === 'save' && fields.every(key => draft[key])) {
        pending = action;
        return reply + ' ' + readback(draft, en) + say(' Quý khách xác nhận thông tin này chứ?', ' Shall I confirm these details?');
      }
      const questions = {
        party: say('Em xin hỏi quý khách có mấy người ạ?', 'How many guests?'),
        date: say('Em xin hỏi quý khách muốn đến ngày nào ạ?', 'What day would you like?'),
        time: say('Em xin hỏi quý khách muốn đến lúc mấy giờ ạ?', 'What time would you like?'),
        name: say('Quý khách cho em xin tên giả lập để giữ bàn nhé.', 'What demo name should I use?'),
        phone: say('Quý khách đọc giúp em số điện thoại giả lập nhé.', 'What fictional contact number should I use?'),
        code: say('Quý khách đọc giúp em mã sáu chữ số nhé.', 'What is your six digit code?'),
      };
      return reply + (questions[expected] ? ' ' + questions[expected] : '');
    };
    if (['other', 'smalltalk', 'unclear', 'abuse'].includes(intent)) {
      if (intent === 'unclear') return resume(say('Em chưa nghe rõ lắm. Quý khách nói lại giúp em nhé.', 'Sorry, I missed that. Could you repeat it?'));
      offTopic++;
      if (offTopic >= 3) return { goodbye: true };
      const reply = intent === 'smalltalk'
        ? say('Dạ, cảm ơn quý khách đã trò chuyện với em.', 'Thanks for chatting with me.')
        : intent === 'abuse'
          ? say('Mong quý khách giữ lời nói lịch sự để em có thể hỗ trợ.', 'Please keep the conversation respectful so I can help.')
          : say('Dạ, em chỉ hỗ trợ thông tin và đặt bàn tại Quán Ly Ly.', 'I can only help with Ly Ly restaurant information and bookings.');
      const invitation = !action && !expected ? say(' Quý khách muốn xem thực đơn hay đặt bàn không ạ?', ' Would you like menu information or a table?') : '';
      return resume(reply + (followingUp && intent === 'other' ? say(' Quý khách muốn em hỗ trợ thêm gì ạ?', ' What else can I help you with?') : invitation) + (offTopic === 2
        ? say(' Nếu không cần hỗ trợ về quán, em xin phép kết thúc cuộc gọi nhé.', ' If you do not need restaurant assistance, I will end the call shortly.')
        : ''));
    }
    offTopic = 0;
    if (intent === 'restaurant_info') {
      const reply = {
        vegetarian: say('Quán có phở chay và đậu hũ sả trong thực đơn.', 'We have vegetarian pho and lemongrass tofu on the menu.'),
        allergies: say('Em chưa có thông tin thành phần và nguy cơ nhiễm chéo đã xác minh. Quý khách cần hỏi trực tiếp nhân viên trước khi dùng món.', 'I cannot verify ingredients or cross-contact. Please check with staff before eating.'),
        location: say('Đây là quán giả lập, chưa có địa chỉ thực tế để chỉ đường.', 'This is a demo restaurant with no real address or directions.'),
        seating: say('Em có thể đặt số chỗ, nhưng chưa xác nhận được vị trí bàn, ghế trẻ em hay yêu cầu đặc biệt.', 'I can book seats, but cannot confirm table location, high chairs or special arrangements.'),
        handoff: say('Hiện đường dây thử nghiệm chưa kết nối nhân viên thật. Em có thể hỗ trợ đặt, đổi hoặc hủy bàn.', 'This demo line is not connected to a real staff member. I can help book, change or cancel a table.'),
      }[request.topic] ?? say('Em chưa có thông tin xác minh về yêu cầu đó.', 'I do not have verified information about that.');
      return resume(reply);
    }
    if (intent === 'availability' || (availabilityQuery && intent === 'details' && !confirming && !no && !yes)) {
      const q = availabilityQuery ?? { resumeExpected: priorExpected, resumeAction: action };
      for (const key of ['date', 'time', 'party']) if (request[key] != null) q[key] = request[key];
      availabilityQuery = q;
      if (q.party != null && (!Number.isInteger(q.party) || q.party < 1 || q.party > 16)) {
        delete q.party; expected = 'party';
        return say('Quán nhận từ 1 đến 16 khách. Quý khách cho em xin lại số người nhé.', 'We can seat one to sixteen guests. How many guests?');
      }
      if (typeof q.date !== 'string' || !validDate(q.date) || q.date < local.slice(0, 10)) {
        delete q.date; expected = 'date';
        return say('Quý khách muốn kiểm tra bàn ngày nào?', 'What day should I check?');
      }
      if (typeof q.time !== 'string' || !/^(1[1-9]|2[01]):00$/.test(q.time) || q.date + 'T' + q.time <= kitchenTime(now)) {
        delete q.time; expected = 'time';
        return say('Quý khách muốn kiểm tra giờ nào? Quán nhận bàn từ 11 đến 21 giờ tròn.', 'What time should I check? We seat on the hour from 11 AM to 9 PM.');
      }
      const free = Math.max(0, capacity(q.time) - await bookings.used(q));
      signal.throwIfAborted();
      if (free === 0 || (q.party != null && q.party > free)) {
        const reply = await alternateTimes(q, free);
        delete q.time; expected = 'time';
        return reply;
      }
      availabilityQuery = undefined;
      // Do not overwrite a live edit or saved reservation merely by checking availability.
      if (!saved && !Object.keys(draft).length && !q.resumeAction && !lookup) {
        offer = Object.fromEntries(['date', 'time', 'party'].filter(k => q[k] != null).map(k => [k, q[k]]));
      }
      const resumeAction = q.resumeAction;
      expected = q.resumeExpected;
      if (resumeAction && !action && fields.every(k => draft[k])) {
        pending = resumeAction;
        return say('Em vừa kiểm tra, khung giờ đó còn ' + free + ' chỗ. ', 'We have ' + free + ' seats available. ') +
          readback(resumeAction === 'cancel' ? saved : draft, en) +
          (resumeAction === 'cancel' ? say(' Quý khách xác nhận hủy bàn này chứ?', ' Shall I cancel this reservation?')
            : say(' Quý khách xác nhận thông tin này chứ?', ' Shall I confirm these details?'));
      }
      const message = say('Em vừa kiểm tra, khung giờ đó còn ' + free + ' chỗ.', 'We have ' + free + ' seats available then.');
      return offer ? message + say(' Quý khách muốn đặt bàn không?', ' Would you like to book?') : resume(message);
    }
    if (intent === 'book' || intent === 'change' || intent === 'cancel') availabilityQuery = undefined;
    if (availabilityQuery && (yes || no)) {
      const q = availabilityQuery; availabilityQuery = undefined; expected = q.resumeExpected;
      if (q.resumeAction && fields.every(k => draft[k])) {
        pending = q.resumeAction;
        return readback(q.resumeAction === 'cancel' ? saved : draft, en) + (q.resumeAction === 'cancel'
          ? say(' Quý khách xác nhận hủy bàn này chứ?', ' Shall I cancel this reservation?')
          : say(' Quý khách xác nhận thông tin này chứ?', ' Shall I confirm these details?'));
      }
      return resume(say('Em chưa đặt thêm bàn nào.', 'I have not made another reservation.'));
    }
    if (intent === 'finish') return { goodbye: true };
    const emptyDetails = intent === 'details' && !fields.some(key => request[key] != null);
    if (intent === 'help' || (followingUp && (intent === 'other' || emptyDetails))) {
      return resume(say('Quý khách muốn em hỗ trợ thêm gì ạ?', 'What else can I help you with?'));
    }
    if (followingUp && intent === 'book') {
      saved = undefined;
      draft = {};
      expected = undefined;
    }
    if (intent === 'hours') {
      return resume(say('Quán em mở cửa mỗi ngày từ 11 giờ đến 22 giờ, theo giờ Việt Nam. Lượt đặt cuối lúc 21 giờ ạ.',
        'We open daily from 11 AM to 10 PM, Vietnam time. Our last seating is at 9 PM.'));
    }
    if (intent === 'menu' || intent === 'more') {
      const item = i => MENU[i][en ? 1 : 0] + ' ' + MENU[i][2] + say(' euro', ' euros');
      if (request.dish != null) {
        if (!Number.isInteger(request.dish) || !MENU[request.dish - 1]) {
          return say('Món đó chưa có trong thực đơn. Quý khách muốn nghe món khác không?', 'That dish is unavailable. Would you like another suggestion?');
        }
        if (!saved && !Object.keys(draft).length && !lookup && !action) offer = {};
        const dish = MENU[request.dish - 1];
        const priced = en ? item(request.dish - 1) : dish[0] + ' bên em giá ' + dish[2] + ' euro ạ';
        return resume(priced + (offer ? say('. Quý khách muốn đặt bàn không ạ?', '. Would you like a table?') : '.'));
      }
      menuPage = intent === 'more' ? (menuPage + 1) % 3 : 0;
      const start = menuPage * 3;
      return resume(say('Em gợi ý vài món nhé: ', '') + [start, start + 1, start + 2].map(item).join(', ') +
        say('. Quý khách muốn nghe thêm hay đặt bàn?', '. Would you like more options or a table?'));
    }
    if (intent === 'other' || (!saved && !lookup && !Object.keys(draft).length && intent === 'details' && (yes || no))) {
      return say('Em có thể giới thiệu món, giờ mở cửa hoặc đặt bàn. Quý khách cần gì ạ?',
        'I can help with our menu, hours or reservations. What would you like?');
    }
    if (saved && !confirming) {
      const latest = await bookings.find(saved.code, saved.phone);
      signal.throwIfAborted();
      if (latest?.revision !== saved.revision) return stale();
    }
    if (!saved && !lookup && (intent === 'cancel' || intent === 'change' || intent === 'repeat' || request.code)) {
      if (Object.keys(draft).length && intent === 'cancel') {
        draft = {};
        expected = undefined;
        return say('Em đã bỏ yêu cầu đang nhập. Chưa có bàn nào được đặt.', 'I discarded the draft. No table was booked.');
      }
      if (!Object.keys(draft).length && !(continuing && intent === 'change' && !request.code)) lookup = { intent: intent === 'cancel' ? 'cancel' : intent === 'change' ? 'change' : 'repeat' };
    }
    if (lookup) {
      if (intent === 'cancel' || intent === 'change' || intent === 'repeat') lookup.intent = intent;
      if (request.code) lookup.code = String(request.code).replace(/[\s-]/g, '');
      if (request.phone) lookup.phone = normalizePhone(request.phone);
      if (request.needsValue) lookup.needsValue = request.needsValue;
      for (const key of ['time', 'date', 'party', 'name']) if (request[key] != null) lookup[key] = request[key];
      if (!lookup.code || !lookup.phone) {
        expected = !lookup.code ? 'code' : 'phone';
        return expected === 'code'
          ? say('Em cần kiểm tra đặt bàn. Quý khách đọc giúp em mã sáu chữ số nhé.', 'Let me look that up. What is the six digit code?')
          : say('Em đã nghe mã. Quý khách đọc số điện thoại đã đặt nhé.', 'I have the code. What phone number did you use?');
      }
      const match = await bookings.find(lookup.code, lookup.phone);
      signal.throwIfAborted();
      if (!match) {
        lookup = { intent: lookup.intent };
        expected = 'code';
        return say('Em chưa tìm thấy thông tin khớp. Quý khách thử lại mã và số điện thoại nhé.',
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
      return readback(saved, en) + say(' Quý khách xác nhận hủy bàn này chứ?', ' Shall I cancel this reservation?');
    }
    if (request.intent === 'repeat' && action) return resume(say('Dạ, em nhắc lại:', 'Of course, let me repeat:'));
    if (saved && request.intent === 'repeat' && !action && fields.every(key => saved[key] === draft[key])) {
      expected = 'more help';
      return readback(saved, en) + say(' Mã đặt bàn là ', ' Your code is ') + spokenDigits(saved.code) +
        say('. Quý khách còn cần em hỗ trợ gì nữa không ạ?', '. Is there anything else I can help you with?');
    }
    const missing = fields.includes(request.needsValue) && request[request.needsValue] == null
      ? request.needsValue : undefined;
    if (request.intent === 'change' && !missing && !fields.some(k => request[k] != null)) {
      expected = 'change';
      return say('Quý khách muốn sửa thông tin nào ạ?', 'What would you like to change?');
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
      return reject('party', 'Quán nhận từ 1 đến 16 khách. Quý khách cho em xin lại số người nhé.',
        'We can seat one to sixteen guests. How many will be joining us?');
    }
    if (draft.date && (typeof draft.date !== 'string' || !validDate(draft.date) || draft.date < local.slice(0, 10))) {
      return reject('date', 'Ngày đó không hợp lệ hoặc đã qua. Quý khách chọn ngày khác nhé.',
        'That date is invalid or in the past. Could you choose another day?');
    }
    if (draft.time && (typeof draft.time !== 'string' || !/^(1[1-9]|2[01]):00$/.test(draft.time))) {
      return reject('time', 'Quán nhận bàn vào giờ tròn từ 11 đến 21 giờ. Quý khách chọn giúp em giờ khác nhé.',
        'We seat on the hour from 11 AM to 9 PM. Could you pick another time?');
    }
    const expired = () => reject('time', parseInt(draft.time, 10) + ' giờ hôm nay đã qua. Quý khách chọn giờ muộn hơn hoặc ngày khác nhé.',
      'That time has passed. Could you choose a later time or another day?');
    const full = async free => {
      const requested = { ...draft };
      delete draft.time;
      expected = 'time';
      return alternateTimes(requested, free, saved?.code);
    };
    if (draft.date && draft.time && draft.date + 'T' + draft.time <= kitchenTime(now)) return expired();
    if (!confirming && draft.date && draft.time) {
      const key = [draft.date, draft.time, draft.party, saved?.code ?? ''].join('|');
      const supplyingContact = (expected === 'name' || expected === 'phone')
        && ['name', 'phone'].some(k => request[k] != null)
        && !['party', 'date', 'time'].some(k => request[k] != null);
      let free;
      if (fastLocal && supplyingContact && lastCapacity?.key === key && now() - lastCapacity.at >= 0 && now() - lastCapacity.at < 12000) {
        free = lastCapacity.free;
      } else {
        free = Math.max(0, capacity(draft.time) - await bookings.used(draft, saved?.code));
        signal.throwIfAborted();
        lastCapacity = { key, free, at: now() };
      }
      signal.throwIfAborted();
      if (draft.party > free || free === 0) return full(free);
      if (request.intent === 'availability') {
        return say('Khung giờ đó còn ' + free + ' chỗ. Quý khách muốn đặt bàn không?',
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
        party: say('Em xin hỏi quý khách có mấy người ạ?', 'How many guests?'),
        date: say('Em xin hỏi quý khách muốn đến ngày nào ạ?', 'What day would you like?'),
        time: say('Em xin hỏi quý khách muốn đến lúc mấy giờ ạ? Quán nhận bàn theo giờ tròn từ 11 đến 21 giờ.',
          'What time would you like? We seat on the hour from 11 AM to 9 PM.'),
        name: say('Quý khách cho em xin tên giả lập để giữ bàn nhé.', 'What demo name should I use?'),
        phone: say('Em cần số liên hệ. Quý khách đọc số giả lập từ 8 đến 15 chữ số nhé.',
          'I need a contact number. Please give a fictional number with 8 to 15 digits.'),
      }[expected];
      const available = expected === 'name' && draft.date && draft.time && draft.party
        ? say(parseInt(draft.time, 10) + ' giờ còn bàn. ', 'We have room at ' + draft.time + '. ') : '';
      return (recap || available) + question;
    }

    if (!confirming) {
      pending = 'save';
      expected = 'confirm details or correct a field';
      return readback(draft, en) + say(' Quý khách xác nhận thông tin này chứ?', ' Shall I confirm these details?');
    }
    const editing = Boolean(saved);
    const result = await bookings.save({ ...draft }, saved, capacity(draft.time));
    if (result.stale) return stale();
    if (result.expired) return expired();
    if (result.free != null) return full(result.free);
    saved = result.booking;
    const { code } = saved;
    expected = 'more help';
    return say(editing ? 'Em đã đổi bàn cho quý khách rồi ạ.' : 'Vậy là em đã đặt bàn thử thành công rồi ạ!',
      editing ? 'Your booking is updated.' : 'Your demo table is confirmed.') +
      say(' Mã đặt bàn là ', ' Your code is ') + spokenDigits(code) + '.' +
      say(' Quý khách cần em hỗ trợ gì thêm không ạ?', ' Is there anything else I can help you with?');

    async function alternateTimes(requested, free, skipCode) {
      const hour = parseInt(requested.time, 10);
      const others = Array.from({ length: 11 }, (_, i) => i + 11)
        .filter(h => h !== hour)
        .sort((a, b) => Math.abs(a - hour) - Math.abs(b - hour) || a - b)
        .map(h => String(h).padStart(2, '0') + ':00')
        .filter(time => requested.date + 'T' + time > kitchenTime(now));
      let options = [];
      try {
        // Check at most four nearby slots, using actual occupancy; alternatives are
        // advisory and subject to the usual transactional capacity check.
        const checks = await Promise.all(others.slice(0, 4).map(async time => ({
          time, free: capacity(time) - await bookings.used({ date: requested.date, time }, skipCode),
        })));
        signal.throwIfAborted();
        options = checks.filter(x => x.free >= (requested.party ?? 1)).slice(0, 3).map(x => x.time);
      } catch (err) {
        signal.throwIfAborted();
      }
      const base = say('Em vừa kiểm tra, khung giờ đó còn ' + free + ' chỗ.', 'We have ' + free + ' seats left at that time.');
      return options.length
        ? base + say(' Em thấy vẫn còn chỗ lúc ' + options.map(t => parseInt(t, 10) + ' giờ').join(', ') + '. Quý khách chọn giờ nào?',
            ' I checked availability at ' + options.join(', ') + '. Which would you prefer?')
        : base + say(' Quý khách chọn giúp em giờ khác nhé.', ' Could you choose another hour?');
    }

    function stale() {
      saved = undefined;
      draft = {};
      expected = undefined;
      return say('Đặt bàn đã thay đổi. Quý khách kiểm tra lại mã nhé.', 'The booking has changed. Please check the code again.');
    }
  }

  return async function* respond(text, signal, language, selectLanguage) {
    // A caller can interrupt speech, but an approved database write must settle
    // before the next turn examines the same draft.
    if (writing) { try { await writing; } catch { /* previous turn already reported its failure */ } }
    signal.throwIfAborted();
    const mayCommit = Boolean(pending);
    let spokenLanguage = language;
    const choose = (detected, nameOnly) => {
      const chosen = selectLanguage?.(detected, nameOnly);
      if (chosen === 'vi-VN' || chosen === 'en-US') spokenLanguage = chosen;
      else if (detected === 'vi') spokenLanguage = 'vi-VN';
      else if (detected === 'en') spokenLanguage = 'en-US';
      return spokenLanguage;
    };
    const reply = answer(text, signal, language === 'en-US', choose);
    if (mayCommit) writing = reply;
    try {
      const result = await reply;
      if (typeof result === 'string' && expected === 'more help') yield { followUp: true };
      yield typeof result === 'string' && spokenLanguage !== 'en-US' && result ? politeVietnamese(result) : result;
    } finally {
      if (writing === reply) writing = undefined;
    }
  };
}
