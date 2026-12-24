# Quán Ly Ly — Vietnamese Kitchen

A bilingual restaurant hotline for **Twilio Voice AI Hackathon, Track 1**. Callers can ask about hours and prices, check seats, book a table, change the time or cancel in Vietnamese and English. Switch languages or interrupt at any step to correct one or more details.

This is a fictional restaurant. Use a made-up name and contact number. A confirmation reserves demo seats only. The dedicated Track 1 number is **[+1 978-917-6219](tel:+19789176219)**.

## Try the hotline

Call the Track 1 number from an outside phone. Pick a future time in Vietnam. For a repeatable demo, use tomorrow.

| Step | English | Vietnamese |
| --- | --- | --- |
| Check hours | What time do you open? | Quán mở cửa lúc mấy giờ? |
| Ask about prices | How much is beef pho? | Phở bò bao nhiêu tiền? |
| Start a booking | Book a table for four tomorrow at six PM. | Đặt bàn bốn người ngày mai lúc sáu giờ tối. |
| Give fictional details | Demo An. My number is 202 555 0142. | Tên là An. Số điện thoại là 202 555 0142. |
| Interrupt the readback | Change to seven. | Đổi sang bảy giờ. |
| Approve the corrected details | Yes, please. | Đúng rồi. |
| Change the confirmed time | Move it to eight PM. | Đổi sang tám giờ tối. |
| Approve the update | Confirm. | Xác nhận. |
| Cancel and confirm separately | Cancel my table. Then say yes. | Hủy bàn giúp mình. Sau đó nói xác nhận. |

Try interrupting the name question with “Đổi sang 7h” (“Move it to seven”) or the phone question with “Make that six guests tomorrow at eight.” Listen for the revised details and the next missing field. If you ask to change the time without giving a new one, Ly Ly asks for it and then resumes the booking.

Try asking about a specific dish and then simply saying yes to the invitation to book. Ask to check availability without giving a date or time: Ly Ly asks for both, checks actual occupancy and, if the requested slot is full, offers up to three nearby verified alternatives (subject to a final capacity check). A later-call readback requires the same code and contact number, but does not edit the reservation.

If a caller asks an unrelated question, Ly Ly briefly sets a boundary and returns to the missing detail or repeats the pending readback. Unclear speech and weak confirmations such as “dạ”, “vâng” or “okay” do not commit an action. Three consecutive off-topic or inappropriate requests end the call after a polite warning; a relevant request resets that counter. The demo can describe its vegetarian dishes, but it cannot verify allergies, a real address, high chairs, special arrangements or a real employee transfer. It says so rather than inventing information.

After a successful booking or edit, Ly Ly reads the code and offers further help. Try declining, asking another question or thanking Ly Ly while requesting a change. Gemini interprets the reply in context. If you stay silent for 10 seconds after playback, Ly Ly checks in once. After another 10 seconds of silence following the reminder, Ly Ly says goodbye and disconnects. If playback events are unavailable, backup timers allow additional time for speech.

Start in either column and switch at any step. Listen for the party size, date, time, name and phone number before confirming. The six-digit code stays the same after an edit. On a later call, provide the code and the matching contact number to look up, change or cancel a confirmed reservation, including after a new deployment.

## Demo restaurant

Open daily from 11 AM to 10 PM, Vietnam time (UTC+7). Each reservation takes one hour and starts on the hour. The server rejects past times, invalid dates, closed slots and parties that exceed the seats left. It checks availability again at confirmation.

| Seating starts | Seats per start time |
| --- | ---: |
| 11 AM through 1 PM | 12 |
| 2 PM through 5 PM | 8 |
| 6 PM through 9 PM | 16 |

All prices are fictional and in euros. Ask for more to hear the next three dishes.

| Dish | English | Price |
| --- | --- | ---: |
| Gỏi cuốn | Fresh spring rolls | €6 |
| Phở bò | Beef pho | €12 |
| Bún chả | Grilled pork with rice noodles | €13 |
| Chả giò | Crispy spring rolls | €7 |
| Cơm gà | Chicken rice | €11 |
| Bánh xèo | Vietnamese crispy pancake | €10 |
| Phở chay | Vegetarian pho | €10 |
| Đậu hũ sả | Lemongrass tofu | €9 |
| Chè dừa | Coconut pudding | €5 |

