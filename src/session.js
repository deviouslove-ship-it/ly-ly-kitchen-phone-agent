import { resolveCallerLanguage } from './language.js';
const ENGLISH_GREETING = 'Welcome to Ly Ly Vietnamese Kitchen! Ask about our menu or book a demo table in English or Vietnamese.';
const MESSAGES = {
  'vi-VN': {
    fallback: 'Dạ, em nghe chưa rõ lắm. Quý khách thử nói lại giúp em nhé.',
    wait: 'Dạ, em kiểm tra ngay nhé. ',
    pause: ' Em xin dừng đoạn này ở đây nhé.',
    reminder: 'Quý khách còn ở đó không ạ? Em vẫn ở đây nếu cần hỗ trợ.',
    goodbye: 'Em cảm ơn quý khách đã gọi Quán Ly Ly. Chúc quý khách một ngày vui. Hẹn gặp lại ạ!',
  },
  'en-US': {
    fallback: 'Sorry, I missed that. Could you say it again?',
    wait: 'Let me check that for you. ',
    pause: ' Could you repeat that?',
    reminder: 'Are you still there? Can I help with anything else?',
    goodbye: 'Thanks for calling Ly Ly. Have a lovely day!',
  },
};


function cleanSpokenChunk(part) {
  return part.replace(/[*_`#]+/g, '');
}

function clipOnBoundary(text, remaining) {
  if (text.length <= remaining) return text;
  const cut = text.slice(0, remaining);
  const lastSpace = cut.lastIndexOf(' ');
  return lastSpace > remaining * 0.6 ? cut.slice(0, lastSpace) : cut;
}

export function createSession({ send, respond, maxTurns = 18, turnMs = 9000, slowAcknowledgmentMs = 1300, onError, onTiming, clock = () => performance.now() }) {
  let ready = false, closed = false, ending = false, turns = 0, active = null;
  let language = 'vi-VN', slowTimer, timing, clientEndAt;
  let partialCount = 0, longestPartial = 0;
  const reportTiming = (event, value) => { try { onTiming?.(event, value); } catch { /* metrics must never interrupt the caller */ } };
  const logError = onError ?? ((code, detail) => {
    console.error(`[ly-ly-kitchen-phone-agent] ${code}${detail ? ': ' + detail : ''}`);
  });
  const emit = (token, last) => send({ type: 'text', token, last, interruptible: true });
  function interrupt() {
    clearTimeout(slowTimer); slowTimer = undefined;
    active?.abort();
    active = null;
    timing = undefined;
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
        if (speaking) clientEndAt = undefined;
        else clientEndAt = clock();
        if (speaking) clearTimeout(timer);
        else if (phase) schedule(10000);
      }
      if (message.name === 'agentSpeaking' && speaking && timing?.firstTextAt != null && !timing.firstPlayback) {
        timing.firstPlayback = true;
        const now = clock();
        reportTiming('first_playback', { turn: timing.turn, promptToPlaybackMs: Math.round(now - timing.started),
          ...(timing.clientEnd != null ? { endOfSpeechToPlaybackMs: Math.round(now - timing.clientEnd) } : {}) });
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
    if (message.type !== 'prompt' || typeof message.voicePrompt !== 'string') return;
    const text = message.voicePrompt.trim().slice(0, 1000);
    if (message.last === false || message.turnState === 'start' || message.turnState === 'interim') {
      if (text) { partialCount = Math.min(100,partialCount + 1); longestPartial = Math.max(longestPartial,text.length); }
      return; // NEVER send partial/eager text to model, booking writes, or story state.
    }
    const stats = { turn: turns + 1, partialCount, longestPartial, finalChars:text.length,
      finalWords:text ? text.split(/\s+/).length : 0 };
    partialCount = longestPartial = 0;
    reportTiming('stt_final', stats);
    // Empty finals can be echo/noise. Never replay or confirm from a partial.
    if (!text) return;
    const wasFollowingUp = Boolean(phase);
    callerSpeaking = false;
    clearWait();
    if (turns >= maxTurns) return finish();
    if (active) interrupt();
    const previousLanguage = language, firstTurn = turns === 0;
    let next = resolveCallerLanguage(text, previousLanguage, message.lang, undefined, false, firstTurn);
    const selectLanguage = (detected, nameOnly = false) => {
      next = resolveCallerLanguage(text, previousLanguage, message.lang, detected, nameOnly, firstTurn);
      return next;
    };
    const useVoice = () => {
      if (next === language) return;
      language = next;
      send({ type: 'language', ttsLanguage: language });
    };
    turns++;
    const started = clock();
    const end = clientEndAt;
    clientEndAt = undefined;
    const record = { turn: turns, started, ...(end != null && started >= end && started - end <= 10000 ? {clientEnd: end} : {}) };
    timing = record;
    const owner = new AbortController();
    const signal = AbortSignal.any([owner.signal, AbortSignal.timeout(turnMs)]);
    active = owner;
    let pending = '', sent = '', followUp = false, acknowledged = false;
    const current = () => active === owner && !closed;
    function firstText() {
      if (record.firstTextAt != null) return;
      record.firstTextAt = clock();
      reportTiming('first_text', { turn: record.turn, promptToFirstTextMs: Math.round(record.firstTextAt - record.started), acknowledgment: acknowledged });
    }
    // A delayed neutral acknowledgment prevents multi-second dead air without
    // claiming that a reservation is already saved. It is interruptible.
    const holdTimer = slowAcknowledgmentMs > 0 ? setTimeout(() => {
      if (!current() || signal.aborted || pending || sent) return;
      acknowledged = true;
      useVoice();
      firstText();
      emit(MESSAGES[language].wait, false);
    }, slowAcknowledgmentMs) : undefined;
    holdTimer?.unref?.();
    slowTimer = holdTimer;
    const stopHold = () => {
      clearTimeout(holdTimer);
      if (slowTimer === holdTimer) slowTimer = undefined;
    };
    try {
      for await (const rawPart of respond(text, signal, next, selectLanguage)) {
        if (!current()) return;
        signal.throwIfAborted();
        if (rawPart?.goodbye) {
          stopHold(); useVoice();
          return goodbye();
        }
        if (rawPart?.followUp) {
          followUp = true;
          continue;
        }
        if (typeof rawPart !== 'string' || !rawPart) continue;
        let part = cleanSpokenChunk(rawPart);
        if (acknowledged && !sent && !pending && next === 'vi-VN') {
          part = part.replace(/^Dạ,\s*/iu, '');
          if (part) part = part[0].toUpperCase() + part.slice(1);
        }
        if (!part) continue;
        if (!pending && !part.trim()) continue;
        stopHold(); useVoice();
        if (pending) {
          firstText(); emit(pending, false);
          sent += pending;
        }
        const remaining = Math.max(0, 900 - sent.length);
        pending = clipOnBoundary(part, remaining);
        if (sent.length + pending.length >= 900 || remaining === 0) break;
      }
      if (!current()) return;
      if (!(sent + pending).trim()) throw new Error('empty');
      stopHold();
      if (followUp) waitForSpeech('question');
      firstText();
      reportTiming('reply_ready', { turn: record.turn, promptToReplyMs: Math.round(clock() - record.started), acknowledgment: acknowledged });
      emit(pending || ' ', true);
    } catch {
      if (!current()) return;
      stopHold(); useVoice();
      if (wasFollowingUp) waitForSpeech('question');
      logError('turn_fallback', signal.aborted ? 'timeout' : 'request_failed');
      firstText();
      reportTiming('reply_fallback', { turn: record.turn, promptToReplyMs: Math.round(clock() - record.started) });
      emit(sent ? MESSAGES[language].pause : MESSAGES[language].fallback, true);
    } finally {
      stopHold();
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
