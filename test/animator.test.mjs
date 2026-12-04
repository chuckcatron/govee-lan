// @ts-check
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { test } from 'node:test';
import { createAnimator } from '../src/animator.mjs';
import { validatePattern } from '../src/patterns.mjs';

/** A pretend light that records what it is sent. */
async function listener() {
  const socket = dgram.createSocket('udp4');
  /** @type {number[][]} */
  const packets = [];
  socket.on('message', (m) => packets.push([...Buffer.from(JSON.parse(m.toString()).msg.data.pt, 'base64')]));
  const port = await new Promise((resolve) => socket.bind(0, '127.0.0.1', () => resolve(socket.address().port)));
  return { port: /** @type {number} */ (port), packets, close: () => socket.close() };
}

const wait = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const isEnable = (/** @type {number[]} */ p) => p[3] === 0xb1 && p[4] === 1;
const isDisable = (/** @type {number[]} */ p) => p[3] === 0xb1 && p[4] === 0;
const isFrame = (/** @type {number[]} */ p) => p[3] === 0xb0;

test('streams frames while a light should move, and stops it when not', async () => {
  const light = await listener();
  const pattern = validatePattern({ name: 'Candy', colors: ['#ff0000', '#ffffff'], motion: 'chase', speed: 5 });
  /** @type {import('../src/animator.mjs').Moving[]} */
  let wanted = [{ id: 'a', ip: '127.0.0.1', pattern, inUse: 2, total: 4 }];
  const animator = createAnimator({ controlPort: light.port, load: async () => wanted, refreshMs: 60_000 });
  try {
    await animator.begin();
    assert.equal(animator.isMoving('a'), true);
    await wait(700);
    assert.ok(isEnable(light.packets[0]), 'streaming mode first');
    const frames = light.packets.filter(isFrame);
    assert.ok(frames.length >= 2, `frames keep coming (${frames.length})`);
    assert.equal(frames[0][5], 4, 'one color for every section the light has');
    assert.deepEqual(frames[0].slice(6, 18), [255, 0, 0, 255, 255, 255, 0, 0, 0, 0, 0, 0], 'the unused end is dark');

    // A sync that finds it unchanged only repeats "start streaming".
    const before = light.packets.length;
    await animator.sync();
    await wait(20);
    assert.ok(isEnable(light.packets[before]));

    wanted = [];
    await animator.sync();
    await wait(20);
    assert.equal(animator.isMoving('a'), false);
    assert.ok(light.packets.some(isDisable), 'streaming mode off, so the light goes back to what it showed');
    const after = light.packets.length;
    await wait(400);
    assert.equal(light.packets.length, after, 'no more frames');
  } finally {
    await animator.close();
    light.close();
  }
});

test('closing stops every light', async () => {
  const light = await listener();
  const pattern = validatePattern({ name: 'B', colors: ['#00ff00'], motion: 'breathe' });
  const animator = createAnimator({ controlPort: light.port, load: async () => [{ id: 'a', ip: '127.0.0.1', pattern, inUse: 3, total: 3 }] });
  await animator.begin();
  await animator.close();
  await wait(20);
  assert.ok(isDisable(light.packets[light.packets.length - 1]));
  await animator.sync();
  assert.equal(animator.isMoving('a'), false, 'stays closed');
  light.close();
});
