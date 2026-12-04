// @ts-check
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { currentMode, loadModes, rememberScene } from '../src/modes.mjs';

const on = (/** @type {Partial<import('../src/lan.mjs').DeviceStatus>} */ s) => ({
  on: true,
  brightness: 50,
  color: { r: 0, g: 0, b: 0 },
  colorTemInKelvin: 0,
  ...s,
});

test('the mode comes from the light: white when it reports a temperature, else color', () => {
  assert.deepEqual(currentMode(on({ colorTemInKelvin: 2700 }), undefined), { kind: 'white', kelvin: 2700 });
  assert.deepEqual(currentMode(on({ color: { r: 255, g: 0, b: 0 } }), undefined), { kind: 'color', color: { r: 255, g: 0, b: 0 } });
  assert.equal(currentMode(null, undefined), null);
});

test('a remembered scene wins, even while the light is not answering', () => {
  assert.deepEqual(currentMode(on({ colorTemInKelvin: 2700 }), { scene: 'Aurora' }), { kind: 'scene', name: 'Aurora' });
  assert.deepEqual(currentMode(null, { scene: 'Aurora' }), { kind: 'scene', name: 'Aurora' });
});

test('scenes are remembered per light, case-insensitively, and forgotten', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'govee-modes-'));
  try {
    const path = join(dir, 'modes.json');
    assert.deepEqual(await loadModes(path), {});
    await rememberScene(path, ['AA:BB', 'CC:DD'], 'Aurora', new Date('2026-12-01T20:00:00Z'));
    assert.deepEqual(await loadModes(path), {
      'aa:bb': { scene: 'Aurora', at: '2026-12-01T20:00:00.000Z' },
      'cc:dd': { scene: 'Aurora', at: '2026-12-01T20:00:00.000Z' },
    });
    await rememberScene(path, ['aa:BB'], null);
    assert.deepEqual(Object.keys(await loadModes(path)), ['cc:dd']);

    await writeFile(path, '{ broken');
    assert.deepEqual(await loadModes(path), {}, 'a damaged file is ignored, not fatal');
    await rememberScene(path, ['EE:FF'], 'Fire');
    assert.match(await readFile(path, 'utf8'), /"ee:ff"/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
