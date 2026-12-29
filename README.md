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

- **Phone-generated pairing code.** The Android app creates its own random device secret
  and shows a 6-digit code derived from it that changes every 60 seconds
  (`HMAC-SHA256(secret, "petros-pair:" + minute) % 1e6`, see `server/pairing.mjs` and
  `Pairing.kt`). The phone registers its id and secret with `POST /api/pair/register`;
  the web app sends the code to `POST /api/pair` and receives a session token for that
  phone. Every API call then needs `Authorization: Bearer <session>` (or the `petros_token`
  cookie, or `?token=<session>` for the event stream). A paired web app only sees the
  conversations and calls of its own phone; `PAIR_CODE` still works as a master code for
  scripts. Wrong guesses are counted per client and blocked (`AUTH_FAIL_LIMIT`, default 20
  in `AUTH_FAIL_WINDOW_SEC`, default 300 s).
- **Webhook signature.** The phone signs every event with its own secret:
  `X-Signature = hex(HMAC-SHA256(deviceSecret, rawBody + X-Timestamp))`, with `X-Timestamp`
  no older than `WEBHOOK_MAX_AGE_SEC` (default 300 s). The `x-petros-secret` header with
  the same secret is accepted as well; the older shared `WEBHOOK_SECRET` still works when
  a device has no secret.
- **Demo purge.** Seeded demo threads are marked internally and removed once the gateway
  is connected; a paired session only ever sees its own phone's inbox.

## Transports (Web · WiFi · Bluetooth)

The page can reach the phone over three paths and picks the best one automatically:

| Transport | Where it runs | What it carries |
|---|---|---|
| **Web** | the cloud server (`https://aipetros.xyz/petros-call/`) | anything, from anywhere |
| **WiFi** | the Android phone's own local server (`http://<phone-ip>:8090`) | real SMS, calls, contacts and call audio, no internet needed |
| **Bluetooth** | the same local server over the phone's Bluetooth tethering network (`http://192.168.44.x:8090`) | the same, when there is no shared WiFi |

The phone registers its `localUrls` (WiFi + Bluetooth) and `bluetoothUrls` with
`POST /api/pair/register`; the server exposes them on `state.device`. The web app shows a
small **connection chip** with a lock (`src/components/TransportChip.tsx`) that names the
active transport (`Connection transport: Web|WiFi|Bluetooth`) and opens a menu to switch
or pin one. Without a pin the order is Web → WiFi → Bluetooth → Web: when the loaded page
stops answering for a few seconds it navigates to the next reachable transport
(`src/utils/transport.ts`, `App.tsx`). Switching to a local page passes the cloud address
and pin in the query string (`?cloud=…&pin=…`) because storage is per origin, and the
local page stores them before stripping them from the address bar.

The local server also exposes the phone's live call (`state.activeCall`), so the web
phone rings on an incoming call, and `POST /api/call/action {action: answer|end}` answers
or ends the call on the SIM.

## SIM selection and call audio check

- **Pick the line per conversation.** The Android app publishes its SIM cards in
  `state.device.sims` (`id`, `slot`, `name`, `number`). The web composer shows a Line picker
  when the phone has more than one SIM; choosing one calls `POST /api/threads/:id/sim` and is
  remembered on the thread, so later texts (`/api/send`) and calls (`/api/call`) carry the same
  `sim` in the queued command. Android sends SMS through `SmsManager` for that subscription
  and dials with that SIM's `PhoneAccountHandle`.
- **Check call audio on the phone.** The Android app has a "Call audio check" button that
  plays a 440 Hz tone through the speaker and records it with the microphone, then reports
  `callaudio:report` (`{model, android, result: pass|weak|fail, rms}`). Results appear in
  `state.audioChecks` (latest per model) and in the web pairing sheet under "Call audio check",
  so a phone model where call audio fails is visible before relying on it.
- **End-to-end encryption.** The Android app generates an ECDH P-256 key pair and publishes
  its public key on register (`e2eKey`). The web client generates its own key pair, shares its
  public key when pairing (`/api/pair {publicKey}`, or by scanning the pairing QR code on the
  phone), derives an AES-256-GCM key (SHA-256 of the ECDH secret) and shows the same key
  fingerprint as the phone's setup screen. Message bodies, call numbers, call commands and
  live audio frames travel sealed (`e1.<iv>.<ciphertext>`, or `0xE1 || iv || ciphertext` for
  audio); once both keys exist the relay rejects plaintext `/api/send`, `/api/call` and inbox
  events and stores only the sealed text. A wrong key cannot decrypt on either side and is
  reported instead of showing garbage.
- **iPhone lock-screen calls (CallKit).** An incoming call pushes a PushKit VoIP notification
  through the cloud server (`POST /api/voip/register` stores the iPhone's token; VoIP pushes
  need the `APNS_*` provider key configured on the server). The iPhone app reports it to
  CallKit, answers/ends/mutes through the Relay web view, and keeps call audio alive in the
  background (`audio` + `voip` background modes).
