# Deploy the Track 1 restaurant hotline

Use the dedicated [ly-ly-kitchen-phone-agent repository](https://github.com/deviouslove-ship-it/ly-ly-kitchen-phone-agent) and a separate Vercel project with the same name. Leave other projects, phone numbers and webhooks unchanged.

## 1. Configure Vercel

Connect the GitHub repository to Vercel. Use production branch `main`, root directory `.`, framework preset **Other**, Node.js 24.x and Fluid Compute. Leave build and output overrides empty. The relay exports a Node HTTP server for [WebSocket upgrades](https://vercel.com/docs/functions/websockets).

A push to `main` triggers a production deployment via the Vercel GitHub App. Confirm the production commit in Vercel after pushing. If the repository is missing, grant the app access to this repository only, preserving existing selections.

Create a Neon Postgres database on the **Free** plan in the Vercel Marketplace. Connect it only to this project's Production environment, preferably in the same region as the relay. For local development or previews, use a separate development database. No confirmed booking from the previous in-memory version can be recovered after that instance exits.

Set the following variables for Production. Enter credentials through Vercel's secret fields. Redeploy after changing variables.

| Name | Value |
| --- | --- |
| `PUBLIC_BASE_URL` | Stable HTTPS origin, expected to be `https://ly-ly-kitchen-phone-agent.vercel.app`. No path or trailing slash. |
| `TWILIO_AUTH_TOKEN` | Secret for the account or subaccount that owns the new phone number. |
| `DATABASE_URL` | Neon connection string supplied by the integration. Keep it private. |
| `GEMINI_API_KEY` | Secret for a Gemini project with streaming model access. |
| `GEMINI_MODEL` | Optional. Defaults to `gemini-3.5-flash-lite`. The model must support structured JSON streaming. |
| `TTS_VOICE_PROFILE` | Default `kore`: `vi-VN-Chirp3-HD-Kore`, `en-US-Chirp3-HD-Kore`. Set `legacy` to roll back WaveNet; use `custom` to activate optional `TTS_VOICE` and `TTS_EN_VOICE`. |
| `SPEECH_TIMEOUT_MS` | Optional. Defaults to 1500. Accepts 600–5000 or `auto`; semantic profile floors numeric values at 1200. `STT_TURN_DETECTION=false` rolls back the semantic endpointer. |
| `MAX_CALL_SECONDS` | Optional. Defaults to 180. Vercel allows 30–210 with a 240-second relay timeout. |
| `MAX_TURNS`, `MAX_CONCURRENT_CALLS` | Optional. Defaults to 18 turns per call and three sockets per instance. |

Conversation Relay handles Deepgram and Google speech providers. This server needs no separate speech provider keys. Keep the public production domain reachable without a Vercel login. Preserve both Twilio signature checks.

## 2. Initialize Neon and verify the deployment

After linking the CLI to the Track 1 project, run the schema setup once before the first deployment using Neon. It is safe to repeat. This creates the reservations table and slot index. Keep the same database attached across redeployments.

```sh
npx vercel env run -e production --project ly-ly-kitchen-phone-agent -- node scripts/setup-db.js
```

To check persistence, confirm a fictional reservation, keep its code, redeploy, then call again with that code and the same contact number. Change the time, approve the change and cancel after verification. Use a development database for routine integration tests.

```sh
npm ci
npm test
curl -i https://ly-ly-kitchen-phone-agent.vercel.app/api/healthz
npm run check:vercel -- https://ly-ly-kitchen-phone-agent.vercel.app
```

With valid configuration the health endpoint returns HTTP 200 and `{"ok":true,"service":"ly-ly-kitchen-phone-agent"}`. HTTP 503 with `configuration_incomplete` means the deployed configuration is missing or invalid. Check Production variables and redeploy. The health response header `X-LyLy-Release: kitchen-fast-polite-20261224` identifies this dialogue release without exposing any configuration secrets. The header `X-LyLy-Speech-Timeout-Ms` reports the effective non-secret endpointing setting (an explicit environment value overrides the default). The health check also queries the booking schema without reading customer rows. A 503 with `database_unavailable` means you should verify the Neon connection and run the schema setup. The smoke test also expects unsigned voice POST and relay WebSocket requests to return 403. These checks do not place a call or verify credentials with the providers. Production logs emit timing-only `first_text`, `reply_ready`, `first_playback` events (milliseconds, turn index and acknowledgment flag only). The playback measure is available when Twilio sends speaker events; test on a real call and distinguish first acknowledgment from the substantive reply.

## 3. Verify the dedicated Track 1 number

1. Complete [Twilio Conversation Relay onboarding](https://www.twilio.com/docs/voice/conversationrelay/onboarding) for the account that will own the number.
2. For **+1 978-917-6219** only, check the incoming voice settings. For this number, choose **Webhook** and **HTTP POST** with `https://ly-ly-kitchen-phone-agent.vercel.app/api/twilio/voice`.
3. The signed response supplies `wss://ly-ly-kitchen-phone-agent.vercel.app/api/twilio/relay`. There is no second Voice URL to enter. For 403 responses check the public URL, method and matching account token.
4. Dial from an outside phone that has not been pre-verified. Check [Twilio trial restrictions](https://www.twilio.com/docs/api/errors/21264) if necessary. If the call fails, inspect the Twilio Debugger and Vercel function errors without logging transcripts or contact details.

## 4. Exercise the live workflow

- Start in English with “Book a table for four tonight.” If the last seating has passed, use tomorrow. Give a fictional name and contact number. Interrupt with “Đổi sang bảy giờ” (“Change to seven”). Check the corrected readback before saying “Xác nhận” (“Confirm”). Listen for six digits.
- Redial and start in Vietnamese with “Đặt bàn bốn người tối nay” (“Book a table for four tonight”). Ask “Change to seven” during a readback. Confirm, ask to move to eight, confirm again, then cancel and approve the cancellation. Check that changing languages keeps the other fields.
- Try an unrelated question during confirmation, a weak “dạ” and then an explicit confirmation. Check a saved reservation by code and contact number after redialing, without editing it. Try yesterday, 10 PM and a party of 17. Expect a correction question and no booking. Ask “How much is beef pho?” and expect 12 euros.
- Use the [full call script](README.md#try-the-hotline) to record an actual phone demo. Publish a public YouTube video under three minutes with English subtitles for Vietnamese speech. Provide the dedicated number, public repository, project description and English testing instructions on [Devpost](https://twilio.devpost.com/rules). Keep the service and number available through judging.
