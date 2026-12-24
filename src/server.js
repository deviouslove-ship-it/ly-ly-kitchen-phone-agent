import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import twilio from 'twilio';
import { WebSocket, WebSocketServer } from 'ws';
import { createBookings } from './bookings.js';
import { createGemini } from './gemini.js';
import { createReceptionist } from './kitchen.js';
import { createSession } from './session.js';

const WEBHOOK = '/twilio/voice';
const RELAY = '/twilio/relay';
const GREETING = 'Dạ, em là Ly Ly của Quán Ly Ly. Rất vui được gặp quý khách! Mình xem thực đơn hay đặt bàn thử trước ạ?';
const DEFAULT_TTS_VOICE = 'vi-VN-Wavenet-A';
const DEFAULT_SPEECH_TIMEOUT = '850';
const SPEECH_HINTS = [
  'Quán Ly Ly', 'đặt bàn', 'bốn người', 'tối nay', 'đổi sang bảy giờ', 'hủy bàn', 'xác nhận',
  'giờ mở cửa', 'thực đơn', 'phở bò', 'bún chả', 'tạm biệt', 'Ly Ly Vietnamese Kitchen',
  'book a table', 'for four tonight', 'change to seven', 'cancel my booking', 'confirm',
  'opening hours', 'menu', 'euros', 'goodbye',
].join(', ');

function speechTimeoutValue(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return DEFAULT_SPEECH_TIMEOUT;
  if (raw.toLowerCase() === 'auto') return 'auto';
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 600 || parsed > 5000) {
    throw new Error('invalid SPEECH_TIMEOUT_MS');
  }
  return String(parsed);
}

function integer(value, fallback, min, max) {
  const raw = typeof value === 'string' ? value.trim() : value;
  const parsed = Number(raw === undefined || raw === null || raw === '' ? fallback : raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) throw new Error('invalid numeric configuration');
  return parsed;
}

export function settings(env) {
  const rawBase = typeof env.PUBLIC_BASE_URL === 'string' ? env.PUBLIC_BASE_URL.trim() : '';
  const url = new URL(rawBase);
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash ||
      url.username || url.password) throw new Error('PUBLIC_BASE_URL must be an HTTPS origin');
  const authToken = typeof env.TWILIO_AUTH_TOKEN === 'string' ? env.TWILIO_AUTH_TOKEN.trim() : '';
  const apiKey = typeof env.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : '';
  if (!authToken || !apiKey) throw new Error('missing server credentials');
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl || !/^postgres(ql)?:$/.test(new URL(databaseUrl).protocol)) throw new Error('invalid DATABASE_URL');
  const rawModel = typeof env.GEMINI_MODEL === 'string' ? env.GEMINI_MODEL.trim() : '';
  const rawVoice = typeof env.TTS_VOICE === 'string' ? env.TTS_VOICE.trim() : '';
  const ttsVoice = rawVoice || DEFAULT_TTS_VOICE;
  if (!/^[a-zA-Z0-9_-]{3,64}$/.test(ttsVoice)) throw new Error('invalid TTS_VOICE');
  const speechTimeout = speechTimeoutValue(env.SPEECH_TIMEOUT_MS);
  return {
    origin: url.origin, authToken, databaseUrl,
    apiKey, model: rawModel || 'gemini-3.5-flash-lite', ttsVoice, speechTimeout,
    port: integer(env.PORT, 3000, 1, 65535),
    maxCalls: integer(env.MAX_CONCURRENT_CALLS, 3, 1, 30),
    callMs: integer(env.MAX_CALL_SECONDS, 180, 30, 600) * 1000,
    maxTurns: integer(env.MAX_TURNS, 18, 1, 60),
  };
}

