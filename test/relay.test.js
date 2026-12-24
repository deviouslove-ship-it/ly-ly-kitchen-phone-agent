import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import twilio from 'twilio';
import { WebSocket } from 'ws';
import { createLyLyServer } from '../src/server.js';
import { createVercelServer, VERCEL_WEBHOOK, VERCEL_RELAY, vercelHealth, vercelSettings } from '../src/vercel.js';
import { createSession } from '../src/session.js';
import { createGemini, decodeGeminiSse } from '../src/gemini.js';

const origin = 'https://lyly.example.com';
const authToken = 'test-only-auth-token';
const setup = { type: 'setup', callSid: 'CA123' };
const prompt = (voicePrompt) => ({ type: 'prompt', last: true, voicePrompt });
const encode = new TextEncoder();
const tick = () => new Promise(resolve => setImmediate(resolve));

async function startCall(session, output) {
  await session.onMessage(setup);
  const greeting = output.shift();
  assert.equal(greeting.type, 'text');
  assert.equal(greeting.lang, 'en-US');
  assert.match(greeting.token, /Welcome to Ly Ly.*menu.*book.*English or Vietnamese/);
  assert.equal(greeting.interruptible, true);
  assert.equal(greeting.last, true);
}

test('parses split SSE with UTF-8 and ignores thought parts', async () => {
  const data = encode.encode('data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"private"},{"text":"Mèo Ly Ly"}]}}]}\r\n\r\n');
  const split = data.indexOf(0xc3) + 1;
  const source = new ReadableStream({ start(c) {
    c.enqueue(data.slice(0, split));
    c.enqueue(data.slice(split));
    c.close();
  } });
  const out = [];
  for await (const token of decodeGeminiSse(source)) out.push(token);
  assert.deepEqual(out, ['Mèo Ly Ly']);
});

test('provides a spoken fallback, bounds turns and does not share calls', async () => {
  const output = [], next = [];
  const args = { maxTurns: 1, async *respond(text) {
    if (text === 'rỗng') throw new Error('hidden backend detail');
    yield 'Chào từ cuộc gọi khác';
  } };
  const a = createSession({ ...args, send: m => output.push(m) });
  const b = createSession({ ...args, send: m => next.push(m) });
  await a.onMessage(prompt('before setup'));
  await startCall(a, output);
  await a.onMessage(prompt('rỗng'));
  await a.onMessage(prompt('thử lại'));
  assert.match(output[0].token, /thử nói lại/);
  assert.deepEqual(output[1], { type: 'end' });
  await startCall(b, next);
  await b.onMessage(prompt('bắt đầu'));
  assert.equal(next[0].token, 'Chào từ cuộc gọi khác');
});

const databaseUrl = 'postgresql://demo@db.example.invalid/kitchen';
const fakeVercelEnv = {
  DATABASE_URL: databaseUrl,
  PUBLIC_BASE_URL: origin,
  TWILIO_AUTH_TOKEN: authToken,
  GEMINI_API_KEY: 'test-only-key',
  MAX_CONCURRENT_CALLS: '1',
  MAX_CALL_SECONDS: '30',
  MAX_TURNS: '2',
};

test('Vercel rejects missing credentials, bad origins and durations beyond its call cap', () => {
  assert.equal(vercelHealth(fakeVercelEnv).ok, true);
  assert.equal(vercelHealth({ ...fakeVercelEnv, DATABASE_URL: '' }).ok, false);
  assert.deepEqual(vercelHealth({ ...fakeVercelEnv, GEMINI_API_KEY: '' }), {
    ok: false, service: 'ly-ly-kitchen-phone-agent', error: 'configuration_incomplete',
  });
  assert.throws(() => vercelSettings({ ...fakeVercelEnv, PUBLIC_BASE_URL: origin + '/path' }));
  assert.throws(() => vercelSettings({ ...fakeVercelEnv, MAX_CALL_SECONDS: '211' }));
  assert.equal(vercelSettings({ ...fakeVercelEnv, MAX_CALL_SECONDS: '210' }).callMs, 210_000);
});

