const ENGLISH_GREETING = 'Welcome to Ly Ly Vietnamese Kitchen! Ask about our menu or book a demo table in English or Vietnamese.';
const MESSAGES = {
  'vi-VN': {
    fallback: 'Em chưa nghe rõ. Bạn thử nói lại giúp em nhé.',
    pause: ' Em xin dừng đoạn này ở đây nhé.',
    reminder: 'Bạn còn ở đó không ạ? Em có thể giúp gì thêm không?',
    goodbye: 'Cảm ơn bạn đã gọi Quán Ly Ly. Hẹn gặp lại bạn!',
  },
  'en-US': {
    fallback: 'Sorry, I missed that. Could you say it again?',
    pause: ' Could you repeat that?',
    reminder: 'Are you still there? Can I help with anything else?',
    goodbye: 'Thanks for calling Ly Ly. Have a lovely day!',
  },
};


function callerLanguage(text, lang, current) {
  // Numeric answers carry no language signal. Ignore a noisy STT tag on these turns.
  if (/^[\s\d+().:h-]+$/iu.test(text)) return current;
  const words = text.toLowerCase().normalize('NFC').match(/\p{L}+/gu) ?? [];
  if (words.some(word => /[đ\p{M}]/u.test(word.normalize('NFD')))) return 'vi-VN';
  // Multilingual STT normally reports a primary tag. Accept regional tags too.
  if (typeof lang === 'string') {
    const primary = lang.toLowerCase().split('-')[0];
    if (primary === 'en') return 'en-US';
    if (primary === 'vi') return 'vi-VN';
  }
  const vi = words.filter(word => /^(dat|ban|nguoi|thuc|don|gio|xin|chao|doi|huy|toi|mai|nay|ten|mo|nhe)$/.test(word));
  const en = words.filter(word =>
    /^(the|table|book|booking|menu|hours|cancel|tonight|change|please|english|i|we|you|yes|no|what|hello|hi|open|four|confirm)$/.test(word));
  if (vi.length || en.length) return vi.length >= en.length ? 'vi-VN' : 'en-US';
  return current;
}