## How it works

This project reuses the MIT-licensed [Call Ly Ly voice transport](https://github.com/deviouslove-ship-it/ly-ly-twilio-hackathon/tree/1f5e815466c94eba3477b4720d77ebfffad982eb). The new Track 1 workflow adds a restaurant menu, structured request extraction, a per-call booking draft, capacity checks, explicit approval and reservation changes.

- Twilio Programmable Voice connects a signed webhook to Conversation Relay. Deepgram Nova-3 stays in multilingual mode. The transcript and STT language tag provide an initial language hint. For free speech, Gemini identifies the language of the latest utterance before the server chooses the Google TTS voice. Standalone digits and names keep the current voice.
- Gemini streams a structured interpretation of each free-form request. It receives the current party size, date, time and flags indicating whether a name and phone are present. The server applies only the fields the caller supplied or corrected, rechecks availability and asks for missing information. Numeric replies and explicit confirmations can be handled locally.
- The server generates all spoken replies from validated fields and the restaurant data. An interrupted extraction carries the unfinished request into the next turn. An interrupted readback keeps the draft editable.
- Neon PostgreSQL shares confirmed bookings across calls and Vercel instances. A transaction locks the target slot before rechecking capacity. Changes and cancellations require the same revision that was read back, so an outdated confirmation cannot overwrite a newer one.
- Each call keeps its own unfinished draft in memory. Only the confirmed date, time, party size, demo name, contact number, reference code and revision reach the database. Cancellation deletes the reservation. A subsequent save removes records for prior dates in Vietnam. No audio or transcript is stored by the app. Twilio, Deepgram and Google process call data. Use fictional details only.

## Run locally

Use Node.js 22 or later. Node 24 is recommended.

```sh
npm ci
npm test
```

Copy `.env.example` to `.env` and fill in the settings listed in [DEPLOY-VERCEL.md](DEPLOY-VERCEL.md). Use a public HTTPS tunnel that forwards WebSocket upgrades to the local port, and set `PUBLIC_BASE_URL` to its origin. Never commit credentials.

Use a dedicated Neon development database for `DATABASE_URL`. Initialize it before the first run. The optional `npm run test:db` command exercises real concurrent writes and cleans up its own demo reservations.

```sh
npm run db:setup
npm start
```

The standalone listener defaults to port 3000. Check `GET /healthz`. Only a dedicated test number should send `POST /twilio/voice` to this host. The standalone relay uses `/twilio/relay`. The Vercel deployment uses [different paths under /api](DEPLOY-VERCEL.md).

Vietnamese replies use the receptionist's first-person “em” and a polite “dạ”; it always addresses callers as “quý khách”, without inferring gender or honorific from audio. Common exact menu/price/hours requests and a single party-size answer bypass Gemini. Compound requests still go through structured interpretation. For a slow response, an interruptible neutral acknowledgment is emitted after 1.3 seconds from the final transcript; it never confirms a booking or claims the answer is ready. The default recognition profile uses ConversationRelay Turn Detection with 500 ms minimum silence and 1500 ms uncertainty fallback; only finalized prompts are processed. The actual elapsed time depends on caller audio and recognition. Disable via STT_TURN_DETECTION=false only if a provider issue requires rollback. A contact-only turn may reuse the just-checked capacity for up to 12 seconds; changing time, date or party forces a fresh check, and every confirmation still rechecks capacity transactionally. Timing-only events distinguish speech, acknowledgment and completed reply; physical call latency depends on STT, network, Gemini, the database and TTS.

The defaults are three minutes per call, 18 caller turns, three concurrent calls per instance and nine seconds per model request. Local tests simulate providers and exercise signed HTTP and WebSocket traffic, including language switching, off-topic turns, ambiguous consent, alternative slots and read-only lookup. They cannot verify live audio, model interpretation or carrier reachability.

## License

[MIT](LICENSE)

Recognition/voice profile: Google Chirp3-HD Kore for Vietnamese and English; separate from the Deepgram recognition model. Set TTS_VOICE_PROFILE=legacy only to roll back.
