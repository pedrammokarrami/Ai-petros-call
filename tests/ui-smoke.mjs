// Browser smoke test for the built Relay UI (run in CI with Playwright).
// Usage: npm run build && node tests/ui-smoke.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { pairCode } from '../server/pairing.mjs';

const port = Number(process.env.SMOKE_PORT || 8199);
const base = `http://127.0.0.1:${port}`;
const shotsDir = path.resolve('tests/screenshots');
fs.mkdirSync(shotsDir, { recursive: true });

function startServer(serverPort, extraEnv = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'petros-call-ui-'));
  const child = spawn(process.execPath, ['server/index.mjs'], {
    env: {
      ...process.env,
      PORT: String(serverPort),
      DATA_DIR: dataDir,
      TZ_NAME: 'UTC',
      HOST: '127.0.0.1',
      ...extraEnv,
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  return child;
}

async function waitForHealth(target) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${target}/api/health`);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`server ${target} did not start in time`);
}

const server = startServer(port);
const lockedServer = startServer(port + 1, { PAIR_CODE: '123456' });
let browser;
try {
  await waitForHealth(base);
  await waitForHealth(`http://127.0.0.1:${port + 1}`);
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });

  await page.goto(base, { waitUntil: 'networkidle' });
  await page.getByText('Relay').first().waitFor({ timeout: 15000 });

  // The connection transport chip is visible and opens its menu.
  const transportChip = page.locator('button[aria-label^="Connection transport:"]:visible').first();
  await transportChip.waitFor({ timeout: 10000 });
  await transportChip.click();
  const transportMenu = page.getByRole('dialog', { name: 'Connection transport' });
  await transportMenu.waitFor({ timeout: 10000 });
  await page.keyboard.press('Escape');
  await transportMenu.waitFor({ state: 'detached', timeout: 10000 });

  // The web app is installable as a home-screen app without any developer account.
  const manifestRes = await fetch(`${base}/manifest.webmanifest`);
  assert.equal(manifestRes.status, 200);
  assert.match(manifestRes.headers.get('content-type') || '', /manifest\+json/);
  const manifest = await manifestRes.json();
  assert.equal(manifest.name, 'Petros Call');
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.start_url);
  assert.equal((await fetch(`${base}/sw.js`)).status, 200, 'the service worker is served');

  // The APK download button is part of the page.
  const apkLink = page.getByRole('link', { name: /Download Android/i }).first();
  await apkLink.waitFor({ timeout: 10000 });
  assert.match(await apkLink.getAttribute('href'), /api\/apk$/);

  // Messages tab shows the seeded conversations from the server.
  await page.getByRole('button', { name: /Messages/ }).first().click();
  await page.getByText('Elena Rostova').first().waitFor({ timeout: 10000 });
  await page.screenshot({ path: path.join(shotsDir, 'desktop-messages.png') });

  // Sending goes through POST /api/send and lands in the thread.
  const composer = page.getByLabel('Message text');
  await composer.fill('UI smoke reply');
  await page.getByLabel('Send message').click();
  await page.getByText('UI smoke reply').waitFor({ timeout: 10000 });
  await page.getByText('Server-Routed').first().waitFor({ timeout: 10000 });

  // An inbound SMS webhook shows up without a reload (SSE / polling).
  const inbound = await fetch(`${base}/api/inbox`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      event: 'sms:received',
      payload: { messageId: 'ui-1', sender: '+15551234567', message: 'Inbound from gateway' },
    }),
  });
  assert.equal(inbound.status, 200);
  await page.getByText('Inbound from gateway').first().waitFor({ timeout: 10000 });
  await page.screenshot({ path: path.join(shotsDir, 'desktop-inbound.png') });

  // Contacts come from the paired phone's address book, not from hardcoded data.
  const contactsImport = await fetch(`${base}/api/inbox`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      event: 'contacts:import',
      deviceId: 'open',
      payload: { contacts: [{ name: 'Smoke Contact', phone: '+15557654321' }] },
    }),
  });
  assert.equal(contactsImport.status, 200);
  await page.getByRole('button', { name: /Contacts/ }).first().click();
  await page.getByText('Smoke Contact').first().waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: /Messages/ }).first().click();

  // The layout stays inside the viewport at every screen size.
  for (const [width, height] of [
    [320, 568],
    [360, 640],
    [390, 844],
    [430, 932],
    [768, 1024],
    [1024, 768],
    [1280, 800],
    [1440, 900],
    [1920, 1080],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(120);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    assert.ok(overflow <= 1, `horizontal overflow ${overflow}px at ${width}x${height}`);
    await page.screenshot({ path: path.join(shotsDir, `layout-${width}x${height}.png`) });
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // Phone layout keeps the floating tab bar and opens the conversation.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /Messages/ }).first().click();
  await page.getByText('Claire Dubois').first().waitFor({ timeout: 10000 });
  await page.screenshot({ path: path.join(shotsDir, 'phone-messages.png') });

  // Paired server: a registered phone shows a rotating 6-digit code; typing it unlocks
  // the web app and only that phone's messages and calls appear.
  const lockedBase = `http://127.0.0.1:${port + 1}`;
  const deviceSecret = 'smoke-device-secret-0123456789';
  const deviceId = 'android-smoke01';
  const registered = await fetch(`${lockedBase}/api/pair/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      deviceId,
      secret: deviceSecret,
      name: 'Smoke phone',
      localUrls: ['http://192.168.1.20:8090', 'http://192.168.44.1:8090'],
      bluetoothUrls: ['http://192.168.44.1:8090'],
    }),
  });
  assert.equal(registered.status, 200);

  const lockedPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  lockedPage.on('pageerror', (err) => errors.push(err.message));
  await lockedPage.goto(`${lockedBase}/`, { waitUntil: 'domcontentloaded' });
  await lockedPage.getByText('Relay is locked').waitFor({ timeout: 15000 });
  await lockedPage.getByRole('link', { name: /Download the Android app/i }).waitFor({ timeout: 10000 });
  await lockedPage.screenshot({ path: path.join(shotsDir, 'phone-locked.png') });
  await lockedPage.getByLabel('Pair code').fill(pairCode(deviceSecret));
  await lockedPage.getByRole('button', { name: 'Unlock' }).click();

  // The phone reports an incoming SMS, signed with its own secret.
  const smsBody = JSON.stringify({
    event: 'sms:received',
    deviceId,
    payload: { messageId: 'smoke-1', sender: '+15551230000', message: 'Paired message from the phone' },
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = crypto.createHmac('sha256', deviceSecret).update(smsBody).update(timestamp).digest('hex');
  const pairedInbound = await fetch(`${lockedBase}/api/inbox`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-timestamp': timestamp, 'x-signature': signature },
    body: smsBody,
  });
  assert.equal(pairedInbound.status, 200);
  await lockedPage.getByRole('button', { name: /Messages/ }).first().click();
  await lockedPage.getByText('Paired message from the phone').first().waitFor({ timeout: 10000 });
  await lockedPage.screenshot({ path: path.join(shotsDir, 'phone-unlocked.png') });

  // The transport menu lists the phone's WiFi and Bluetooth local addresses.
  await lockedPage.locator('button[aria-label^="Connection transport:"]:visible').first().click();
  const lockedTransportMenu = lockedPage.getByRole('dialog', { name: 'Connection transport' });
  await lockedTransportMenu.waitFor({ timeout: 10000 });
  await lockedTransportMenu.getByText('Bluetooth').first().waitFor({ timeout: 10000 });
  await lockedTransportMenu.getByText('192.168.1.20:8090').first().waitFor({ timeout: 10000 });
  await lockedPage.screenshot({ path: path.join(shotsDir, 'phone-transport-menu.png') });
  await lockedPage.keyboard.press('Escape');
  await lockedTransportMenu.waitFor({ state: 'detached', timeout: 10000 });

  // The pairing sheet offers unpair and pair again, and unpairing returns to the lock screen.
  const sessionToken = await lockedPage.evaluate(() => window.localStorage.getItem('petros.token'));
  assert.ok(sessionToken, 'the paired browser should hold a session token');
  await lockedPage.getByRole('button', { name: 'Phone pairing' }).click();
  const pairingDialog = lockedPage.getByRole('dialog', { name: 'Phone pairing' });
  await pairingDialog.waitFor({ timeout: 10000 });
  await lockedPage.screenshot({ path: path.join(shotsDir, 'phone-pairing-sheet.png') });
  await pairingDialog.getByRole('button', { name: 'Unpair' }).click();
  await lockedPage.getByText('Relay is locked').waitFor({ timeout: 15000 });

  // The old session is gone on the server too.
  const staleState = await fetch(`${lockedBase}/api/state`, {
    headers: { authorization: `Bearer ${sessionToken}` },
  });
  assert.equal(staleState.status, 401);

  // Entering a fresh code pairs the phone again and its messages come back.
  await lockedPage.getByLabel('Pair code').fill(pairCode(deviceSecret));
  await lockedPage.getByRole('button', { name: 'Unlock' }).click();
  await lockedPage.getByRole('button', { name: /Messages/ }).first().click();
  await lockedPage.getByText('Paired message from the phone').first().waitFor({ timeout: 10000 });
  await lockedPage.screenshot({ path: path.join(shotsDir, 'phone-repaired.png') });

  assert.deepEqual(errors, [], `console errors: ${errors.join(' | ')}`);
  console.log('ui smoke PASS');
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  lockedServer.kill('SIGTERM');
}
