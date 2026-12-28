#!/bin/bash
# Petros Call — one-click iPhone installer for macOS.
# Downloads the app (IPA) and the official iloader (SideStore installer),
# installs iloader and opens it with the IPA ready to sign with a free Apple ID.
set -u

BASE="https://aipetros.xyz/petros-call"
IPA_URL="$BASE/petros-call.ipa"
ILOADER_URL="https://github.com/nab138/iloader/releases/latest/download/iloader-darwin-universal.dmg"
WORK="$HOME/Downloads/PetrosCall"
IPA="$WORK/PetrosCall.ipa"

echo ""
echo "== Petros Call — iPhone installer (macOS) =="
mkdir -p "$WORK"

echo "1/4 Downloading Petros Call (IPA)…"
if ! curl -fL --progress-bar "$IPA_URL" -o "$IPA"; then
  echo "Could not download the IPA from $IPA_URL"
  read -r -p "Press Enter to close…" _
  exit 1
fi

echo "2/4 Downloading iloader (official side-loading app for Mac, Windows and Linux)…"
DMG="$WORK/iloader.dmg"
if ! curl -fL --progress-bar "$ILOADER_URL" -o "$DMG"; then
  echo "Could not download iloader. You can get it from https://iloader.app"
  open -R "$IPA" 2>/dev/null
  read -r -p "Press Enter to close…" _
  exit 1
fi

echo "3/4 Installing iloader…"
MOUNT=$(hdiutil attach "$DMG" -nobrowse -readonly 2>/dev/null | awk 'END {print $NF}')
APP_SRC=""
if [ -n "$MOUNT" ] && [ -d "$MOUNT" ]; then
  APP_SRC=$(find "$MOUNT" -maxdepth 2 -name 'iloader*.app' -print -quit 2>/dev/null)
fi
DEST="$HOME/Applications"
mkdir -p "$DEST"
APP_NAME="iloader.app"
if [ -n "$APP_SRC" ]; then
  APP_NAME=$(basename "$APP_SRC")
  rm -rf "$DEST/$APP_NAME"
  cp -R "$APP_SRC" "$DEST/"
  xattr -dr com.apple.quarantine "$DEST/$APP_NAME" 2>/dev/null
fi
[ -n "$MOUNT" ] && [ -d "$MOUNT" ] && hdiutil detach "$MOUNT" -quiet 2>/dev/null

echo "4/4 Opening iloader…"
if [ -d "$DEST/$APP_NAME" ]; then
  open "$DEST/$APP_NAME"
else
  echo "iloader was installed in your Applications folder — open it from there."
fi
open -R "$IPA" 2>/dev/null

cat <<'TXT'

Now finish on the iPhone side (Apple requires you to sign in yourself):
  1. Connect the iPhone with a USB cable and tap "Trust" on the phone.
  2. In iloader: sign in with your Apple ID (a free account works) and enter the 2FA code.
  3. Choose "Import IPA" (or "Install IPA") and select:
        ~/Downloads/PetrosCall/PetrosCall.ipa
     Tip: you can also install SideStore first in iloader, then install PetrosCall from SideStore on the phone.
  4. On the iPhone: Settings → General → VPN & Device Management → trust your Apple ID developer profile.
     If asked, enable Settings → Privacy & Security → Developer Mode.
  5. Open Petros Call, set the server to https://aipetros.xyz/petros-call/ and enter the 6-digit pair code.

A free Apple ID signs apps for 7 days. With SideStore and its LocalDevVPN on, it refreshes Petros Call
on the phone automatically before it expires.
TXT
read -r -p "Press Enter to close…" _
