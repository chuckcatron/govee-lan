import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadDevices, mergeScan, resolveTargets, saveDevices } from '../src/store.mjs';

const lamp = { id: 'AA', ip: '192.168.1.10', sku: 'H6199', name: 'Desk' };
const strip = { id: 'BB', ip: '192.168.1.11', sku: 'H6110' };

test('mergeScan updates addresses, keeps names, adds new devices', () => {
  const merged = mergeScan([lamp], [{ id: 'AA', ip: '192.168.1.20', sku: 'H6199' }, strip]);
  assert.deepEqual(merged, [{ ...lamp, ip: '192.168.1.20' }, strip]);
});

test('resolveTargets matches names, ids and addresses', () => {
  const devices = [lamp, strip];
  assert.deepEqual(resolveTargets(devices, []), devices);
  assert.deepEqual(resolveTargets(devices, ['ALL']), devices);
  assert.deepEqual(resolveTargets(devices, ['desk']), [lamp]);
  assert.deepEqual(resolveTargets(devices, ['bb', 'Desk', 'desk']), [strip, lamp]);
  assert.deepEqual(resolveTargets(devices, ['192.168.1.11']), [strip]);
  assert.deepEqual(resolveTargets(devices, ['10.0.0.5']), [{ id: '10.0.0.5', ip: '10.0.0.5', sku: 'unknown' }]);
  assert.throws(() => resolveTargets(devices, ['kitchen']), /No device called "kitchen"/);
});

test('devices survive a save and load', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'govee-'));
  try {
    const path = join(dir, 'nested', 'devices.json');
    assert.deepEqual(await loadDevices(path), []);
    await saveDevices(path, [lamp, strip]);
    assert.deepEqual(await loadDevices(path), [lamp, strip]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
