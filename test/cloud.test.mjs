import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createClient, fetchSceneCatalog, findScene, loadApiKey, scenesFromCapabilities } from '../src/cloud.mjs';
import { LAMP, STRIP, startFakeCloud } from './fake-cloud.mjs';

let cloud;
before(async () => { cloud = await startFakeCloud({ failDiyFor: STRIP }); });
after(() => cloud.close());

test('the catalog merges scene lists, DIY scenes and snapshots, and skips lights without scenes', async () => {
  const client = createClient({ apiKey: 'test-key', baseUrl: cloud.baseUrl });
  const catalog = await fetchSceneCatalog(client, new Date('2026-12-04T12:00:00Z'));
  assert.equal(catalog.fetchedAt, '2026-12-04T12:00:00.000Z');
  assert.deepEqual(catalog.devices.map((d) => d.name), ['Living Room', 'Strip']);

  const lamp = catalog.devices[0];
  assert.deepEqual(
    lamp.scenes.map((s) => `${s.instance}:${s.name}`),
    ['lightScene:Sunrise', 'lightScene:Sunset', 'lightScene:Sunset Glow', 'lightScene:Aurora', 'diyScene:Xmas', 'lightScene:Party', 'snapshot:Movie night'],
  );
  assert.deepEqual(lamp.scenes[0], { name: 'Sunrise', type: 'devices.capabilities.dynamic_scene', instance: 'lightScene', value: { paramId: 4280, id: 3853 } });
  assert.equal(lamp.scenes[4].type, 'devices.capabilities.diy_color_setting');

  assert.equal(catalog.devices[1].scenes.length, 1);
  assert.equal(catalog.warnings.length, 1);
  assert.match(catalog.warnings[0], /^Strip: could not fetch DIY scenes: .*HTTP 400.*device not support/);

  const sceneCalls = cloud.requests.filter((r) => r.path === '/device/scenes');
  assert.deepEqual(sceneCalls.map((r) => r.body.payload), [{ sku: 'H6199', device: LAMP }, { sku: 'H6110', device: STRIP }]);
  assert.match(sceneCalls[0].body.requestId, /^[0-9a-f-]{36}$/);
});

test('applying a scene sends back its own type, instance and value', async () => {
  const client = createClient({ apiKey: 'test-key', baseUrl: cloud.baseUrl });
  await client.applyScene('H6199', LAMP, { name: 'Xmas', type: 'devices.capabilities.diy_color_setting', instance: 'diyScene', value: 8216930 });
  const call = cloud.requests.at(-1);
  assert.equal(call.path, '/device/control');
  assert.deepEqual(call.body.payload, {
    sku: 'H6199',
    device: LAMP,
    capability: { type: 'devices.capabilities.diy_color_setting', instance: 'diyScene', value: 8216930 },
  });
});

test('a wrong key gets a plain explanation', async () => {
  const client = createClient({ apiKey: 'nope', baseUrl: cloud.baseUrl });
  await assert.rejects(client.listDevices(), /rejected the API key \(401\)/);
});

test('findScene prefers exact names, then a single partial match', () => {
  const scenes = scenesFromCapabilities([
    { type: 't', instance: 'lightScene', parameters: { options: [{ name: 'Sunset', value: 1 }, { name: 'Sunset Glow', value: 2 }, { name: 'Aurora', value: 3 }] } },
    { type: 't', instance: 'diyScene', parameters: { options: [{ name: 'aurora', value: 4 }] } },
  ]);
  assert.equal(findScene(scenes, 'SUNSET').scene.value, 1);
  assert.equal(findScene(scenes, 'glow').scene.value, 2);
  assert.equal(findScene(scenes, 'aurora').scene.value, 3);
  assert.deepEqual(findScene(scenes, 'sun').matches.map((s) => s.name), ['Sunset', 'Sunset Glow']);
  assert.deepEqual(findScene(scenes, 'ocean').matches, []);
});

test('the API key comes from the environment, else the key file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'govee-key-'));
  try {
    const keyFile = join(dir, 'api-key');
    assert.equal(await loadApiKey({ env: { GOVEE_API_KEY: ' abc \n' }, keyFile }), 'abc');
    await assert.rejects(loadApiKey({ env: {}, keyFile }), /No Govee API key.*security add-generic-password/);
    await writeFile(keyFile, 'from-file\n');
    await chmod(keyFile, 0o644);
    const warnings = [];
    assert.equal(await loadApiKey({ env: {}, keyFile, warn: (w) => warnings.push(w) }), 'from-file');
    assert.match(warnings[0], /chmod 600/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
