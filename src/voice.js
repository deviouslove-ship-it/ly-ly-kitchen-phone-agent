// Google Chirp3-HD voices listed by Twilio for both vi-VN and en-US.
// Same voice persona on both languages; not the Gemini Live audio engine.
export const DEFAULT_TTS_VOICE = 'vi-VN-Chirp3-HD-Kore';
export const DEFAULT_ENGLISH_VOICE = 'en-US-Chirp3-HD-Kore';
export function voiceSettings(env = {}) {
  const profile = String(env.TTS_VOICE_PROFILE ?? '').trim().toLowerCase() || 'kore';
  if (profile === 'legacy') return { ttsVoice:'vi-VN-Wavenet-A', englishVoice:'en-US-Wavenet-F', voiceProfile:profile };
  if (profile === 'custom') {
    const ttsVoice = String(env.TTS_VOICE ?? '').trim();
    const englishVoice = String(env.TTS_EN_VOICE ?? '').trim() || DEFAULT_ENGLISH_VOICE;
    if (![ttsVoice,englishVoice].every(v=>/^[a-zA-Z0-9_-]{3,64}$/.test(v))) throw new Error('invalid TTS voice');
    return { ttsVoice,englishVoice,voiceProfile:profile };
  }
  const names = { kore:'Kore', leda:'Leda', aoede:'Aoede', zephyr:'Zephyr' };
  const name = names[profile];
  if (!Object.hasOwn(names,profile)) throw new Error('invalid TTS_VOICE_PROFILE');
  return { ttsVoice:'vi-VN-Chirp3-HD-'+name, englishVoice:'en-US-Chirp3-HD-'+name, voiceProfile:profile };
}
