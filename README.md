# Petros Call

Relay — an iOS-style phone & SMS workspace (the original `Ai-petros-call` UI) backed by a
small Node server that turns it into a working SMS bridge: an Android phone sends and
receives real SMS through the SMS Gateway for Android API, and the web app shows every
message live, with APNs push available for a native iOS client.

Served at <https://aipetros.xyz/petros-call>.

```
Android phone (SMS Gateway for Android)
  │  inbound SMS → POST /api/inbox (webhook signed with X-Signature + X-Timestamp)
  ▼
Petros Call server (node:http, JSON store, SSE, APNs)
  │  HTTPS
  ▼
Relay web app  ←→  /api/send → POST /3rdparty/v1/messages → real SMS from the Android SIM
```

## Layout

```
src/            React + Tailwind Relay UI (unchanged design, plus the unlock screen)
  api.ts        client for the server API (fetch + SSE, access token, 401 handling)
  App.tsx       threads come from the server, calls/contacts stay local
  components/UnlockScreen.tsx  liquid-glass lock screen shown when the token is required
server/
  index.mjs     entry point
  app.mjs       HTTP routes, token auth, webhook signature, static files, SSE, base path
  store.mjs     JSON file store (threads, messages, push devices, demo purge)
  gateway.mjs   SMS Gateway send API, webhook normalisation and signature verification
  apns.mjs      APNs provider (ES256 JWT over HTTP/2, no dependencies)
  app.test.mjs  end-to-end server tests
  apns.test.mjs APNs unit tests
tests/
  ui-smoke.mjs  Playwright smoke test of the built UI
android/        Petros Call Android app (Kotlin + Jetpack Compose): receives SMS and
                incoming calls and posts them to the server; the APK is built by GitHub
                Actions and served at https://aipetros.xyz/petros-call/petros-call.apk
Dockerfile      single container: build the UI, run the server
docs/SETUP.md   Persian setup guide
docs/ANDROID.md Persian Android phone guide
ios/            SwiftUI client sources (not compiled in this repo's CI)
```

## Running

```bash
npm install
npm run build
npm start                 # http://localhost:8080
BASE_PATH=/petros-call npm start
```

Without `SMS_GATEWAY_URL` the server runs in **demo mode**: the seeded conversations load,
sending a message stores it, and a scripted reply arrives after ~1.8 s. Once a gateway is
configured the seeded demo conversations are removed on the next start so the inbox only
holds real messages. Set the gateway variables from `.env.example` to send real SMS.

## Security

- **6-digit pair code.** `PAIR_CODE` is one random number (for example `482913`) that pairs
  the web app and the phone. It unlocks every `/api/*` call except `/api/health`,
  `/api/apk` and `/api/inbox`: clients send `Authorization: Bearer <code>`,
  `X-Petros-Code`, the `petros_token` cookie, or `?code=<code>` (links and the event stream).
  The web app shows the unlock screen asking for the 6 digits; `…/petros-call/?code=482913`
  opens straight into the app. Because six digits can be guessed, failed attempts are counted
  per client and blocked (`AUTH_FAIL_LIMIT`, default 20 in `AUTH_FAIL_WINDOW_SEC`, default 300 s).
- **Webhook signature.** The Android app signs every event with the same pair code:
  `X-Signature = hex(HMAC-SHA256(code, rawBody + X-Timestamp))`, with `X-Timestamp` no older
  than `WEBHOOK_MAX_AGE_SEC` (default 300 s). The `x-petros-secret` header with the same
  value is accepted for SmsForwarder or curl. The older `API_TOKEN` / `WEBHOOK_SECRET`
  variables still work when `PAIR_CODE` is empty.
- **Demo purge.** Seeded demo threads are marked internally and removed once the gateway
  is connected.

## HTTP API

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/health` | none | service status, gateway and APNs state (no message counts) |
| GET | `/api/state` | token | all threads + gateway mode |
| GET | `/api/events` | token | Server-Sent Events stream (`state` events) |
| POST | `/api/send` | token | `{threadId, text, attachment?}` → store, send via `/3rdparty/v1/messages`; failures come back as `sendError` and status `Failed` |
| GET | `/api/apk` | none | the latest Android APK (`petros-call.apk`, published to the server on deploy) |
| POST | `/api/inbox` | signature | SMS Gateway webhook (`event: "sms:received"`), the Petros Call Android app's `call:incoming` / `call:ended` events, or a flat `{from, text}` |
| POST | `/api/threads` | token | `{id?, name, phone, contactId?}` open or create a thread |
| POST | `/api/threads/:id/read` · `/pin` | token | clear unread · toggle pin |
| DELETE | `/api/threads/:id` | token | delete a thread |
| DELETE | `/api/calls/:id` | token | delete a reported call |
| POST | `/api/devices` | token | `{token, platform, sandbox?}` register an APNs device token |

## Tests

```bash
npm test                  # server + APNs + phone logic (node --test)
node tests/ui-smoke.mjs   # needs Playwright (`npm install --no-save playwright`)
```

Both run in GitHub Actions (`.github/workflows/ci.yml`): unit/server tests, production
build, a curl smoke test of the built server, a Chromium smoke test of the UI and a Docker
image build with a container smoke test.

## Configuration

See [.env.example](.env.example). Secrets live only in the environment: nothing is committed.
