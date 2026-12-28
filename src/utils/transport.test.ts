import test from 'node:test';
import assert from 'node:assert/strict';
import {
  baseUrlOf,
  buildCandidates,
  currentKind,
  isBluetoothAddress,
  kindOfUrl,
  nextTransport,
  normalizeBase,
  readSwitchParams,
  switchUrl,
  transportLabel,
} from './transport.ts';

test('normalizeBase keeps http(s) bases and strips trailing slashes', () => {
  assert.equal(normalizeBase('https://aipetros.xyz/petros-call/'), 'https://aipetros.xyz/petros-call');
  assert.equal(normalizeBase('http://192.168.1.20:8090///'), 'http://192.168.1.20:8090');
  assert.equal(normalizeBase('not a url'), '');
  assert.equal(normalizeBase(''), '');
});

test('baseUrlOf resolves the directory the page is served from', () => {
  assert.equal(
    baseUrlOf({ origin: 'https://aipetros.xyz', pathname: '/petros-call/' }),
    'https://aipetros.xyz/petros-call',
  );
  assert.equal(
    baseUrlOf({ origin: 'http://192.168.1.20:8090', pathname: '/' }),
    'http://192.168.1.20:8090',
  );
});

test('Bluetooth tethering addresses are told apart from WiFi ones', () => {
  assert.equal(isBluetoothAddress('http://192.168.44.1:8090'), true);
  assert.equal(isBluetoothAddress('http://192.168.1.20:8090'), false);
  assert.equal(kindOfUrl('http://192.168.44.1:8090'), 'bluetooth');
  assert.equal(kindOfUrl('http://192.168.1.20:8090'), 'wifi');
  assert.equal(kindOfUrl('https://aipetros.xyz/petros-call'), 'web');
});

test('candidates are ordered Web, WiFi, Bluetooth without duplicates', () => {
  const candidates = buildCandidates({
    cloudUrl: 'https://aipetros.xyz/petros-call',
    localUrls: ['http://192.168.1.20:8090', 'http://192.168.44.1:8090', 'http://192.168.1.20:8090'],
    bluetoothUrls: ['http://192.168.44.1:8090'],
    currentUrl: 'https://aipetros.xyz/petros-call',
  });
  assert.deepEqual(
    candidates.map((c) => [c.kind, c.url]),
    [
      ['web', 'https://aipetros.xyz/petros-call'],
      ['wifi', 'http://192.168.1.20:8090'],
      ['bluetooth', 'http://192.168.44.1:8090'],
    ],
  );
  assert.equal(currentKind(candidates, 'https://aipetros.xyz/petros-call'), 'web');
  assert.equal(currentKind(candidates, 'http://192.168.1.20:8090'), 'wifi');
  assert.equal(currentKind(candidates, 'http://192.168.44.1:8090'), 'bluetooth');
});

test('the current page is always a candidate', () => {
  const candidates = buildCandidates({ currentUrl: 'http://192.168.1.20:8090' });
  assert.deepEqual(candidates, [{ kind: 'wifi', url: 'http://192.168.1.20:8090' }]);
});

test('fallback walks Web -> WiFi -> Bluetooth -> Web', () => {
  const candidates = buildCandidates({
    cloudUrl: 'https://aipetros.xyz/petros-call',
    localUrls: ['http://192.168.1.20:8090'],
    bluetoothUrls: ['http://192.168.44.1:8090'],
  });
  const web = nextTransport(candidates, 'https://aipetros.xyz/petros-call');
  assert.equal(web?.kind, 'wifi');
  const wifi = nextTransport(candidates, 'http://192.168.1.20:8090');
  assert.equal(wifi?.kind, 'bluetooth');
  const bluetooth = nextTransport(candidates, 'http://192.168.44.1:8090');
  assert.equal(bluetooth?.kind, 'web');
});

test('a pinned transport wins and stays put once reached', () => {
  const candidates = buildCandidates({
    cloudUrl: 'https://aipetros.xyz/petros-call',
    localUrls: ['http://192.168.1.20:8090'],
    bluetoothUrls: ['http://192.168.44.1:8090'],
  });
  const pinned = nextTransport(candidates, 'https://aipetros.xyz/petros-call', 'bluetooth');
  assert.equal(pinned?.kind, 'bluetooth');
  assert.equal(nextTransport(candidates, 'http://192.168.44.1:8090', 'bluetooth'), null);
  assert.equal(nextTransport(candidates, 'http://192.168.1.20:8090', 'web')?.kind, 'web');
});

test('switching to a local address carries the cloud URL and pin across origins', () => {
  const target = switchUrl(
    { kind: 'wifi', url: 'http://192.168.1.20:8090' },
    'https://aipetros.xyz/petros-call',
    'wifi',
  );
  assert.equal(
    target,
    'http://192.168.1.20:8090/?cloud=https%3A%2F%2Faipetros.xyz%2Fpetros-call&pin=wifi',
  );
  const parsed = new URL(target);
  assert.deepEqual(readSwitchParams(parsed.search), {
    cloudUrl: 'https://aipetros.xyz/petros-call',
    pin: 'wifi',
  });
});

test('switching back to the cloud keeps the pin but drops the cloud parameter', () => {
  const target = switchUrl(
    { kind: 'web', url: 'https://aipetros.xyz/petros-call' },
    'https://aipetros.xyz/petros-call',
    null,
  );
  assert.equal(target, 'https://aipetros.xyz/petros-call/');
  assert.deepEqual(readSwitchParams(''), { cloudUrl: '', pin: null });
  assert.equal(transportLabel('web'), 'Web');
  assert.equal(transportLabel('wifi'), 'WiFi');
  assert.equal(transportLabel('bluetooth'), 'Bluetooth');
});
