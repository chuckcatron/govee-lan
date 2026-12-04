// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { colorGroups, frameAt, frameMs, sectionColors, validatePattern } from '../src/patterns.mjs';

const R = '#ff0000';
const W = '#ffffff';
const G = '#00ff00';

test('alternate repeats the colors, a set number of sections each', () => {
  const candy = validatePattern({ name: 'Candy cane', style: 'alternate', colors: [R, W] });
  assert.deepEqual(sectionColors(candy, 5), [R, W, R, W, R]);
  assert.deepEqual(sectionColors({ ...candy, width: 2 }, 5), [R, R, W, W, R]);
});

test('blocks split the string evenly, including a shortened one', () => {
  const p = validatePattern({ name: 'Flag', style: 'blocks', colors: [R, W, G] });
  assert.deepEqual(sectionColors(p, 6), [R, R, W, W, G, G]);
  assert.deepEqual(sectionColors(p, 10), [R, R, R, R, W, W, W, G, G, G]);
  assert.deepEqual(sectionColors(p, 2), [R, W], 'more colors than sections: the first ones');
});

test('fade blends end to end in at most 6 steps, so at most 6 requests', () => {
  const p = validatePattern({ name: 'Fade', style: 'fade', colors: ['#000000', '#ff0000'] });
  const colors = sectionColors(p, 27);
  assert.equal(colors[0], '#000000');
  assert.equal(colors[26], '#ff0000');
  assert.equal(new Set(colors).size, 6);
  assert.equal(colorGroups(colors).length, 6);
  const three = validatePattern({ name: 'Three', style: 'fade', colors: [R, G, '#0000ff'] });
  const c3 = sectionColors(three, 6);
  assert.deepEqual([c3[0], c3[5]], [R, '#0000ff']);
  assert.ok(c3.includes('#33cc00') || c3.some((c) => c !== R && c !== G), 'in-between shades exist');
});

test('one color is a solid string', () => {
  assert.deepEqual(sectionColors(validatePattern({ name: 'Red', style: 'fade', colors: [R] }), 3), [R, R, R]);
});

test('sections are grouped by color, one request each', () => {
  assert.deepEqual(colorGroups([R, W, R, W]), [
    { rgb: 0xff0000, segment: [0, 2] },
    { rgb: 0xffffff, segment: [1, 3] },
  ]);
});

test('bad patterns are refused', () => {
  for (const [input, message] of [
    [{ name: '', colors: [R] }, /name/],
    [{ name: 'x'.repeat(41), colors: [R] }, /name/],
    [{ name: 'A', style: 'spiral', colors: [R] }, /style/],
    [{ name: 'A', width: 9, colors: [R] }, /1 to 5/],
    [{ name: 'A', colors: [] }, /1 to 6 colors/],
    [{ name: 'A', colors: Array(7).fill(R) }, /1 to 6 colors/],
    [{ name: 'A', colors: ['red'] }, /#rrggbb/],
    [{ name: 'A', colors: [R], motion: 'spin' }, /motion/],
    [{ name: 'A', colors: [R], speed: 6 }, /speed/],
  ]) {
    assert.throws(() => validatePattern(input), message);
  }
  assert.deepEqual(validatePattern({ name: '  Xmas ', colors: ['#FF0000'] }), {
    name: 'Xmas', style: 'alternate', width: 1, colors: [R], motion: 'still', speed: 3,
  });
});

const RGB_R = [255, 0, 0];
const RGB_W = [255, 255, 255];

test('a chase slides the pattern along the string, one section a step', () => {
  const p = validatePattern({ name: 'Candy', colors: [R, W], motion: 'chase', speed: 2 });
  assert.deepEqual(frameAt(p, 3, 0), [RGB_R, RGB_W, RGB_R]);
  assert.deepEqual(frameAt(p, 3, 1200), [RGB_R, RGB_R, RGB_W], 'one step later: moved one section');
  assert.deepEqual(frameAt(p, 3, 1199), frameAt(p, 3, 0), 'not before the step is up');
  assert.deepEqual(frameAt(p, 3, 3600), frameAt(p, 3, 0), 'three sections, three steps: back to the start');
  assert.equal(frameMs(p), 1200);
});

test('a breathe dims the whole string and brings it back', () => {
  const p = validatePattern({ name: 'B', colors: [R], motion: 'breathe', speed: 3 });
  assert.deepEqual(frameAt(p, 2, 0), [RGB_R, RGB_R]);
  const low = frameAt(p, 2, 800 * 4); // halfway through 8 steps
  assert.ok(Math.abs(low[0][0] - 255 * 0.15) < 0.01);
  assert.ok(Math.abs(frameAt(p, 2, 800 * 8)[0][0] - 255) < 0.01);
  assert.equal(frameMs(p), 250, 'smooth, but never faster than the lights can take');
});

test('a twinkle dims some sections, differently each step, the same each run', () => {
  const p = validatePattern({ name: 'T', colors: [W], motion: 'twinkle', speed: 5 });
  const a = frameAt(p, 30, 0);
  const dim = a.filter((c) => c[0] < 255).length;
  assert.ok(dim > 0 && dim < 30, `some, not all, dim (${dim})`);
  assert.deepEqual(frameAt(p, 30, 0), a);
  assert.notDeepEqual(frameAt(p, 30, 300), a);
  assert.equal(frameMs(p), 300);
});

test('a moving fade blends every section, not just 6 steps', () => {
  const p = validatePattern({ name: 'F', style: 'fade', colors: ['#000000', '#ff0000'], motion: 'breathe' });
  assert.equal(new Set(frameAt(p, 27, 0).map((c) => c[0])).size, 27);
});
