import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveKey,
  fingerprint,
  generateIdentity,
  isSealed,
  isSealedFrame,
  openFrame,
  openText,
  parsePairQr,
  sealFrame,
  sealText,
} from './e2e.ts';

test('both sides derive the same key and open each other’s sealed text', async () => {
  const phone = await generateIdentity();
  const web = await generateIdentity();
  const webKey = await deriveKey(web, phone.publicKey);
  const phoneKey = await deriveKey(phone, web.publicKey);

  const sealed = await sealText(webKey, 'سلام از وب');
  assert.equal(isSealed(sealed), true);
  assert.equal(await openText(phoneKey, sealed), 'سلام از وب');

  const reply = await sealText(phoneKey, 'پاسخ از گوشی');
  assert.equal(await openText(webKey, reply), 'پاسخ از گوشی');
});

test('a wrong or missing key is rejected', async () => {
  const phone = await generateIdentity();
  const web = await generateIdentity();
  const stranger = await generateIdentity();
  const webKey = await deriveKey(web, phone.publicKey);
  const wrongKey = await deriveKey(stranger, phone.publicKey);
  const sealed = await sealText(webKey, 'secret');

  assert.equal(await openText(wrongKey, sealed), null);
  assert.equal(await openText(webKey, 'not-a-sealed-value'), null);
  assert.equal(await openText(webKey, 'e1.AAAA.BBBB'), null);
});

test('fingerprints match on both sides regardless of key order', async () => {
  const phone = await generateIdentity();
  const web = await generateIdentity();
  const a = await fingerprint(phone.publicKey, web.publicKey);
  const b = await fingerprint(web.publicKey, phone.publicKey);
  assert.equal(a, b);
  assert.match(a, /^[0-9A-F]{4} [0-9A-F]{4} [0-9A-F]{4} [0-9A-F]{4}$/);
});

test('audio frames round-trip sealed and reject tampering', async () => {
  const phone = await generateIdentity();
  const web = await generateIdentity();
  const webKey = await deriveKey(web, phone.publicKey);
  const phoneKey = await deriveKey(phone, web.publicKey);

  const pcm = new Uint8Array([0, 1, 2, 250, 255, 7, 8, 9]);
  const sealed = await sealFrame(webKey, pcm);
  assert.equal(isSealedFrame(sealed), true);
  const opened = await openFrame(phoneKey, sealed);
  assert.deepEqual(Array.from(opened || []), Array.from(pcm));

  const tampered = sealed.slice();
  tampered[tampered.length - 1] ^= 0xff;
  assert.equal(await openFrame(phoneKey, tampered), null);
});

test('the pairing QR payload carries the phone key and code', () => {
  const identityKey = 'A'.repeat(87);
  const parsed = parsePairQr(
    JSON.stringify({ t: 'petros-pair', v: 1, deviceId: 'android-1', code: '123456', key: identityKey, name: 'Phone' }),
  );
  assert.deepEqual(parsed, {
    deviceId: 'android-1',
    code: '123456',
    key: identityKey,
    name: 'Phone',
  });
  assert.equal(parsePairQr('{"t":"other"}'), null);
  assert.equal(parsePairQr(JSON.stringify({ t: 'petros-pair', code: '12', key: identityKey })), null);
});
