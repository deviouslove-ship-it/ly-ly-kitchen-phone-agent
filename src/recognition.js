// Shared ConversationRelay recognition policy. Keep the same bilingual
// Deepgram model and TTS. A semantics-aware endpointer can wait through an
// incomplete thought, without making every complete sentence wait 1.5s.
export const DEFAULT_SPEECH_TIMEOUT = '1500';
export function recognitionSettings(env = {}) {
  const toggle = typeof env.STT_TURN_DETECTION === 'string' ? env.STT_TURN_DETECTION.trim().toLowerCase() : '';
  if (toggle && !['true','false'].includes(toggle)) throw new Error('invalid STT_TURN_DETECTION');
  const turnDetection = toggle !== 'false';
  const raw = typeof env.SPEECH_TIMEOUT_MS === 'string' ? env.SPEECH_TIMEOUT_MS.trim() : '';
  if (raw.toLowerCase() === 'auto') return { speechTimeout:'auto', turnDetection };
  const parsed = Number(raw || DEFAULT_SPEECH_TIMEOUT);
  if (!Number.isInteger(parsed) || parsed < 600 || parsed > 5000) throw new Error('invalid SPEECH_TIMEOUT_MS');
  // In the semantic profile, give uncertain or low-level speech time to
  // finish. The previous 850-ms deployment setting is not a useful floor.
  return { speechTimeout:String(turnDetection ? Math.max(1200,parsed) : parsed), turnDetection };
}
export function recognitionAttributes(config = {}) {
  const turnDetection = config.turnDetection !== false;
  const configured = config.speechTimeout ?? DEFAULT_SPEECH_TIMEOUT;
  const timeout = turnDetection && configured !== 'auto' ? String(Math.max(1200,Number(configured))) : configured;
  return {
    speechTimeout: timeout,
    turnDetection,
    ...(turnDetection ? { turnMinSilence: '500', eotThreshold: 0.85, includeInPrompt: 'turn-state' } : {}),
    partialPrompts: turnDetection,
    partialPromptOnHangup: false,
    // Keep existing barge-in and echo behavior; do not introduce responses
    // while Ly Ly's own audio is still playing.
    reportInputDuringAgentSpeech: 'none',
  };
}
