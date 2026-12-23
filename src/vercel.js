import { createLyLyServer, settings } from './server.js';

export const VERCEL_WEBHOOK = '/api/twilio/voice';
export const VERCEL_RELAY = '/api/twilio/relay';
export const VERCEL_MAX_CALL_SECONDS = 210;

export function vercelSettings(env) {
  const config = settings(env);
  if (config.callMs > VERCEL_MAX_CALL_SECONDS * 1000) {
    throw new Error('MAX_CALL_SECONDS exceeds the Vercel call cap');
  }
  if (!/^gemini-[a-z0-9.-]+$/.test(config.model)) throw new Error('invalid GEMINI_MODEL');
  return { ...config, webhookPath: VERCEL_WEBHOOK, relayPath: VERCEL_RELAY };
}

export function createVercelServer(env, extract) {
  return createLyLyServer(vercelSettings(env), extract);
}

export function vercelHealth(env) {
  try {
    vercelSettings(env);
    return { ok: true, service: 'ly-ly-kitchen-phone-agent' };
  } catch {
    return { ok: false, service: 'ly-ly-kitchen-phone-agent', error: 'configuration_incomplete' };
  }
}
