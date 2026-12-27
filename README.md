# Petros Call

Relay — an iOS-style phone & SMS workspace (the original `Ai-petros-call` UI) backed by a
small Node server that turns it into a working SMS bridge: an Android phone sends and
receives real SMS through the SMS Gateway for Android API, and the web app shows every
message live, with APNs push available for a native iOS client.

Served at <https://aipetros.xyz/petros-call>.

```
Android phone (SMS Gateway for Android)
  │  inbound SMS → POST /api/inbox (webhook)
  ▼
Petros Call server (node:http, JSON store, SSE, APNs)
  │  HTTPS
  ▼
Relay web app  ←→  /api/send → SMS Gateway → real SMS from the Android SIM
```

## Layout

```
src/            React + Tailwind Relay UI (unchanged design)
  api.ts        client for the server API (fetch + SSE)
  App.tsx       threads come from the server, calls/contacts stay local
server/
  index.mjs     entry point
  app.mjs       HTTP routes, static files, SSE broadcast, base path mounting
  store.mjs     JSON file store (threads, messages, push devices)
  gateway.mjs   SMS Gateway for Android send API + webhook normalisation
  apns.mjs      APNs provider (ES256 JWT over HTTP/2, no dependencies)
  app.test.mjs  end-to-end server tests
  apns.test.mjs APNs unit tests
tests/
  ui-smoke.mjs  Playwright smoke test of the built UI
Dockerfile      single container: build the UI, run the server
docs/SETUP.md   Persian setup guide
docs/ANDROID.md Persian Android phone guide
```

## Running

```bash
npm install
npm run build
npm start                 # http://localhost:8080
BASE_PATH=/petros-call npm start
```

Without `SMS_GATEWAY_URL` the server runs in **demo mode**: the seeded conversations load,
sending a message stores it, and a scripted reply arrives after ~1.8 s. Set the gateway
variables from `.env.example` to send real SMS.

## HTTP API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | service status, gateway and APNs state |
| GET | `/api/state` | all threads + gateway mode |
| GET | `/api/events` | Server-Sent Events stream (`state` events) |
| POST | `/api/send` | `{threadId, text, attachment?}` → store, send via gateway |
| POST | `/api/inbox` | SMS Gateway webhook (`event: "sms:received"`) or flat `{from, text}` |
| POST | `/api/threads` | `{id?, name, phone, contactId?}` open or create a thread |
| POST | `/api/threads/:id/read` · `/pin` | clear unread · toggle pin |
| DELETE | `/api/threads/:id` | delete a thread |
| POST | `/api/devices` | `{token, platform, sandbox?}` register an APNs device token |

`POST /api/inbox` is protected when `WEBHOOK_SECRET` is set: send it as the `x-petros-secret`
header or sign the raw body (HMAC-SHA256) into `X-Signature`.

## Tests

```bash
npm test          # server + APNs + phone logic (node --test)
node tests/ui-smoke.mjs   # needs Playwright (`npm install --no-save playwright`)
```

Both run in GitHub Actions (`.github/workflows/ci.yml`): unit/server tests, production
build, a curl smoke test of the built server and a Chromium smoke test of the UI that sends
a message, injects an inbound SMS webhook and stores screenshots.

## Configuration

See [.env.example](.env.example). Secrets live only in the environment: nothing is committed.
