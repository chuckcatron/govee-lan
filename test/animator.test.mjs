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

    // A sync that finds it unchanged leaves it alone: "start streaming" again
    // would make it blink.
    await animator.sync();
    await wait(20);
    assert.equal(light.packets.filter(isEnable).length, 1);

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

/**
 * A moving light whose state checks answer from `states`, one entry a check
 * (null for no answer), checked only when the test says.
 * @param {(boolean | null)[]} states
 */
async function checked(states) {
  const light = await listener();
  const pattern = validatePattern({ name: 'C', colors: ['#ff0000', '#ffffff'], motion: 'chase', speed: 1 });
  let i = 0;
  const animator = createAnimator({
    controlPort: light.port,
    load: async () => [{ id: 'a', ip: '127.0.0.1', pattern, inUse: 2, total: 2 }],
    refreshMs: 60_000,
    statusMs: 60_000,
    status: async (ips) => {
      const on = states[i++];
      return new Map(ips.map((ip) => [ip, on === null ? null : { on }]));
    },
  });
  await animator.begin();
  /** How many times "start streaming" was sent after running n checks. */
  async function enablesAfter(/** @type {number} */ n) {
    for (let k = 0; k < n; k += 1) await animator.check();
    await wait(20);
    return light.packets.filter(isEnable).length;
  }
  return { animator, light, enablesAfter, close: async () => { await animator.close(); light.close(); } };
}

test('a light that stays on is told to stream only once', async () => {
  const t = await checked([true, true, true, true]);
  try {
    assert.equal(await t.enablesAfter(4), 1);
  } finally {
    await t.close();
  }
});

test('a light switched off and on again is told to stream again, once', async () => {
  const t = await checked([true, false, false, true, true]);
  try {
    assert.equal(await t.enablesAfter(3), 1, 'nothing while it is off');
    assert.equal(await t.enablesAfter(2), 2, 'once when it comes back on');
  } finally {
    await t.close();
  }
});

test('a light that was off when its pattern started is told when it comes on', async () => {
  const t = await checked([false, true]);
  try {
    assert.equal(await t.enablesAfter(2), 2);
  } finally {
    await t.close();
  }
});

test('one lost answer is ignored, but a light silent for a while is told when it answers', async () => {
  const t = await checked([true, null, true, null, null, null, true]);
  try {
    assert.equal(await t.enablesAfter(3), 1, 'a single lost reply changes nothing');
    assert.equal(await t.enablesAfter(4), 2, 'back after three silent checks: it may have lost power');
  } finally {
    await t.close();
  }
});

test('wake tells a moving light to stream, and the next check does not repeat it', async () => {
  const t = await checked([false, true]);
  try {
    await t.enablesAfter(1);
    await t.animator.wake(['127.0.0.1', '10.0.0.9']);
    assert.equal(await t.enablesAfter(1), 2, 'wake sent one; the check saw it on already');
  } finally {
    await t.close();
  }
});

test('without a state check nothing is asked', async () => {
  const light = await listener();
  const pattern = validatePattern({ name: 'D', colors: ['#ff0000'], motion: 'breathe' });
  const animator = createAnimator({ controlPort: light.port, load: async () => [{ id: 'a', ip: '127.0.0.1', pattern, inUse: 1, total: 1 }], refreshMs: 60_000 });
  try {
    await animator.begin();
    await animator.check();
    await wait(20);
    assert.equal(light.packets.filter(isEnable).length, 1);
  } finally {
    await animator.close();
    light.close();
  }
});
