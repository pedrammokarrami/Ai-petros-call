@echo off
setlocal
title Petros Call - iPhone installer (Windows)
set "BASE=https://aipetros.xyz/petros-call"
set "IPAURL=%BASE%/petros-call.ipa"
set "ILOADERURL=https://github.com/nab138/iloader/releases/latest/download/iloader-windows-x64.exe"
set "WORK=%USERPROFILE%\Downloads\PetrosCall"
if not exist "%WORK%" mkdir "%WORK%"
set "IPA=%WORK%\PetrosCall.ipa"

echo.
echo == Petros Call - iPhone installer (Windows) ==

echo 1/5 Downloading Petros Call (IPA)...
curl.exe -fL --progress-bar "%IPAURL%" -o "%IPA%"
if errorlevel 1 (
  echo Could not download the IPA from %IPAURL%
  pause
  exit /b 1
)

echo 2/5 Checking iTunes / Apple Mobile Device Support...
if not exist "%ProgramFiles%\Common Files\Apple\Mobile Device Support" (
  if not exist "%ProgramFiles(x86)%\Common Files\Apple\Mobile Device Support" (
    echo iTunes is needed on Windows so the iPhone can be reached over USB.
    echo Opening the Apple download page - install iTunes, then run this file again.
    start "" "https://www.apple.com/itunes/download/win64"
    pause
    exit /b 1
  )
)

echo 3/5 Downloading iloader (official side-loading app)...
curl.exe -fL --progress-bar "%ILOADERURL%" -o "%WORK%\iloader-setup.exe"
if errorlevel 1 (
  echo Could not download iloader. Get it from https://iloader.app
  explorer /select,"%IPA%"
  pause
  exit /b 1
)

echo 4/5 Installing iloader...
start /wait "" "%WORK%\iloader-setup.exe"

echo 5/5 Opening iloader...
set "ILOADER="
for %%P in (
  "%LOCALAPPDATA%\iloader\iloader.exe"
  "%LOCALAPPDATA%\Programs\iloader\iloader.exe"
  "%ProgramFiles%\iloader\iloader.exe"
  "%ProgramFiles%\iloader\Petros\iloader.exe"
) do if exist %%P set "ILOADER=%%~P"
if defined ILOADER (
  start "" "%ILOADER%"
) else (
  echo Could not find iloader automatically - open "iloader" from the Start menu.
)
explorer /select,"%IPA%"

echo.
echo Now finish on the iPhone side (Apple requires you to sign in yourself):
echo   1. Connect the iPhone with a USB cable and tap "Trust" on the phone.
echo   2. In iloader: sign in with a free Apple ID and enter the 2FA code.
echo   3. Choose "Import IPA" / "Install IPA" and pick:
echo        %IPA%
echo      You can also install SideStore first, then install PetrosCall from SideStore on the phone.
echo   4. On the iPhone: Settings - General - VPN ^& Device Management - trust your developer profile.
echo      If asked, enable Settings - Privacy ^& Security - Developer Mode.
echo   5. Open Petros Call, set the server to https://aipetros.xyz/petros-call/ and enter the pair code.
echo.
echo A free Apple ID signs apps for 7 days; SideStore with LocalDevVPN refreshes it automatically.
pause