test('Vercel route modules export the HTTP servers without listening themselves', async (t) => {
  const previous = {};
  for (const [key, value] of Object.entries(fakeVercelEnv)) {
    previous[key] = process.env[key];
    process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const voice = (await import('../api/twilio/voice.js')).default;
  const relay = (await import('../api/twilio/relay.js')).default;
  assert.equal(voice.listenerCount('request'), 1);
  assert.equal(relay.listenerCount('upgrade'), 1);
  assert.equal(voice.listening, false);
  assert.equal(relay.listening, false);
  const health = (await import('../api/healthz.js')).default;
  const database = t.mock.method(globalThis, 'fetch', async () => Response.json({ fields: [], rows: [] }));
  async function invoke(method) {
    const res = { setHeader() {}, status(code) { this.code = code; return this; },
      json(json) { this.payload = json; } };
    await health({ method }, res);
    return [res.code, res.payload];
  }
  assert.deepEqual(await invoke('GET'), [200, { ok: true, service: 'ly-ly-kitchen-phone-agent' }]);
  assert.deepEqual(await invoke('POST'), [405, { ok: false }]);
  database.mock.mockImplementation(async () => { throw new Error('unavailable'); });
  assert.deepEqual(await invoke('GET'), [503, {
    ok: false, service: 'ly-ly-kitchen-phone-agent', error: 'database_unavailable',
  }]);
});

for (const vercel of [false, true]) {
test((vercel ? 'Vercel' : 'local') + ' HTTP to WebSocket: verifies both signatures and completes a spoken turn',
    { timeout: 5000 }, async (t) => {
  const mockedModel = async () => ({ intent: 'hours' });
  const { server, sockets } = vercel ? createVercelServer(fakeVercelEnv, mockedModel)
    : createLyLyServer({ origin, authToken, databaseUrl, maxCalls: 1, maxTurns: 2, callMs: 30_000 }, mockedModel);
  server.listen(0, '127.0.0.1');
  t.after(async () => {
    for (const ws of sockets.clients) ws.terminate();
    sockets.close();
    await new Promise(resolve => server.close(resolve));
  });
  await once(server, 'listening');
  const local = 'http://127.0.0.1:' + server.address().port;
  const params = { CallSid: 'CA123', From: '+15555550101' };
  const webhook = vercel ? VERCEL_WEBHOOK : '/twilio/voice';
  const relay = vercel ? VERCEL_RELAY : '/twilio/relay';
  const body = new URLSearchParams(params);
  const signed = twilio.getExpectedTwilioSignature(authToken, origin + webhook, params);
  assert.equal((await fetch(local + webhook, { method: 'POST', body, headers: {
    'x-twilio-signature': signed,
  } })).status, 200);
  const response = await fetch(local + webhook, { method: 'POST', body, headers: {
    'x-twilio-signature': signed,
  } });
  const twiml = await response.text();
  const relayTag = twiml.match(/<ConversationRelay\s[^>]+>/)[0];
  assert.match(relayTag, /transcriptionProvider="Deepgram"/);
  assert.match(relayTag, /transcriptionLanguage="multi"/);
  assert.match(relayTag, /speechModel="nova-3-general"/);
  assert.match(relayTag, /ttsLanguage="vi-VN"/);
  assert.match(relayTag, /ttsProvider="Google"/);
  assert.match(relayTag, /voice="vi-VN-Chirp3-HD-Kore"/);
  assert.match(relayTag, /hints="[^"]*đặt bàn[^"]*thực đơn[^"]*book a table[^"]*menu/);
  assert.doesNotMatch(relayTag, /\slanguage=/);
  assert.match(twiml, /welcomeGreeting="Dạ, em là Ly Ly[^"]*Quán Ly Ly[^"]*đặt bàn/);
  assert.match(twiml, /welcomeGreetingInterruptible="speech"/);
  assert.match(twiml, /interruptible="speech"/);
  const languages = twiml.match(/<Language\s[^>]+>/g);
  assert.equal(languages.length, 2);
  for (const [code, voice] of [
    ['vi-VN', 'vi-VN-Chirp3-HD-Kore'], ['en-US', 'en-US-Chirp3-HD-Kore'],
  ]) {
    const tag = languages.find(tag => tag.includes('code="' + code + '"'));
    assert.doesNotMatch(tag, /transcriptionProvider=|speechModel=|transcriptionLanguage=/);
    assert.ok(tag.includes('voice="' + voice + '"'));
    assert.match(tag, /ttsProvider="Google"/);
  }
  assert.match(twiml, /echoPromptFiltering="true"/);
  assert.match(twiml, /partialPrompts="true"/);
  assert.match(twiml, /applicationReconnect="true"/);
  assert.match(twiml, /speechTimeout="1500"/);
  assert.match(twiml, /turnDetection="true"/);
  assert.match(twiml, /turnMinSilence="500"/);
  assert.match(twiml, /eotThreshold="0.85"/);
  assert.match(twiml, /includeInPrompt="turn-state"/);
  assert.match(twiml, /partialPromptOnHangup="false"/);
  assert.match(twiml, /reportInputDuringAgentSpeech="none"/);
  assert.ok(twiml.includes('wss://lyly.example.com' + relay));
  const wrongPath = twilio.getExpectedTwilioSignature(authToken, origin + '/wrong', params);
  assert.equal((await fetch(local + webhook, { method: 'POST', body, headers: {
    'x-twilio-signature': wrongPath,
  } })).status, 403);
  assert.equal((await fetch(local + webhook, { method: 'POST', body })).status, 403);
  const socketUrl = local.replace(/^http:/, 'ws:') + relay;
  async function rejected(headers, status) {
    const ws = new WebSocket(socketUrl, { headers });
    const code = await new Promise(resolve => ws.once('unexpected-response', (request, res) => {
      res.resume();
      request.destroy();
      resolve(res.statusCode);
    }));
    ws.on('error', () => {});
    assert.equal(code, status);
  }
  await rejected({}, 403);
  const sig = twilio.getExpectedTwilioSignature(authToken, 'wss://lyly.example.com' + relay, {});
  const headers = { 'x-twilio-signature': sig };
  const ws = new WebSocket(socketUrl, { headers });
  await once(ws, 'open');
  await rejected(headers, 503);
  const welcome = once(ws, 'message');
  ws.send(JSON.stringify(setup));
  const english = JSON.parse((await welcome)[0]);
  assert.equal(english.lang, 'en-US');
  assert.match(english.token, /Vietnamese Kitchen.*book/);
  assert.equal(english.interruptible, true);
  const result = once(ws, 'message');
  ws.send(JSON.stringify({ ...prompt('Quán mở cửa lúc nào?'), lang: 'vi' }));
  assert.deepEqual(JSON.parse((await result)[0]), {
    type: 'text', token: 'Dạ, quán em mở cửa mỗi ngày từ 11 giờ đến 22 giờ, theo giờ Việt Nam. Lượt đặt cuối lúc 21 giờ ạ.', last: true, interruptible: true,
  });
  ws.close();
  await once(ws, 'close');
});
}

test('streams structured Gemini extraction with one transient retry and no credentials in the URL', async () => {
  const requests = [];
  const extract = createGemini({
    apiKey: 'test-only-key', model: 'gemini-3.5-flash-lite',
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (requests.length === 1) return new Response('busy', { status: 503 });
      const frames = ['{"intent":"book","spokenLanguage":"en",', '"party":4}'].map(text =>
        'data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }) + '\n\n');
      return new Response(frames.join(''));
    },
  });
  const signal = new AbortController().signal;
  assert.deepEqual(await extract('book for four', signal, { expected: 'party' }), { intent: 'book', spokenLanguage: 'en', party: 4 });
  assert.equal(requests.length, 2);
  const { url, options } = requests[1];
  assert.match(url, /streamGenerateContent\?alt=sse$/);
  assert.ok(!url.includes('test-only-key'));
  assert.equal(options.headers['x-goog-api-key'], 'test-only-key');
  assert.equal(options.signal, signal);
  const body = JSON.parse(options.body);
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.equal(JSON.parse(body.contents[0].parts[0].text).utterance, 'book for four');
  assert.match(body.systemInstruction.parts[0].text, /Quán Ly Ly/);
});

test('an English caller hears fallback and expiry in English without upstream details', async () => {
  const sent = [], errors = [];
  const s = createSession({ send: m => sent.push(m), onError: (...args) => errors.push(args),
    async *respond() { throw new Error('private'); } });
  await startCall(s, sent);
  await s.onMessage({ ...prompt('hours'), lang: 'en' });
  s.expire();
  assert.match(sent[1].token, /say it again/);
  assert.match(sent[2].token, /Thanks for calling/);
  assert.deepEqual(sent[3], { type: 'end' });
  assert.doesNotMatch(JSON.stringify({ sent, errors }), /private/);
});

test('trims pasted env credentials and treats blank optional vars as defaults', () => {
  const cfg = vercelSettings({
    DATABASE_URL: databaseUrl,
    PUBLIC_BASE_URL: '  https://lyly.example.com  ',
    TWILIO_AUTH_TOKEN: '  secret-token\n',
    GEMINI_API_KEY: '  fake-key  ',
    GEMINI_MODEL: '   ',
    MAX_CALL_SECONDS: '',
    MAX_CONCURRENT_CALLS: ' ',
    MAX_TURNS: '',
  });
  assert.equal(cfg.origin, 'https://lyly.example.com');
  assert.equal(cfg.authToken, 'secret-token');
  assert.equal(cfg.apiKey, 'fake-key');
  assert.equal(cfg.model, 'gemini-3.5-flash-lite');
  assert.equal(cfg.callMs, 180_000);
  assert.equal(cfg.maxCalls, 3);
  assert.equal(cfg.maxTurns, 18);
  assert.equal(cfg.speechTimeout, '1500');
  assert.equal(cfg.turnDetection,true);
  assert.equal(cfg.ttsVoice,'vi-VN-Chirp3-HD-Kore');
  assert.equal(cfg.englishVoice,'en-US-Chirp3-HD-Kore');
  assert.equal(vercelSettings({ ...fakeVercelEnv,TTS_VOICE:'vi-VN-Wavenet-A' }).ttsVoice,'vi-VN-Chirp3-HD-Kore');
  assert.equal(vercelSettings({ ...fakeVercelEnv,TTS_VOICE_PROFILE:'legacy' }).ttsVoice,'vi-VN-Wavenet-A');
  assert.equal(vercelSettings({ ...fakeVercelEnv,TTS_VOICE_PROFILE:'legacy' }).englishVoice,'en-US-Wavenet-F');
  assert.throws(()=>vercelSettings({...fakeVercelEnv,TTS_VOICE_PROFILE:'unsupported'}),/invalid TTS_VOICE_PROFILE/);
  assert.equal(vercelSettings({ ...fakeVercelEnv,SPEECH_TIMEOUT_MS:'850' }).speechTimeout,'1200');
  assert.equal(vercelSettings({ ...fakeVercelEnv,SPEECH_TIMEOUT_MS:'850',STT_TURN_DETECTION:'false' }).speechTimeout,'850');
  assert.equal(vercelSettings({ ...fakeVercelEnv, SPEECH_TIMEOUT_MS: 'auto' }).speechTimeout, 'auto');
  assert.equal(vercelSettings({ ...fakeVercelEnv, SPEECH_TIMEOUT_MS: '1200' }).speechTimeout, '1200');
  assert.throws(() => vercelSettings({ ...fakeVercelEnv, SPEECH_TIMEOUT_MS: '200' }));
});

test('handles natural Vietnamese farewells, strips markdown, and logs Twilio errors', async () => {
  const output = [];
  const errors = [];
  const s = createSession({
    send: m => output.push(m),
    onError: (code, detail) => errors.push([code, detail]),
    async *respond() {
      if (output.length) yield { goodbye: true };
      else yield '**Phở bò** giá *12 euro*.';
    },
  });
  await startCall(s, output);
  await s.onMessage({ type: 'error', description: 'voice warning' });
  assert.deepEqual(errors, [['twilio_relay_error', 'twilio_error']]);
  // Omitted last is accepted and markdown is stripped before TTS; a sentence with "tạm biệt" does not end call.
  await s.onMessage({ type: 'prompt', voicePrompt: 'giá phở bò trước khi tạm biệt' });
  assert.deepEqual(output[0], {
    type: 'text', token: 'Phở bò giá 12 euro.', last: true, interruptible: true,
  });
  await s.onMessage(prompt('Tạm biệt Ly Ly nhé'));
  assert.match(output[1].token, /Hẹn gặp lại/);
  await s.onMessage({ type: 'info', name: 'agentSpeaking', value: false });
  assert.deepEqual(output[2], { type: 'end' });
});

test('accepts signed Twilio webhook with query string and WebSocket upgrade with trailing slash',
  { timeout: 5000 }, async (t) => {
  const mockedModel = async () => ({ intent: 'hours' });
  const { server, sockets } = createVercelServer(fakeVercelEnv, mockedModel);
  server.listen(0, '127.0.0.1');
  t.after(async () => {
    for (const ws of sockets.clients) ws.terminate();
    sockets.close();
    await new Promise(resolve => server.close(resolve));
  });
  await once(server, 'listening');
  const local = 'http://127.0.0.1:' + server.address().port;
  const params = { CallSid: 'CA999' };
  const body = new URLSearchParams(params);
  const webhookWithQuery = VERCEL_WEBHOOK + '?source=judge';
  const signedHook = twilio.getExpectedTwilioSignature(authToken, origin + webhookWithQuery, params);
  const hookRes = await fetch(local + webhookWithQuery, {
    method: 'POST', body, headers: { 'x-twilio-signature': signedHook },
  });
  assert.equal(hookRes.status, 200);

  const slashUrl = 'wss://lyly.example.com' + VERCEL_RELAY + '/';
  const sigSlash = twilio.getExpectedTwilioSignature(authToken, slashUrl, {});
  const ws = new WebSocket(local.replace(/^http:/, 'ws:') + VERCEL_RELAY + '/', {
    headers: { 'x-twilio-signature': sigSlash },
  });
  await once(ws, 'open');
  ws.close();
  await once(ws, 'close');
});

test('terminates unresponsive zombie WebSockets on missed pong and aborts stalled SSE streams',
  { timeout: 5000 }, async (t) => {
  const { server, sockets } = createLyLyServer({
    origin, authToken, databaseUrl, maxCalls: 1, maxTurns: 2, callMs: 30_000, pingMs: 40,
  }, async () => ({ intent: 'hours' }));
  server.listen(0, '127.0.0.1');
  t.after(async () => {
    for (const ws of sockets.clients) ws.terminate();
    sockets.close();
    await new Promise(resolve => server.close(resolve));
  });
  await once(server, 'listening');
  const sig = twilio.getExpectedTwilioSignature(authToken, 'wss://lyly.example.com/twilio/relay', {});
  const ws = new WebSocket('ws://127.0.0.1:' + server.address().port + '/twilio/relay', {
    headers: { 'x-twilio-signature': sig },
    autoPong: false,
  });
  await once(ws, 'open');
  await once(ws, 'close');
  for (let i = 0; i < 10 && sockets.clients.size > 0; i++) await tick();
  assert.equal(sockets.clients.size, 0);

  // Stalled SSE reader cancels cleanly when AbortSignal fires.
  const abort = new AbortController();
  const stalled = new ReadableStream({ start() { /* never enqueues */ } });
  setTimeout(() => abort.abort(new Error('timeout')), 25);
  await assert.rejects(async () => {
    for await (const _ of decodeGeminiSse(stalled, abort.signal)) { /* noop */ }
  });
});

test('slow-turn acknowledgment starts once, then real reply; fast turns never add filler', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const out=[], metrics=[]; let release; let fakeClock=0;
  const gate=new Promise(r=>{release=r});
  const s=createSession({ send:m=>out.push(m), onTiming:(event,val)=>metrics.push([event,val]),
    clock:()=>fakeClock, slowAcknowledgmentMs:1300,
    async *respond(text) { if(text==='slow') await gate; yield 'Dạ, em đã kiểm tra ạ.'; } });
  await s.onMessage(setup);out.length=0;
  await s.onMessage(prompt('fast'));
  assert.equal(out.filter(x=>x.type==='text').length,1);
  out.length=0;
  await s.onMessage({type:'info',name:'clientSpeaking',value:false});
  fakeClock=850;
  const slow=s.onMessage(prompt('slow'));
  await Promise.resolve();
  fakeClock+=1299;t.mock.timers.tick(1299);
  assert.equal(out.filter(x=>x.type==='text').length,0);
  fakeClock+=1;t.mock.timers.tick(1);
  assert.equal(out.at(-1).last,false);
  assert.match(out.at(-1).token,/em kiểm tra/);
  await s.onMessage({type:'info',name:'agentSpeaking',value:true});
  fakeClock+=300;release();await slow;
  assert.equal(out.filter(x=>x.type==='text').length,2);
  assert.equal(out.at(-1).last,true);
  assert.equal(metrics.filter(([e])=>e==='reply_ready').at(-1)[1].promptToReplyMs,1600);
  assert.equal(metrics.filter(([e])=>e==='first_playback').at(-1)[1].endOfSpeechToPlaybackMs,2150);
  s.close();
});

test('interrupting slow acknowledgment cancels stale turn and prevents duplicate or late text',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const out=[];let release;const gate=new Promise(r=>{release=r});
  const s=createSession({send:m=>out.push(m),slowAcknowledgmentMs:1300,async *respond(text){if(text==='slow')await gate;yield text==='slow'?'old':'new';}});
  await s.onMessage(setup);out.length=0;
  const old=s.onMessage(prompt('slow'));await Promise.resolve();t.mock.timers.tick(1300);
  assert.equal(out.filter(x=>x.type==='text').length,1);
  await s.onMessage({type:'interrupt'});
  await s.onMessage(prompt('change'));
  release();await old;t.mock.timers.tick(2000);
  assert.equal(out.filter(x=>x.type==='text').length,2);
  assert.equal(out.at(-1).token,'new');
  s.close();
});