- **Built-in call-audio helper (Wireless Debugging, no extra app).** Ordinary apps cannot read
  or inject real SIM call audio on Android 10+. The Android app pairs with the phone's own
  Wireless debugging (ADB) by itself: the setup screen guides you to enable Developer options →
  Wireless debugging, tap "Pair device with pairing code", and type the 6-digit code. Using
  LibADB inside the app, it discovers the pairing/connect services over mDNS, pairs and opens a
  shell stream to its own `adbd` — no computer and no separate helper app. It then starts its
  `HelperMain` class as the shell user (which holds `CAPTURE_AUDIO_OUTPUT`) through
  `app_process` and the installed APK; the helper records the call's downlink
  (`VOICE_DOWNLINK`) and uplink (`VOICE_UPLINK`) and plays the other phone's voice into the
  call, over the cloud relay or the local server (`/api/audio/helper`). Pairing can use the
  exact IP/port shown in Android's pairing popup (the most reliable path; mDNS auto-find is
  only a convenience), and connecting can use the IP/port shown at the top of the Wireless
  debugging screen. Custom Conscrypt is bundled so TLS 1.3 works on every OEM build. Phones
  without the helper keep the in-app microphone/speaker bridge. The helper is rebound
  automatically on boot, network changes and after Wireless debugging is re-enabled.
  - **Pair from the second phone's web app.** The Android setup screen's single "Connect
    audio helper" button opens Wireless debugging. The user taps "Pair device with pairing
    code" and keeps that popup open; on the second phone the web app's Phone pairing sheet
    has a small box where the 6-digit code and port from the popup are typed (e.g.
    `123456 37291`, or the popup's `192.168.1.5:37291` line). The web app sends this to the
    Android app over the cloud relay (queued as an `adb-pair` command the phone polls) or
    straight over the phone's local WiFi address (local API route `POST /api/adb/pair`),
    and the phone pairs with its own adbd through LibADB while the popup is still open and
    starts the helper. The result is shown in the web app and on the app's status line. If
    pairing succeeds but the connect port is not advertised over mDNS, entering the "IP
    address & Port" shown at the top of Wireless debugging in the same box connects
    directly. No notification, no computer and no extra app.
- **Call forwarding in both directions.** The Android app reports every call as it happens
  (`call:incoming`, `call:outgoing`, `call:answered`, `call:ended`) through both the
  `PHONE_STATE` broadcast and Android 12+'s `TelephonyCallback`, so OEM builds that restrict
  the broadcast still deliver call state. Calls placed from the phone's own dialer, calls
  answered on the phone, and calls missed are all tracked, with a stale-call guard so a call
  left behind by a killed process never swallows the next one. Calls started in the web app
  are queued as commands for the phone and their failure reason is shown; the web app rings
  for an incoming call, closes the ringing screen when the phone answers, and opens the live
  call overlay (with its audio) for a call answered or placed on the phone itself. When the
  shell helper is bound it takes over the call audio; the in-app microphone/speaker bridge
  runs as a fallback until it connects.
- **iPhone call audio (WKWebView).** The iPhone app grants the web view's microphone
  capture through its WKUIDelegate and activates its `AVAudioSession` (`playAndRecord`,
  `voiceChat`, speaker) whenever a call starts in the Relay page as well as for CallKit
  calls, so both directions of call audio work inside the app. Calls answered from the
  CallKit screen, calls started in the web UI and calls placed on the Android phone all
  use the same live audio relay. Ringing while the app is in the foreground comes from the
  call events; waking the app for a locked-screen CallKit call needs the server's APNs key
  (`APNS_KEY_P8`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID`).
- **Call-audio check.** Alongside the quick speaker/microphone loopback, the Android setup can
  place a real test call (number entered there), wait for it to be answered and let the helper
  measure both directions for a few seconds: `pass`, `one-way` (with which side was missing) or
  `fail`. The result is stored per phone model on the server and in the pairing sheet; the web
  app warns before a call when the current model is known to be one-way or failed.
- **Bluetooth LE direct link.** The Android app advertises a GATT service (`7f2b1e60-…9e00`)
  carrying its device id and a derived pairing token. The iPhone app scans and connects with
  CoreBluetooth, routes the Relay web app's `api/…` requests and state polling over GATT, and
  bridges sealed call-audio frames in both directions; the cloud relay is only used while the
  phones are apart. Both apps show the link state (Android setup, iPhone settings).

## HTTP API

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/health` | none | service status, gateway and APNs state (no message counts) |
| GET | `/api/state` | token | all threads, calls, contacts, SIM cards, call-audio checks and gateway mode |
| GET | `/api/events` | token | Server-Sent Events stream (`state` events) |
| POST | `/api/send` | token | `{threadId, text, attachment?, sim?}` → store and deliver: through `/3rdparty/v1/messages` when the HTTP gateway is set, otherwise queued for the paired Android phone, which sends the SMS on its own SIM (the SIM chosen for the conversation when `sim` is omitted) |
| POST | `/api/call` | token | `{phone, sim?}` → queue a dial command for the paired Android phone (it places the call on that SIM and reports it as an outgoing call) |
| POST | `/api/call/action` | token | `{action: "answer" \| "end", phone?}` → queue an answer/end command for the paired phone |
| POST | `/api/commands/poll` | signature | the Android app collects its queued SMS/call commands (with the `sim` to use) |
| POST | `/api/commands/ack` | signature | the Android app reports a command's result; an SMS message becomes `Server-Routed` or `Failed` |
| GET | `/api/apk` | none | the latest Android APK (`petros-call.apk`, published to the server on deploy) |
| POST | `/api/pair/register` | none | `{deviceId, secret, name?, hardwareId?, localUrls?, bluetoothUrls?, sims?, model?}` — the Android app registers itself; a reinstalled phone with the same `hardwareId` takes over its old device's threads, calls, sessions and queued commands |
| POST | `/api/pair` | none | `{code}` — the 6-digit code shown on the phone → `{token, deviceId, name}` |
| POST | `/api/inbox` | signature | SMS Gateway webhook (`event: "sms:received"`), the Petros Call Android app's `call:incoming` / `call:ended` events, its history uploads (`sms:import`, `call:import`, `contacts:import`), its call audio check (`callaudio:report`), or a flat `{from, text}` |
| POST | `/api/threads` | token | `{id?, name, phone, contactId?}` open or create a thread |
| POST | `/api/threads/:id/read` · `/pin` · `/sim` | token | clear unread · toggle pin · set the conversation's SIM (`{sim}`) |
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
