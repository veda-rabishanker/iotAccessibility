// Run with:
//   node --experimental-strip-types --test src/lib/sighting-bridge.test.ts
/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { bridgeStatusText, bridgeUrl, fixBody, parseReply } from './sighting-bridge.ts';

test('the laptop is the Metro host on the hotspot', () => {
  assert.equal(bridgeUrl('172.20.10.3:8081'), 'http://172.20.10.3:8080');
  assert.equal(bridgeUrl('exp://192.168.1.20:8081/--/'), 'http://192.168.1.20:8080');
  assert.equal(bridgeUrl('my-laptop.local:8081'), 'http://my-laptop.local:8080');
});

test('a tunnel or missing host needs an explicit address', () => {
  assert.equal(bridgeUrl('abc-anonymous-8081.exp.direct'), null);
  assert.equal(bridgeUrl(undefined), null);
  assert.equal(bridgeUrl('abc.exp.direct', 'http://172.20.10.3:8080/'), 'http://172.20.10.3:8080');
  assert.equal(bridgeUrl('172.20.10.3:8081', '  '), 'http://172.20.10.3:8080');
});

test('unknown course and speed are sent as null', () => {
  const fix = { lat: 30.28, lng: -97.73, accuracyM: 6, courseDeg: -1, speedMps: -1, t: 0 };
  assert.deepEqual(fixBody(fix, 'dev', 1.75), {
    lat: 30.28, lng: -97.73, accuracyM: 6, courseDeg: null, speedMps: null, deviceId: 'dev', bodyHeightM: 1.75,
  });
  assert.equal(fixBody({ ...fix, courseDeg: 92, speedMps: 1.3 }, 'dev', null).courseDeg, 92);
});

test('replies are read defensively', () => {
  assert.equal(parseReply(null), null);
  assert.deepEqual(parseReply({ ok: true, configured: true, detector: 'yoloe26m_map.onnx', found: 3, sent: 2, lastLabel: 'Pole', lastError: '' }), {
    configured: true, detector: 'yoloe26m_map.onnx', found: 3, sent: 2, lastLabel: 'Pole', lastError: '',
  });
  assert.equal(parseReply({ found: 'x' })?.found, 0);
});

test('status lines for the helper', () => {
  assert.equal(bridgeStatusText('off', null), '');
  const reply = { configured: true, detector: 'm.onnx', found: 3, sent: 2, lastLabel: 'Pole', lastError: '' };
  assert.equal(bridgeStatusText('sending', reply), 'Map camera: 3 found, 2 uploaded. Last: Pole.');
  assert.match(bridgeStatusText('sending', { ...reply, configured: false }), /logged on the laptop/);
  assert.match(bridgeStatusText('unreachable', null), /--lan/);
});
