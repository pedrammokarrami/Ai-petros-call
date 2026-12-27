// Unit tests for the APNs provider helpers.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { apnsFromEnv, createApns, derToRawJose } from './apns.mjs';

function makeKey() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return { privateKey, publicKey, pem };
}

test('derToRawJose converts a DER ECDSA signature into raw R||S', () => {
  const { privateKey, publicKey } = makeKey();
  const message = Buffer.from('apns-signing-input');
  const der = crypto.createSign('SHA256').update(message).sign(privateKey);
  const raw = derToRawJose(der);
  assert.equal(raw.length, 64);
  const verified = crypto.verify(
    'SHA256',
    message,
    { key: publicKey, dsaEncoding: 'ieee-p1363' },
    raw,
  );
  assert.equal(verified, true);
});

test('apnsFromEnv requires all four values and parses escaped newlines', () => {
  const { pem } = makeKey();
  const complete = apnsFromEnv({
    APNS_KEY_P8: pem.replace(/\n/g, '\\n'),
    APNS_KEY_ID: 'KEYID123',
    APNS_TEAM_ID: 'TEAM123',
    APNS_BUNDLE_ID: 'app.petros.call',
  });
  assert.equal(complete.configured, true);
  assert.equal(complete.sandbox, false);

  const partial = apnsFromEnv({ APNS_KEY_ID: 'KEYID123' });
  assert.equal(partial.configured, false);

  const sandbox = apnsFromEnv({
    APNS_KEY_P8: pem,
    APNS_KEY_ID: 'k',
    APNS_TEAM_ID: 't',
    APNS_BUNDLE_ID: 'b',
    APNS_ENV: 'sandbox',
  });
  assert.equal(sandbox.sandbox, true);
});

test('auth token is an ES256 JWT carrying the team id and key id', () => {
  const { pem } = makeKey();
  const apns = createApns(
    apnsFromEnv({
      APNS_KEY_P8: pem,
      APNS_KEY_ID: 'KEYID123',
      APNS_TEAM_ID: 'TEAM123',
      APNS_BUNDLE_ID: 'app.petros.call',
    }),
  );
  const token = apns.authToken(1_700_000_000_000);
  const [header, claims] = token.split('.');
  const decodedHeader = JSON.parse(Buffer.from(header, 'base64url').toString());
  const decodedClaims = JSON.parse(Buffer.from(claims, 'base64url').toString());
  assert.equal(decodedHeader.alg, 'ES256');
  assert.equal(decodedHeader.kid, 'KEYID123');
  assert.equal(decodedClaims.iss, 'TEAM123');
  assert.equal(decodedClaims.iat, 1_700_000_000);
  // Cached for the same window.
  assert.equal(apns.authToken(1_700_000_001_000), token);
});

test('send posts the alert payload to the device path with APNs headers', async () => {
  const { pem } = makeKey();
  const calls = [];
  const http2Module = {
    connect(authority) {
      const client = new EventEmitter();
      client.closed = false;
      client.close = () => {
        client.closed = true;
      };
      client.request = (headers) => {
        const req = new EventEmitter();
        let body = '';
        req.setEncoding = () => {};
        req.end = (payload) => {
          body = payload;
          calls.push({ authority, headers, body: JSON.parse(payload) });
          req.emit('response', { ':status': 200 });
          req.emit('data', '{}');
          req.emit('end');
        };
        return req;
      };
      return client;
    },
  };
  const apns = createApns(
    apnsFromEnv({
      APNS_KEY_P8: pem,
      APNS_KEY_ID: 'KEYID123',
      APNS_TEAM_ID: 'TEAM123',
      APNS_BUNDLE_ID: 'app.petros.call',
    }),
    { http2Module },
  );
  const result = await apns.send('device-token-1', {
    title: 'Elena Rostova',
    body: 'Hi there',
    data: { messageId: 'm-1', sender: '+1555', text: 'Hi there' },
  });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].authority, 'https://api.push.apple.com');
  assert.equal(calls[0].headers[':path'], '/3/device/device-token-1');
  assert.equal(calls[0].headers['apns-topic'], 'app.petros.call');
  assert.equal(calls[0].headers['apns-push-type'], 'alert');
  assert.match(calls[0].headers.authorization, /^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
  assert.equal(calls[0].body.aps.alert.title, 'Elena Rostova');
  assert.equal(calls[0].body.aps.alert.body, 'Hi there');
  assert.equal(calls[0].body.aps.category, 'REPLY');
  assert.equal(calls[0].body.messageId, 'm-1');
});

test('send without configuration is skipped instead of throwing', async () => {
  const apns = createApns(apnsFromEnv({}));
  const result = await apns.send('token', { title: 't', body: 'b' });
  assert.equal(result.skipped, true);
  assert.equal(result.ok, false);
});
