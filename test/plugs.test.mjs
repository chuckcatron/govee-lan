// Plugs end to end: the CLI against a fake light and a fake Govee cloud.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PLUG, startFakeCloud } from './fake-cloud.mjs';
import { freePort, startFakeDevice } from './fake-device.mjs';

const run = promisify(execFile);
const CLI = fileURLToPath(new URL('../bin/govee.mjs', import.meta.url));
let dir, device, cloud, env;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'govee-plugs-'));
  device = await startFakeDevice({ listenPort: await freePort() });
  cloud = await startFakeCloud();
  env = {
    ...process.env,
    ...device.env,
    TZ: 'America/New_York',
    GOVEE_CONFIG: join(dir, 'devices.json'),
    GOVEE_API_BASE: cloud.baseUrl,
    GOVEE_API_KEY: 'test-key',
  };
});
after(async () => {
  device.close();
  await cloud.close();
  await rm(dir, { recursive: true, force: true });
});

async function govee(at, ...args) {
  try {
    const { stdout, stderr } = await run(process.execPath, [CLI, ...args], { env: { ...env, GOVEE_NOW: `${at}-05:00` } });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return { code: err.code, stdout: err.stdout, stderr: err.stderr };
  }
}

test('refresh finds the plug; it can be listed and switched', async () => {
  const refreshed = await govee('2026-12-04T09:00', 'scenes', 'refresh');
  assert.equal(refreshed.code, 0, refreshed.stderr);
  assert.match(refreshed.stdout, /Plugs: Christmas tree/);
  assert.match((await govee('2026-12-04T09:00', 'plugs')).stdout, /Christmas tree: on/);
  const off = await govee('2026-12-04T09:00', 'plugs', 'off', 'christmas TREE');
  assert.equal(off.code, 0, off.stderr);
  assert.equal(cloud.power[PLUG], 0);
  assert.match((await govee('2026-12-04T09:00', 'plugs')).stdout, /Christmas tree: off/);
  const unknown = await govee('2026-12-04T09:00', 'plugs', 'on', 'Toaster');
  assert.notEqual(unknown.code, 0);
  assert.match(unknown.stderr, /No plug called "Toaster"/);
});

test('the schedule switches a plug like a light', async () => {
  assert.equal((await govee('2026-12-04T09:00', 'scan', '--timeout', '300')).code, 0);
  const set = await govee('2026-12-04T09:00', 'schedule', 'set', '--lat', '40.7128', '--lon=-74.006', '--plugs', 'Christmas tree');
  assert.equal(set.code, 0, set.stderr);
  assert.match(set.stdout, /plugs: Christmas tree/);

  cloud.power[PLUG] = 1;
  const day = await govee('2026-12-04T11:00', 'enforce');
  assert.equal(day.code, 0, day.stderr);
  assert.match(day.stdout, /plugs: turned off Christmas tree/);
  assert.equal(cloud.power[PLUG], 0);

  const evening = await govee('2026-12-04T17:00', 'enforce');
  assert.match(evening.stdout, /plugs: turned on Christmas tree/);
  assert.equal(cloud.power[PLUG], 1);

  cloud.power[PLUG] = 0; // switched off by hand
  const later = await govee('2026-12-04T19:00', 'enforce');
  assert.doesNotMatch(later.stdout, /plugs:/);
  assert.equal(cloud.power[PLUG], 0, 'switched on once per evening, then left alone');
});

test('a cloud failure is logged once and never stops the lights', async () => {
  device.state.onOff = 1;
  const bad = { ...env, GOVEE_API_KEY: 'wrong', GOVEE_NOW: '2026-12-05T11:00-05:00' };
  const first = await run(process.execPath, [CLI, 'enforce'], { env: bad });
  assert.match(first.stdout, /outside schedule: turned off/);
  assert.match(first.stdout, /plugs: Christmas tree: Govee rejected the API key/);
  assert.equal(device.state.onOff, 0, 'the light was still switched off');
  const second = await run(process.execPath, [CLI, 'enforce'], { env: { ...bad, GOVEE_NOW: '2026-12-05T11:05-05:00' } });
  assert.doesNotMatch(second.stdout, /plugs:/, 'not logged again');
  const state = JSON.parse(await readFile(join(dir, 'schedule-state.json'), 'utf8'));
  assert.equal(state.lastRun.ok, true);
  assert.match(state.lastRun.message, /plugs not checked/);
});

test('--plugs none takes them out of the schedule', async () => {
  const r = await govee('2026-12-04T09:00', 'schedule', 'set', '--plugs', 'none');
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /plugs:/);
});