function cleanSpokenChunk(part) {
  return part.replace(/[*_`#]+/g, '');
}

function clipOnBoundary(text, remaining) {
  if (text.length <= remaining) return text;
  const cut = text.slice(0, remaining);
  const lastSpace = cut.lastIndexOf(' ');
  return lastSpace > remaining * 0.6 ? cut.slice(0, lastSpace) : cut;
}

export function createSession({ send, respond, maxTurns = 18, turnMs = 9000, onError }) {
  let ready = false, closed = false, ending = false, turns = 0, active = null;
  let language = 'vi-VN';
  const logError = onError ?? ((code, detail) => {
    console.error(`[ly-ly-kitchen-phone-agent] ${code}${detail ? ': ' + detail : ''}`);
  });
  const emit = (token, last) => send({ type: 'text', token, last, interruptible: true });
  function interrupt() {
    active?.abort();
    active = null;
  }
  let timer, phase, callerSpeaking = false;
  function clearWait() {
    clearTimeout(timer);
    phase = undefined;
  }
  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (closed || ending || !phase) return;
      if (phase === 'goodbye') return finish();
      if (phase === 'reminder') return goodbye();
      waitForSpeech('reminder');
      emit(MESSAGES[language].reminder, true);
    }, ms);
    timer.unref?.();
  }
  function waitForSpeech(stage) {
    phase = stage;
    // A watchdog covers missing playback events. Normal timing starts at TTS completion.
    schedule(stage === 'goodbye' ? 6000 : stage === 'reminder' ? 15000 : 22000);
  }
  function goodbye() {
    if (closed || ending || phase === 'goodbye') return;
    interrupt();
    waitForSpeech('goodbye');
    send({ type: 'text', token: MESSAGES[language].goodbye, last: true, interruptible: false });
  }
  function finish() {
    clearWait();
    if (ending || closed) return;
    interrupt();
    ending = true;
    send({ type: 'end' });
  }
  async function onMessage(message) {
    if (!message || closed || ending) return;
    if (message.type === 'setup') {
      if (!ready && typeof message.callSid === 'string' && message.callSid.startsWith('CA')) {
        ready = true;
        // Queue the second half after the Vietnamese welcomeGreeting, in its own voice.
        send({ type: 'text', token: ENGLISH_GREETING, lang: 'en-US', last: true, interruptible: true });
      }
      return;
    }
    if (message.type === 'error') {
      const desc = Number.isInteger(message.code) ? String(message.code) : 'twilio_error';
      logError('twilio_relay_error', desc);
      return;
    }
    if (!ready) return;
    if (message.type === 'info') {
      const speaking = message.value === true || message.value === 'true';
      const stopped = message.value === false || message.value === 'false';
      if (!speaking && !stopped) return;
      if (message.name === 'clientSpeaking' && phase !== 'goodbye') {
        callerSpeaking = speaking;
        if (speaking) clearTimeout(timer);
        else if (phase) schedule(10000);
      }
      if (message.name === 'agentSpeaking' && phase) {
        if (speaking) waitForSpeech(phase);
        else if (phase === 'goodbye') finish();
        else if (!callerSpeaking) schedule(10000);
      }
      return;
    }
    if (phase === 'goodbye') return;
    if (message.type === 'interrupt') {
      if (phase && !callerSpeaking) schedule(10000);
      return interrupt();
    }
    if (message.type !== 'prompt' || message.last === false || typeof message.voicePrompt !== 'string') return;
    const text = message.voicePrompt.trim().slice(0, 1000);
    if (!text) return;
    const wasFollowingUp = Boolean(phase);
    callerSpeaking = false;
    clearWait();
    if (turns >= maxTurns) return finish();
    if (active) interrupt();
    let next = callerLanguage(text, message.lang, language);
    // Resolve the language before speaking, without letting interrupted turns switch voices.
    const selectLanguage = detected => {
      if (detected === 'neutral') next = language;
      if (detected === 'vi') next = 'vi-VN';
      if (detected === 'en') next = 'en-US';
      return next;
    };
    const useVoice = () => {
      if (next === language) return;
      language = next;
      send({ type: 'language', ttsLanguage: language });
    };
    turns++;
    const owner = new AbortController();
    const signal = AbortSignal.any([owner.signal, AbortSignal.timeout(turnMs)]);
    active = owner;
    let pending = '', sent = '', followUp = false;
    const current = () => active === owner && !closed;
    try {
      for await (const rawPart of respond(text, signal, next, selectLanguage)) {
        if (!current()) return;
        signal.throwIfAborted();
        if (rawPart?.goodbye) {
          useVoice();
          return goodbye();
        }
        if (rawPart?.followUp) {
          followUp = true;
          continue;
        }
        if (typeof rawPart !== 'string' || !rawPart) continue;
        const part = cleanSpokenChunk(rawPart);
        if (!part) continue;
        if (!pending && !part.trim()) continue;
        useVoice();
        if (pending) {
          emit(pending, false);
          sent += pending;
        }
        const remaining = Math.max(0, 900 - sent.length);
        pending = clipOnBoundary(part, remaining);
        if (sent.length + pending.length >= 900 || remaining === 0) break;
      }
      if (!current()) return;
      if (!(sent + pending).trim()) throw new Error('empty');
      if (followUp) waitForSpeech('question');
      emit(pending || ' ', true);
    } catch {
      if (!current()) return;
      useVoice();
      if (wasFollowingUp) waitForSpeech('question');
      logError('turn_fallback', signal.aborted ? 'timeout' : 'request_failed');
      emit(sent ? MESSAGES[language].pause : MESSAGES[language].fallback, true);
    } finally {
      if (current()) active = null;
    }
  }
  return {
    onMessage, finish,
    expire() {
      if (phase === 'goodbye') return finish();
      clearWait();
      if (closed || ending) return;
      interrupt();
      ending = true;
      send({ type: 'text', token: MESSAGES[language].goodbye, last: true, interruptible: false });
      send({ type: 'end' });
    },
    close() {
      clearWait();
      interrupt();
      closed = true;
    },
  };
}
