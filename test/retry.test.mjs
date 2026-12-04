import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { freePort, startFakeDevice } from './fake-device.mjs';

const run = promisify(execFile);
const CLI = fileURLToPath(new URL('../bin/govee.mjs', import.meta.url));

test('on is sent again when the light misses the first command', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'govee-retry-'));
  const device = await startFakeDevice({ listenPort: await freePort(), ignoreTurns: 1 });
  try {
    const env = { ...process.env, ...device.env, GOVEE_CONFIG: join(dir, 'devices.json') };
    const { stdout } = await run(process.execPath, [CLI, 'on', '127.0.0.1'], { env });
    assert.match(stdout, /: on,/);
    assert.equal(device.received.filter((m) => m.cmd === 'turn').length, 2);
  } finally {
    device.close();
    await rm(dir, { recursive: true, force: true });
  }
});
