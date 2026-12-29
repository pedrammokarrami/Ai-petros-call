import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAdbPairInput } from './adbPair.ts';

test('parses the pairing code and port typed separately or together', () => {
  assert.deepEqual(parseAdbPairInput('123456 37291'), { code: '123456', port: 37291, host: '' });
  assert.deepEqual(parseAdbPairInput('123456:37291'), { code: '123456', port: 37291, host: '' });
  assert.deepEqual(parseAdbPairInput('12345637291'), { code: '123456', port: 37291, host: '' });
  assert.deepEqual(parseAdbPairInput(' 123456 '), { code: '123456', port: 0, host: '' });
});

test('parses the popup IP address and port line with or without the code', () => {
  assert.deepEqual(parseAdbPairInput('192.168.1.209:37291 123456'), {
    code: '123456',
    port: 37291,
    host: '192.168.1.209',
  });
  assert.deepEqual(parseAdbPairInput('123456 192.168.1.209:37291'), {
    code: '123456',
    port: 37291,
    host: '192.168.1.209',
  });
  assert.deepEqual(parseAdbPairInput('192.168.1.209:37291'), {
    code: '',
    port: 37291,
    host: '192.168.1.209',
  });
  assert.deepEqual(parseAdbPairInput('41483'), { code: '', port: 41483, host: '' });
});

test('rejects input without a code or port', () => {
  assert.equal(parseAdbPairInput(''), null);
  assert.equal(parseAdbPairInput('hello'), null);
  assert.equal(parseAdbPairInput('1'), null);
});
