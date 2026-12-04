import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  brightnessMessage,
  colorMessage,
  colorTempMessage,
  parseColor,
  parseReply,
  scanMessage,
  statusMessage,
  turnMessage,
} from '../src/protocol.mjs';

test('messages match the Govee LAN API', () => {
  assert.deepEqual(scanMessage(), { msg: { cmd: 'scan', data: { account_topic: 'reserve' } } });
  assert.deepEqual(turnMessage(true), { msg: { cmd: 'turn', data: { value: 1 } } });
  assert.deepEqual(turnMessage(false), { msg: { cmd: 'turn', data: { value: 0 } } });
  assert.deepEqual(brightnessMessage(40), { msg: { cmd: 'brightness', data: { value: 40 } } });
  assert.deepEqual(colorMessage({ r: 1, g: 2, b: 3 }), {
    msg: { cmd: 'colorwc', data: { color: { r: 1, g: 2, b: 3 }, colorTemInKelvin: 0 } },
  });
  assert.deepEqual(colorTempMessage(2700), {
    msg: { cmd: 'colorwc', data: { color: { r: 0, g: 0, b: 0 }, colorTemInKelvin: 2700 } },
  });
  assert.deepEqual(statusMessage(), { msg: { cmd: 'devStatus', data: {} } });
});

test('out-of-range values are refused', () => {
  for (const bad of [0, 101, 50.5, Number.NaN]) assert.throws(() => brightnessMessage(bad), RangeError);
  for (const bad of [1999, 9001, Number.NaN]) assert.throws(() => colorTempMessage(bad), RangeError);
});

test('parseColor reads names, hex and triples', () => {
  assert.deepEqual(parseColor('Blue'), { r: 0, g: 0, b: 255 });
  assert.deepEqual(parseColor('#ff8800'), { r: 255, g: 136, b: 0 });
  assert.deepEqual(parseColor('f80'), { r: 255, g: 136, b: 0 });
  assert.deepEqual(parseColor('10, 20,30'), { r: 10, g: 20, b: 30 });
  assert.throws(() => parseColor('256,0,0'), RangeError);
  assert.throws(() => parseColor('chartreuse-ish'), RangeError);
});

test('parseReply ignores anything that is not a Govee reply', () => {
  assert.deepEqual(parseReply('{"msg":{"cmd":"scan","data":{"ip":"1.2.3.4"}}}'), {
    cmd: 'scan',
    data: { ip: '1.2.3.4' },
  });
  assert.equal(parseReply('not json'), null);
  assert.equal(parseReply('{"hello":1}'), null);
});
