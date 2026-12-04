// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { razerFrameMessage, razerModeMessage } from '../src/razer.mjs';

const bytes = (/** @type {any} */ m) => [...Buffer.from(m.msg.data.pt, 'base64')];

test('streaming mode on and off: the packets tested on Peak lights', () => {
  assert.equal(razerModeMessage().msg.cmd, 'razer');
  assert.equal(razerModeMessage().msg.data.pt, 'uwABsQEK');
  assert.deepEqual(bytes(razerModeMessage(false)), [0xbb, 0x00, 0x01, 0xb1, 0x00, 0x0b]);
});

test('a frame carries one color per section, then a checksum', () => {
  const b = bytes(razerFrameMessage([[255, 0, 255], [1, 2, 3.4]]));
  assert.deepEqual(b.slice(0, 12), [0xbb, 0x00, 8, 0xb0, 0x00, 2, 255, 0, 255, 1, 2, 3], 'no blended transition: it blinked');
  assert.equal(b[12], b.slice(0, 12).reduce((x, y) => x ^ y, 0));
  assert.throws(() => razerFrameMessage([]), RangeError);
  assert.throws(() => razerFrameMessage(Array(85).fill([0, 0, 0])), RangeError);
});
