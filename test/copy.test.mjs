// "Copy to all lights": what one light shows, sent to the others. Both lights
// here answer from the same fake device, so the checks are on what was sent
// and on what each light was set to show.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createClient, fetchSceneCatalog } from '../src/cloud.mjs';
import { lanOptionsFromEnv } from '../src/lan.mjs';
import { schedulePaths } from '../src/schedule.mjs';
import { saveCatalog } from '../src/scenes.mjs';
import { createUiServer } from '../src/server.mjs';
import { LAMP, STRIP, startFakeCloud } from './fake-cloud.mjs';
import { freePort, startFakeDevice } from './fake-device.mjs';

let dir, device, cloud, server, base;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'govee-copy-'));
  device = await startFakeDevice({ listenPort: await freePort() });
  cloud = await startFakeCloud();
  const devicesPath = join(dir, 'devices.json');
  await writeFile(devicesPath, JSON.stringify({
    devices: [
      { id: LAMP, ip: '127.0.0.1', sku: 'H6199', name: 'Lamp' },
      { id: STRIP, ip: '127.0.0.1', sku: 'H6110', name: 'Strip' },
    ],
  }));
  await writeFile(join(dir, 'api-key'), 'test-key\n', { mode: 0o600 });
  await saveCatalog(join(dir, 'scenes.json'), await fetchSceneCatalog(createClient({ apiKey: 'test-key', baseUrl: cloud.baseUrl })));
  const paths = schedulePaths(devicesPath);
  await writeFile(paths.schedule, JSON.stringify({ latitude: 40.7128, longitude: -74.006 }));
  server = await createUiServer({
    devicesPath,
    scenesPath: join(dir, 'scenes.json'),
    keyFile: join(dir, 'api-key'),
    schedulePaths: paths,
    accessKey: 'test-access-key-0123456789abcdef',
    modesPath: join(dir, 'modes.json'),
    patternsPath: join(dir, 'patterns.json'),
    lan: lanOptionsFromEnv(device.env),
    apiBase: cloud.baseUrl,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  device.close();
  await cloud.close();
  await rm(dir, { recursive: true, force: true });
});

const post = (path, body = {}) =>
  fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const lamp = (a) => `/api/lights/${encodeURIComponent(LAMP)}/${a}`;
const strip = (r) => r.lights.find((l) => l.name === 'Strip');

test('a light that is off has nothing to copy', async () => {
  await post(lamp('power'), { on: false });
  const r = await post(lamp('copy'));
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /is off/);
});

test('a color and brightness go to every other light', async () => {
  await post(lamp('power'), { on: true });
  await post(lamp('color'), { color: '#ff8800' });
  await post(lamp('brightness'), { value: 40 });
  device.received.length = 0;
  const r = await (await post(lamp('copy'))).json();
  assert.deepEqual(r.copied, ['Strip']);
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(strip(r).mode, { kind: 'color', color: { r: 255, g: 136, b: 0 } });
  assert.ok(device.received.some((m) => m.cmd === 'colorwc' && m.data.color.g === 136));
  assert.ok(device.received.some((m) => m.cmd === 'brightness' && m.data.value === 40));
});

test('a scene goes only to lights with a scene of that name', async () => {
  await post(lamp('scene'), { name: 'Sunrise' });
  let r = await (await post(lamp('copy'))).json();
  assert.deepEqual(r.copied, []);
  assert.deepEqual(r.skipped, ['Strip'], 'the strip has no Sunrise');

  await post(lamp('scene'), { name: 'Aurora' });
  const before = cloud.requests.length;
  r = await (await post(lamp('copy'))).json();
  assert.deepEqual(r.copied, ['Strip']);
  assert.deepEqual(strip(r).mode, { kind: 'scene', name: 'Aurora' });
  const sent = cloud.requests.slice(before).filter((q) => q.path === '/device/control');
  assert.deepEqual(sent.map((q) => q.body.payload.device), [STRIP]);
});

test('a pattern skips lights without sections', async () => {
  await post('/api/patterns', { pattern: { name: 'Candy', colors: ['#ff0000', '#ffffff'] } });
  await post(lamp('pattern'), { name: 'Candy' });
  const r = await (await post(lamp('copy'))).json();
  assert.deepEqual(r.copied, []);
  assert.deepEqual(r.skipped, ['Strip']);
  await post(lamp('power'), { on: false });
});
