// End to end: the real CLI against a fake light on 127.0.0.1.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { freePort, startFakeDevice } from './fake-device.mjs';

const run = promisify(execFile);
const CLI = fileURLToPath(new URL('../bin/govee.mjs', import.meta.url));

let dir;
let device;
let env;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'govee-cli-'));
  device = await startFakeDevice({ listenPort: await freePort() });
  env = { ...process.env, ...device.env, GOVEE_CONFIG: join(dir, 'devices.json') };
});
after(async () => {
  device.close();
  await rm(dir, { recursive: true, force: true });
});

async function govee(...args) {
  try {
    const { stdout } = await run(process.execPath, [CLI, ...args], { env });
    return { code: 0, stdout };
  } catch (err) {
    return { code: err.code, stdout: err.stdout, stderr: err.stderr };
  }
}

test('scan finds the device and saves it', async () => {
  const { code, stdout } = await govee('scan', '--timeout', '300');
  assert.equal(code, 0);
  assert.match(stdout, /127\.0\.0\.1 {2}H6199 {2}AA:BB:CC:DD:EE:FF:00:11/);
  const saved = JSON.parse(await readFile(env.GOVEE_CONFIG, 'utf8'));
  assert.deepEqual(saved.devices, [{ id: 'AA:BB:CC:DD:EE:FF:00:11', ip: '127.0.0.1', sku: 'H6199' }]);
});

test('a device can be named and then addressed by name', async () => {
  assert.equal((await govee('name', '127.0.0.1', 'Desk lamp')).code, 0);
  const { code, stdout } = await govee('on', 'desk lamp');
  assert.equal(code, 0);
  assert.match(stdout, /^Desk lamp: on, 50%, 4000K$/m);
  assert.equal(device.state.onOff, 1);
});

test('off, brightness, color and temp change the light and report it', async () => {
  assert.match((await govee('off')).stdout, /Desk lamp: off/);
  assert.match((await govee('brightness', '25', 'all')).stdout, /Desk lamp: off, 25%/);
  assert.match((await govee('color', 'blue')).stdout, /rgb\(0, 0, 255\)/);
  assert.match((await govee('temp', '2700')).stdout, /2700K/);
  assert.deepEqual(device.state, { onOff: 0, brightness: 25, color: { r: 0, g: 0, b: 0 }, colorTemInKelvin: 2700 });
});

test('toggle flips the state', async () => {
  assert.match((await govee('toggle')).stdout, /Desk lamp: on/);
  assert.match((await govee('toggle')).stdout, /Desk lamp: off/);
});

test('--json prints the device and its state', async () => {
  const rows = JSON.parse((await govee('status', '--json')).stdout);
  assert.equal(rows[0].name, 'Desk lamp');
  assert.equal(rows[0].status.on, false);
});

test('bad input exits 2 with a message', async () => {
  const brightness = await govee('brightness', '0');
  assert.equal(brightness.code, 2);
  assert.match(brightness.stderr, /1 to 100/);
  const unknown = await govee('on', 'kitchen');
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /No device called "kitchen"/);
  assert.equal((await govee('dance')).code, 2);
});

test('a silent device is reported as not confirmed', async () => {
  const { code, stdout } = await govee('on', '127.0.0.2', '--timeout', '200');
  assert.equal(code, 0);
  assert.match(stdout, /no reply \(command sent, not confirmed\)/);
});
