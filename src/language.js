// A short backchannel, brand/name, number or code must not switch a live call.
// Strong words in the actual transcript win over conflicting STT/model labels.
const normalize = value => value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
  .replace(/đ/g, 'd').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const VI = new Set('anh chi em toi minh quy khach dat ban nguoi thuc don gio xin chao doi huy mai nay ten mo nhe nha cho muon hoi them ve gia mon quan may bao nhieu con khong dung roi cam on xin loi sao gi nua co la di dang ke chuyen tiep cua nhac lai tui do goi y choi doc noi nghe thay tim chon xem thu so giup dang sua nhu the nao duoc phieu luu tro quay xac nhan canh banh cai mot hai ba bon nam sau bay tam chin muoi y moi lich hom toi sang buoi ngay dat doi can may xin'.split(' '));
const EN = new Set('the a an table book booking reserve reservation hours cancel tonight change please english i we you yes no what hello hi open four confirm three six two how many can could would may want need show price restaurant menu tell story keep going thanks thank goodbye bye see later night help hint repeat restart inventory first second third choose go look find follow make me win lose with instead over have turn take wait actually people guests to for at my your our us is it are where who when why more door bread old idea zero one two seven eight nine ten eleven twelve sixteen yesterday today tomorrow noon afternoon evening morning vegetarian allergy staff phone contact number code check name time again enough unrelated rude words'.split(' '));
const SHORT_NEUTRAL = /^(?:ok|okay|menu|ly ly|lyly|uh|um|hm|hmm|uh huh|mhm|alo|alô)$/iu;

function evidence(text) {
  const raw = text.trim();
  const plain = normalize(raw);
  if (!plain || SHORT_NEUTRAL.test(plain) || /^[\s\d+().:h-]+$/iu.test(raw))
    return { neutral: true };
  if (/^(?:please )?(?:speak|switch to|in) (?:english)(?: please)?$/.test(plain) ||
      /^(?:em )?(?:noi|chuyen sang) (?:bang )?tieng anh(?: nhe| di| a)?$/.test(plain))
    return { clear:'en-US' };
  if (/^(?:please )?(?:speak|switch to|in) vietnamese(?: please)?$/.test(plain) ||
      /^(?:em )?(?:noi|chuyen sang) (?:bang )?tieng viet(?: nhe| di| a)?$/.test(plain))
    return { clear:'vi-VN' };
  const words = plain.split(' ');
  const vi = words.filter(w=>VI.has(w)).length;
  const en = words.filter(w=>EN.has(w) && w !== 'menu').length;
  // Single proper names and numbers must not switch a voice just because
  // a provider classified them. Accented Vietnamese phrases are strong evidence.
  const accented = /[đĐ\p{M}]/u.test(raw.normalize('NFD'));
  // Accented natural Vietnamese does not depend on the application's domain
  // vocabulary. Avoid classifying a Title Case proper name as a sentence.
  const originalWords = raw.match(/\p{L}[\p{L}\p{M}]*/gu) ?? [];
  const titleCaseName = originalWords.length <= 4 &&
    originalWords.every(w => /^\p{Lu}/u.test(w));
  const accentedWords = originalWords.filter(w => /[đĐ\p{M}]/u.test(w.normalize('NFD'))).length;
  if (vi && accented || accentedWords >= 2 && !titleCaseName) return { clear:'vi-VN' };
  if (vi >= 2 && vi > en) return { clear:'vi-VN' };
  if (en >= 2 && en > vi) return { clear:'en-US' };
  if (words.length === 1 && !vi && en) return { clear:'en-US' };
  if (words.length === 1 && vi && accented) return { clear:'vi-VN' };
  return { words:words.length, vi, en };
}

export function resolveCallerLanguage(text, current, provider, detected, nameOnly = false, firstTurn = false) {
  if (nameOnly) return current;
  const e = evidence(text);
  if (e.neutral) return current;
  if (e.clear) return e.clear;
  // Only use labels as corroboration for a longer, otherwise ambiguous turn,
  // never to interpret a name/short reply as a switch.
  const tag = typeof provider === 'string' ? provider.split('-')[0].toLowerCase() : '';
  if (firstTurn && tag === 'en' && !e.vi) return 'en-US';
  if (firstTurn && tag === 'vi' && !e.en) return 'vi-VN';
  if (e.words >= 4 && (detected === 'vi' || detected === 'en') && tag === detected &&
      (detected === 'vi' ? !e.en : !e.vi)) return detected === 'vi' ? 'vi-VN' : 'en-US';
  return current;
}
