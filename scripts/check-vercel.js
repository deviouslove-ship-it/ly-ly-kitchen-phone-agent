import { WebSocket } from 'ws';
import { VERCEL_WEBHOOK, VERCEL_RELAY } from '../src/vercel.js';

async function unsignedUpgradeStatus(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { handshakeTimeout: 8000, followRedirects: false });
    ws.once('open', () => {
      ws.terminate();
      reject(new Error('unsigned WebSocket accepted; do not expose this deployment'));
    });
    ws.once('unexpected-response', (request, response) => {
      response.resume();
      request.destroy();
      resolve(response.statusCode);
    });
    ws.once('error', reject);
  });
}

try {
  const url = new URL(process.argv[2]);
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash ||
      url.username || url.password) throw new Error('pass the stable HTTPS production origin only');
  const origin = url.origin;
  const health = await fetch(origin + '/api/healthz', { redirect: 'manual', signal: AbortSignal.timeout(8000) });
  const status = await health.json().catch(() => null);
  if (health.status !== 200 || status?.ok !== true || status.service !== 'ly-ly-kitchen-phone-agent') {
    throw new Error('health check failed (HTTP ' + health.status + '): check the domain, protection and env');
  }
  const voice = await fetch(origin + VERCEL_WEBHOOK, {
    method: 'POST', body: new URLSearchParams({ CallSid: 'CAunsignedProbe' }),
    redirect: 'manual', signal: AbortSignal.timeout(8000),
  });
  if (voice.status !== 403 || (await voice.text()).trim() !== 'forbidden') {
    throw new Error('unsigned webhook was not rejected by Ly Ly (HTTP ' + voice.status + ')');
  }
  const upgrade = await unsignedUpgradeStatus(origin.replace(/^https:/, 'wss:') + VERCEL_RELAY);
  if (upgrade !== 403) throw new Error('unsigned WebSocket expected 403, received ' + upgrade);
  console.log('Health OK; unsigned Twilio POST and WSS rejected. A real call is still required.');
} catch (error) {
  console.error('Vercel smoke failed:', error instanceof Error ? error.message : 'unknown error');
  process.exitCode = 1;
}
