# PetrosCall — iOS app (SwiftUI)

Native client for the Petros Call server. It shows the same conversations as the web app,
receives APNs alerts and answers them from the notification.

## Create the Xcode project

1. Xcode → **File → New → Project → iOS → App**, product name `PetrosCall`.
2. Interface **SwiftUI**, language **Swift**, minimum iOS 17.
3. Bundle identifier: `app.petros.call` (must match `APNS_BUNDLE_ID` on the server).
4. Delete the generated `ContentView.swift` and `PetrosCallApp.swift`, then drag the five
   files next to this README into the project:
   `PetrosCallApp.swift`, `Models.swift`, `APIClient.swift`, `StateStore.swift`, `ContentView.swift`.
5. Signing & Capabilities:
   - **Push Notifications**
   - **Background Modes** → *Remote notifications*
6. `Info.plist`: keep `UIBackgroundModes` = `remote-notification`.
7. Build and run on a real iPhone (the simulator does not register with APNs).

## Server side

- Set the APNs key on the server (`APNS_KEY_P8`, `APNS_KEY_ID`, `APNS_TEAM_ID`,
  `APNS_BUNDLE_ID`, `APNS_ENV=production`).
- In the app, open **Settings** and set the server address (default
  `https://aipetros.xyz/petros-call/`).
- Turn **Native notifications** on; the app registers its device token with
  `POST /api/devices`.
- Incoming SMS → server → APNs alert with title = contact name, body = message text and
  `threadId` in the payload. Reply from the notification → `POST /api/send` → Android gateway.

The app also polls `/api/state` every 2 seconds, so it keeps working even when APNs is not
configured.