export function createLyLyServer(config, extract = createGemini(config)) {
  const bookings = createBookings(config.databaseUrl);
  const webhookPath = config.webhookPath ?? WEBHOOK;
  const relayPath = config.relayPath ?? RELAY;
  const wsOrigin = config.origin.replace(/^https:/, 'wss:');
  const wsUrl = wsOrigin + relayPath;
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 16_384, perMessageDeflate: false });
  function valid(signature, url, params = {}) {
    return typeof signature === 'string' && signature.length <= 128 &&
      twilio.validateRequest(config.authToken, signature, url, params);
  }
  function parseReqUrl(rawUrl) {
    try {
      return new URL(rawUrl ?? '/', config.origin);
    } catch {
      return null;
    }
  }
  function respondHTTP(res, status, type, body) {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(body);
  }
  const plain = (res, status, body) => respondHTTP(res, status, 'text/plain; charset=utf-8', body);
  const server = createServer(async (req, res) => {
    const parsedUrl = parseReqUrl(req.url);
    const pathname = parsedUrl ? parsedUrl.pathname : '';
    if (req.method === 'GET' && pathname === '/healthz') return plain(res, 200, 'ok');
    if (req.method !== 'POST' || (pathname !== webhookPath && pathname !== webhookPath + '/')) {
      return plain(res, 404, 'not found');
    }
    if (!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
      return plain(res, 415, 'unsupported content type');
    }
    try {
      const body = [];
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > 16_384) {
          res.setHeader('Connection', 'close');
          return plain(res, 413, 'request too large');
        }
        body.push(chunk);
      }
      const params = Object.create(null);
      for (const [name, value] of new URLSearchParams(Buffer.concat(body).toString('utf8'))) {
        if (!(name in params)) params[name] = value;
        else if (Array.isArray(params[name])) params[name].push(value);
        else params[name] = [params[name], value];
      }
      const exactWebhookUrl = config.origin + parsedUrl.pathname + parsedUrl.search;
      const sig = req.headers['x-twilio-signature'];
      if (!valid(sig, exactWebhookUrl, params) && !valid(sig, config.origin + webhookPath, params)) {
        return plain(res, 403, 'forbidden');
      }
      const xml = new twilio.twiml.VoiceResponse();
      const vietnamese = { ttsProvider: 'Google', voice: config.ttsVoice ?? DEFAULT_TTS_VOICE };
      const relay = xml.connect().conversationRelay({
        url: wsUrl,
        transcriptionProvider: 'Deepgram', speechModel: 'nova-3-general', transcriptionLanguage: 'multi',
        hints: SPEECH_HINTS,
        ttsLanguage: 'vi-VN', ...vietnamese,
        welcomeGreeting: GREETING,
        welcomeGreetingInterruptible: 'speech', interruptible: 'speech',
        interruptSensitivity: 'medium',
        events: 'speaker-events',
        echoPromptFiltering: true,
        partialPrompts: false,
        applicationReconnect: true,
        speechTimeout: config.speechTimeout ?? DEFAULT_SPEECH_TIMEOUT,
      });
      relay.language({ code: 'vi-VN', ...vietnamese });
      relay.language({ code: 'en-US', ttsProvider: 'Google', voice: 'en-US-Wavenet-F' });
      return respondHTTP(res, 200, 'text/xml; charset=utf-8', xml.toString());
    } catch (err) {
      console.error('[ly-ly-kitchen-phone-agent] webhook error:', err instanceof Error ? err.message : 'bad_request');
      if (!res.headersSent && !res.destroyed) plain(res, 400, 'bad request');
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    const parsedUrl = parseReqUrl(req.url);
    const pathname = parsedUrl ? parsedUrl.pathname : '';
    const sig = req.headers['x-twilio-signature'];
    const pathMatches = pathname === relayPath || pathname === relayPath + '/';
    const exactWsUrl = parsedUrl ? wsOrigin + parsedUrl.pathname + parsedUrl.search : '';
    const sigOk = pathMatches && (
      valid(sig, exactWsUrl) || valid(sig, wsUrl) || valid(sig, wsUrl + '/')
    );
    if (!sigOk) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    if (sockets.clients.size >= config.maxCalls) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      return;
    }
    try {
      socket.setNoDelay(true);
      socket.setKeepAlive(true, 15_000);
    } catch { /* non-TCP test sockets */ }
    sockets.handleUpgrade(req, socket, head, (ws) => sockets.emit('connection', ws));
  });
  sockets.on('connection', (ws) => {
    const pingMs = config.pingMs ?? 20_000;
    let alive = true;
    ws.on('pong', () => { alive = true; });
    const session = createSession({ respond: createReceptionist({ extract, bookings }), maxTurns: config.maxTurns, onTiming(event, ms) {
      console.info('[ly-ly-timing]', event, JSON.stringify(ms));
    }, send(message) {
      if (ws.readyState === WebSocket.OPEN) {
        try { ws.send(JSON.stringify(message)); } catch { ws.terminate(); }
      }
    } });
    const ping = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (!alive) {
        ws.terminate();
        return;
      }
      alive = false;
      try { ws.ping(); } catch { ws.terminate(); }
    }, pingMs);
    const expire = setTimeout(() => session.expire(), config.callMs);
    const cleanup = setTimeout(() => ws.terminate(), config.callMs + 6000);
    ping.unref();
    expire.unref();
    cleanup.unref();
    ws.on('message', (raw, binary) => {
      alive = true;
      if (binary) return ws.close(1003, 'text required');
      let message;
      try { message = JSON.parse(raw.toString()); }
      catch { return ws.close(1007, 'invalid JSON'); }
      void session.onMessage(message).catch((err) => {
        console.error('[ly-ly-kitchen-phone-agent] session error:', err instanceof Error ? err.message : 'unknown');
        ws.close(1011, 'session error');
      });
    });
    ws.on('error', () => ws.terminate());
    ws.once('close', () => {
      clearInterval(ping);
      clearTimeout(expire);
      clearTimeout(cleanup);
      session.close();
    });
  });
  return { server, sockets };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = settings(process.env);
  const { server, sockets } = createLyLyServer(config);
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
    for (const ws of sockets.clients) ws.terminate();
    sockets.close();
    server.close();
  });
  server.listen(config.port, '0.0.0.0', () => console.log('Ly Ly relay listening'));
}
