// End to end: "govee scenes" and "govee scene" against the fake cloud.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { LAMP, STRIP, startFakeCloud } from './fake-cloud.mjs';

const run = promisify(execFile);
const CLI = fileURLToPath(new URL('../bin/govee.mjs', import.meta.url));
let dir;
let cloud;
let env;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'govee-scenes-'));
  cloud = await startFakeCloud();
  env = { ...process.env, GOVEE_CONFIG: join(dir, 'devices.json'), GOVEE_API_BASE: cloud.baseUrl, GOVEE_API_KEY: 'test-key', TZ: 'UTC' };
  const lan = [{ id: LAMP.toLowerCase(), ip: '192.168.1.20', sku: 'H6199' }, { id: STRIP, ip: '192.168.1.21', sku: 'H6110', name: 'Kitchen' }];
  await writeFile(env.GOVEE_CONFIG, JSON.stringify({ devices: lan }));
});
after(async () => {
  await cloud.close();
  await rm(dir, { recursive: true, force: true });
});

async function govee(...args) {
  try {
    const { stdout, stderr } = await run(process.execPath, [CLI, ...args], { env });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return { code: err.code, stdout: err.stdout, stderr: err.stderr };
  }
}

test('before a refresh, listing explains what to do', async () => {
  const r = await govee('scenes');
  assert.equal(r.code, 2);
  assert.match(r.stderr, /govee scenes refresh/);
});

test('refresh saves the scenes and names unnamed lights from the Govee app', async () => {
  const r = await govee('scenes', 'refresh');
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^Living Room \(H6199\): 5 scenes, 1 DIY, 1 snapshots$/m);
  assert.match(r.stdout, /^Kitchen \(H6110\): 1 scenes, 0 DIY, 0 snapshots$/m);
  assert.match(r.stdout, /Named from the Govee app: Living Room/);
  const lan = JSON.parse(await readFile(env.GOVEE_CONFIG, 'utf8')).devices;
  assert.equal(lan[0].name, 'Living Room');
  assert.equal(lan[1].name, 'Kitchen', 'a name you gave is kept');
  const saved = JSON.parse(await readFile(join(dir, 'scenes.json'), 'utf8'));
  assert.equal(saved.devices.length, 2);
});

test('listing works offline from the saved file, and can be filtered', async () => {
  await cloud.close();
  const all = await govee('scenes', 'living room');
  assert.equal(all.code, 0, all.stderr);
  assert.match(all.stdout, /Living Room \(H6199\): 7 scenes/);
  assert.match(all.stdout, /Scenes: Sunrise, Sunset, Sunset Glow, Aurora, Party/);
  assert.match(all.stdout, /DIY: Xmas/);
  assert.match(all.stdout, /Snapshots: Movie night/);
  assert.doesNotMatch(all.stdout, /Kitchen/);
  const found = await govee('scenes', '--find', 'sun');
  assert.match(found.stdout, /Living Room \(H6199\): 3 matching "sun"/);
  assert.match(found.stdout, /Kitchen \(H6110\): 0 matching "sun"/);
  cloud = await startFakeCloud();
  env.GOVEE_API_BASE = cloud.baseUrl;
});

test('a scene goes to every light that has it', async () => {
  const r = await govee('scene', 'aurora');
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^Living Room: Aurora$/m);
  assert.match(r.stdout, /^Kitchen: Aurora$/m);
  const calls = cloud.requests.filter((c) => c.path === '/device/control').map((c) => c.body.payload);
  assert.deepEqual(calls.map((p) => [p.device, p.capability.value]), [[LAMP, { paramId: 4284, id: 3857 }], [STRIP, { paramId: 9, id: 99 }]]);
});

test('a scene only one light has goes to that one; naming another light is an error for it', async () => {
  const quiet = await govee('scene', 'xmas');
  assert.equal(quiet.code, 0);
  assert.equal(quiet.stdout.trim(), 'Living Room: Xmas');
  const loud = await govee('scene', 'xmas', 'kitchen', '192.168.1.20');
  assert.equal(loud.code, 1);
  assert.match(loud.stdout, /Kitchen: no scene called "xmas"/);
  assert.match(loud.stdout, /Living Room: Xmas/);
});

test('ambiguous and unknown names are explained', async () => {
  const sun = await govee('scene', 'sun', 'living room');
  assert.equal(sun.code, 1);
  assert.match(sun.stderr, /matches several scenes: Sunrise, Sunset, Sunset Glow/);
  const none = await govee('scene', 'ocean');
  assert.equal(none.code, 1);
  assert.match(none.stderr, /No light has a scene called "ocean"/);
  const who = await govee('scene', 'aurora', 'garage');
  assert.match(who.stderr, /No light called "garage" in the scene list. Known: Living Room, Kitchen/);
});
