import { neon } from '@neondatabase/serverless';
import { vercelHealth } from '../src/vercel.js';
import { recognitionSettings } from '../src/recognition.js';
import { voiceSettings } from '../src/voice.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-LyLy-Release', 'kitchen-stt-kore-20261224');
  try {
    const config = recognitionSettings(process.env);
    res.setHeader('X-LyLy-Speech-Timeout-Ms',config.speechTimeout);
    res.setHeader('X-LyLy-Turn-Detection', String(config.turnDetection));
  } catch { /* health validation below reports invalid settings */ }
  try {
    const voices = voiceSettings(process.env);
    res.setHeader('X-LyLy-TTS-Voice-VI',voices.ttsVoice);
    res.setHeader('X-LyLy-TTS-Voice-EN',voices.englishVoice);
    res.setHeader('X-LyLy-TTS-Profile',voices.voiceProfile);
  } catch { /* health validation below reports invalid settings */ }
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ ok: false });
  }
  const status = vercelHealth(process.env);
  if (!status.ok) return res.status(503).json(status);
  try {
    const sql = neon(process.env.DATABASE_URL.trim(), { fetchOptions: { signal: AbortSignal.timeout(5000) } });
    await sql`SELECT code, revision, visit_date, visit_time, party, guest_name, phone FROM kitchen_bookings LIMIT 0`;
    return res.status(200).json(status);
  } catch {
    return res.status(503).json({ ...status, ok: false, error: 'database_unavailable' });
  }
}
