// Browser smoke test for the built Relay UI (run in CI with Playwright).
// Usage: npm run build && node tests/ui-smoke.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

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
const lockedServer = startServer(port + 1, { API_TOKEN: 'ui-token' });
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

  // Phone layout keeps the floating tab bar and opens the conversation.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /Messages/ }).first().click();
  await page.getByText('Elena Rostova').first().waitFor({ timeout: 10000 });
  await page.screenshot({ path: path.join(shotsDir, 'phone-messages.png') });

  // Locked server: the token-protected instance asks for the access token first.
  const lockedPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  lockedPage.on('pageerror', (err) => errors.push(err.message));
  await lockedPage.goto(`http://127.0.0.1:${port + 1}/`, { waitUntil: 'domcontentloaded' });
  await lockedPage.getByText('Relay is locked').waitFor({ timeout: 15000 });
  await lockedPage.screenshot({ path: path.join(shotsDir, 'phone-locked.png') });
  await lockedPage.getByLabel('Access token').fill('ui-token');
  await lockedPage.getByRole('button', { name: 'Unlock' }).click();
  await lockedPage.getByRole('button', { name: /Messages/ }).first().click();
  await lockedPage.getByText('Elena Rostova').first().waitFor({ timeout: 10000 });
  await lockedPage.screenshot({ path: path.join(shotsDir, 'phone-unlocked.png') });

  assert.deepEqual(errors, [], `console errors: ${errors.join(' | ')}`);
  console.log('ui smoke PASS');
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  lockedServer.kill('SIGTERM');
}
