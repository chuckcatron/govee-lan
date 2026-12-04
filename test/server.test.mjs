// The web UI's server against a fake light and a fake Govee cloud.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { lanOptionsFromEnv } from '../src/lan.mjs';
import { schedulePaths } from '../src/schedule.mjs';
import { createUiServer } from '../src/server.mjs';
import { PLUG, startFakeCloud } from './fake-cloud.mjs';
import { freePort, startFakeDevice } from './fake-device.mjs';

const KEY = 'test-access-key-0123456789abcdef';
const ID = 'AA:BB:CC:DD:EE:FF:00:11';
let dir, device, cloud, server, base;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'govee-ui-'));
  device = await startFakeDevice({ listenPort: await freePort() });
  cloud = await startFakeCloud();
  const devicesPath = join(dir, 'devices.json');
  await writeFile(devicesPath, JSON.stringify({ devices: [{ id: ID, ip: '127.0.0.1', sku: 'H6199', name: 'Desk' }] }));
  await writeFile(join(dir, 'api-key'), 'test-key\n', { mode: 0o600 });
  const paths = schedulePaths(devicesPath);
  await writeFile(paths.schedule, JSON.stringify({ latitude: 40.7128, longitude: -74.006 }));
  server = await createUiServer({
    devicesPath,
    scenesPath: join(dir, 'scenes.json'),
    keyFile: join(dir, 'api-key'),
    schedulePaths: paths,
    accessKey: KEY,
    modesPath: join(dir, 'modes.json'),
    patternsPath: join(dir, 'patterns.json'),
    accessKeyPath: join(dir, 'ui-key'),
    shareLinks: async (key) => [{ kind: 'tailscale', url: `https://macbook.tail1234.ts.net/?key=${key}` }],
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

const post = (path, body, headers = {}) =>
  fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('the page is served with a strict content security policy', async () => {
  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self';/);
  assert.match(await page.text(), /<script src="\/app.js" defer><\/script>/);
  for (const asset of ['/app.js', '/app.css', '/icon.svg']) assert.equal((await fetch(base + asset)).status, 200, asset);
  assert.equal((await fetch(`${base}/../package.json`)).status, 404);
});

test('state lists the light, its status and the schedule', async () => {
  const state = await (await fetch(`${base}/api/state`)).json();
  assert.equal(state.lights.length, 1);
  assert.equal(state.lights[0].name, 'Desk');
  assert.equal(state.lights[0].status.on, false);
  assert.deepEqual(state.lights[0].scenes, []);
  assert.equal(state.schedule.enabled, true);
  assert.equal(state.schedule.offAt, '00:00');
});

test('power, brightness, color and white change the light', async () => {
  const path = (a) => `/api/lights/${encodeURIComponent(ID)}/${a}`;
  assert.equal((await (await post(path('power'), { on: true })).json()).light.status.on, true);
  assert.equal((await (await post(path('brightness'), { value: 30 })).json()).light.status.brightness, 30);
  const colored = (await (await post(path('color'), { color: '#ff8800' })).json()).light;
  assert.deepEqual(colored.status.color, { r: 255, g: 136, b: 0 });
  assert.deepEqual(colored.mode, { kind: 'color', color: { r: 255, g: 136, b: 0 } });
  const white = (await (await post(path('temp'), { kelvin: 2700 })).json()).light;
  assert.equal(white.status.colorTemInKelvin, 2700);
  assert.deepEqual(white.mode, { kind: 'white', kelvin: 2700 });
  const bad = await post(path('brightness'), { value: 0 });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /1 to 100/);
  assert.equal((await post('/api/lights/nope/power', { on: true })).status, 404);
});

test('all off', async () => {
  const result = await (await post('/api/all/power', { on: false })).json();
  assert.equal(result.lights[0].status.on, false);
  assert.equal(device.state.onOff, 0);
});

test('scenes: refresh from the cloud, then apply one', async () => {
  const refreshed = await (await post('/api/devices/refresh', {})).json();
  assert.equal(refreshed.answered, 1, 'the fake light answered the scan');
  assert.deepEqual(refreshed.added, []);
  assert.equal(refreshed.cloud.scenesFor, 2);
  assert.equal(refreshed.cloud.plugs, 1);
  const state = await (await fetch(`${base}/api/state`)).json();
  assert.ok(state.lights[0].scenes.includes('Aurora'));
  const applied = await post(`/api/lights/${encodeURIComponent(ID)}/scene`, { name: 'aurora' });
  assert.equal(applied.status, 200);
  const call = cloud.requests.at(-1);
  assert.equal(call.path, '/device/control');
  assert.deepEqual(call.body.payload.capability.value, { paramId: 4284, id: 3857 });
  assert.deepEqual((await applied.json()).light.mode, { kind: 'scene', name: 'Aurora' });
  const remembered = await (await fetch(`${base}/api/state`)).json();
  assert.deepEqual(remembered.lights[0].mode, { kind: 'scene', name: 'Aurora' }, 'the scene is remembered');

  const white = await post(`/api/lights/${encodeURIComponent(ID)}/temp`, { kelvin: 4000 });
  assert.deepEqual((await white.json()).light.mode, { kind: 'white', kelvin: 4000 }, 'a white ends the scene');
});

test('plugs: listed after a refresh, switched, and put in the schedule', async () => {
  const state = await (await fetch(`${base}/api/state`)).json();
  assert.deepEqual(state.plugs, [{ id: PLUG, name: 'Christmas tree', sku: 'H5083', on: true }]);
  const off = await post(`/api/plugs/${encodeURIComponent(PLUG)}/power`, { on: false });
  assert.equal(off.status, 200);
  assert.equal(cloud.power[PLUG], 0);
  assert.equal((await (await fetch(`${base}/api/state`)).json()).plugs[0].on, false);
  assert.equal((await post('/api/plugs/nope/power', { on: true })).status, 404);

  const saved = await (await post('/api/schedule', { plugs: [PLUG] })).json();
  assert.deepEqual(saved.schedule.plugs, [PLUG]);
  assert.deepEqual((await (await fetch(`${base}/api/state`)).json()).schedule.plugs, [PLUG]);
  assert.equal((await post('/api/schedule', { plugs: ['nope'] })).status, 400);
  await post('/api/schedule', { plugs: [] });
});

test('patterns: saved, applied to one light or all, and shown as its mode', async () => {
  const light = (a) => `/api/lights/${encodeURIComponent(ID)}/${a}`;
  let state = await (await fetch(`${base}/api/state`)).json();
  assert.deepEqual(state.lights[0].sections, { total: 15, inUse: 15 });
  assert.deepEqual(state.patterns, []);

  const saved = await post('/api/patterns', { pattern: { name: 'Candy cane', style: 'alternate', colors: ['#ff0000', '#ffffff'] } });
  assert.equal(saved.status, 200);
  assert.equal((await post('/api/patterns', { pattern: { name: 'candy CANE', colors: ['#ff0000'] }, replaces: 'Other' })).status, 400, 'names are unique');

  // A shortened string: only 10 sections in use.
  assert.deepEqual((await (await post(light('sections'), { count: 10 })).json()).light.sections, { total: 15, inUse: 10 });
  assert.equal((await post(light('sections'), { count: 16 })).status, 400);

  const before = cloud.requests.length;
  const applied = await (await post(light('pattern'), { name: 'candy cane' })).json();
  assert.deepEqual(applied.light.mode, { kind: 'pattern', name: 'Candy cane' });
  assert.equal(cloud.requests.length - before, 2, 'one request per color');
  assert.equal(device.state.onOff, 1, 'switched on first');
  assert.deepEqual(
    Array.from({ length: 10 }, (_, i) => cloud.sections[ID][i]),
    [0xff0000, 0xffffff, 0xff0000, 0xffffff, 0xff0000, 0xffffff, 0xff0000, 0xffffff, 0xff0000, 0xffffff],
  );
  assert.equal(cloud.sections[ID][10], undefined, 'sections past the end are left alone');

  // Rename, then apply to all.
  await post('/api/patterns', { pattern: { name: 'Christmas', style: 'blocks', colors: ['#ff0000', '#00ff00'] }, replaces: 'Candy cane' });
  state = await (await fetch(`${base}/api/state`)).json();
  assert.deepEqual(state.patterns.map((p) => p.name), ['Christmas']);
  const all = await (await post('/api/all/pattern', { name: 'Christmas' })).json();
  assert.deepEqual(all.problems, []);
  assert.deepEqual(all.lights[0].mode, { kind: 'pattern', name: 'Christmas' });
  assert.equal(cloud.sections[ID][0], 0xff0000);
  assert.equal(cloud.sections[ID][9], 0x00ff00);

  // Showing the sections: green up to the last, which is red; past it dark.
  await post(light('showsections'), { count: 10 });
  assert.equal(cloud.sections[ID][8], 0x00ff00);
  assert.equal(cloud.sections[ID][9], 0xff0000);
  assert.equal(cloud.sections[ID][10], 0x000000);

  // A white ends the pattern; deleting works.
  assert.deepEqual((await (await post(light('temp'), { kelvin: 3000 })).json()).light.mode, { kind: 'white', kelvin: 3000 });
  assert.deepEqual((await (await post('/api/patterns/delete', { name: 'christmas' })).json()).patterns, []);
  assert.equal((await post(light('pattern'), { name: 'Christmas' })).status, 400);
  await post(light('sections'), { count: 15 });
  await post(light('power'), { on: false });
});

test('a moving pattern streams over the LAN, and a color stops it first', async () => {
  const light = (a) => `/api/lights/${encodeURIComponent(ID)}/${a}`;
  const razer = () => device.received.filter((m) => m.cmd === 'razer').map((m) => [...Buffer.from(m.data.pt, 'base64')]);
  await post('/api/patterns', { pattern: { name: 'Chase', colors: ['#ff0000', '#ffffff'], motion: 'chase', speed: 5 } });

  const cloudBefore = cloud.requests.length;
  const applied = await (await post(light('pattern'), { name: 'Chase' })).json();
  assert.equal(cloud.requests.length, cloudBefore, 'no cloud requests');
  assert.deepEqual(applied.light.mode, { kind: 'pattern', name: 'Chase' });
  assert.equal(applied.light.moving, true);
  assert.equal(device.state.onOff, 1, 'switched on');
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(razer().some((p) => p[3] === 0xb0 && p[5] === 15), 'frames for all 15 sections');

  // Renaming keeps it moving under the new name.
  await post('/api/patterns', { pattern: { name: 'Run', colors: ['#ff0000', '#ffffff'], motion: 'chase', speed: 5 }, replaces: 'Chase' });
  const state = await (await fetch(`${base}/api/state`)).json();
  assert.deepEqual(state.lights[0].mode, { kind: 'pattern', name: 'Run' });
  assert.equal(state.lights[0].moving, true);

  device.received.length = 0;
  const colored = (await (await post(light('color'), { color: '#0000ff' })).json()).light;
  assert.equal(colored.moving, false);
  assert.deepEqual(colored.mode, { kind: 'color', color: { r: 0, g: 0, b: 255 } });
  const order = device.received.map((m) => (m.cmd === 'razer' && m.data.pt === 'uwABsQAL' ? 'stop' : m.cmd));
  assert.ok(order.indexOf('stop') !== -1 && order.indexOf('stop') < order.indexOf('colorwc'), `stopped before the color: ${order}`);

  await post('/api/patterns/delete', { name: 'Run' });
  await post(light('power'), { on: false });
});

test('the share link comes with a QR code, only for a device let in', async () => {
  const share = await (await fetch(`${base}/api/share`)).json();
  assert.equal(share.links.length, 1);
  assert.equal(share.links[0].kind, 'tailscale');
  assert.equal(share.links[0].url, `https://macbook.tail1234.ts.net/?key=${KEY}`);
  assert.match(share.links[0].svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  const stranger = await fetch(`${base}/api/share`, { headers: { 'X-Forwarded-Host': 'macbook.tail1234.ts.net', 'Tailscale-User-Login': 'someone@example.com' } });
  assert.equal(stranger.status, 401);
});

test('the schedule can be paused from the page', async () => {
  assert.equal((await (await post('/api/schedule', { enabled: false })).json()).schedule.enabled, false);
  assert.equal((await (await fetch(`${base}/api/state`)).json()).schedule.enabled, false);
  await post('/api/schedule', { enabled: true });
});

test('the schedule can be edited from the page', async () => {
  const before = (await (await fetch(`${base}/api/state`)).json()).schedule;
  assert.deepEqual(
    { onAt: before.onAt, offAt: before.offAt, offset: before.sunsetOffsetMinutes, lights: before.lights },
    { onAt: 'sunset', offAt: '00:00', offset: 0, lights: [] },
  );

  const fixed = await (await post('/api/schedule', { onAt: '18:30', offAt: '23:15' })).json();
  assert.equal(fixed.schedule.onAt, '18:30');
  assert.equal(fixed.schedule.offAt, '23:15');
  assert.equal(fixed.schedule.latitude, 40.7128, 'fields not sent are kept');
  const state = (await (await fetch(`${base}/api/state`)).json()).schedule;
  assert.equal(new Date(state.today.start).getHours(), 18);
  assert.equal(new Date(state.today.start).getMinutes(), 30);

  const sunrise = await (await post('/api/schedule', { offAt: 'sunrise', sunriseOffsetMinutes: 30 })).json();
  assert.equal(sunrise.schedule.offAt, 'sunrise');
  assert.equal(sunrise.schedule.sunriseOffsetMinutes, 30);
  const overnight = (await (await fetch(`${base}/api/state`)).json()).schedule;
  assert.ok(Date.parse(overnight.today.end) - Date.parse(overnight.today.start) > 5 * 3600_000);

  const back = await (await post('/api/schedule', { onAt: 'sunset', sunsetOffsetMinutes: -15, offAt: '00:00', lights: [ID] })).json();
  assert.equal(back.schedule.sunsetOffsetMinutes, -15);
  assert.deepEqual(back.schedule.devices, [], 'every light ticked is stored as all');
});

test('bad schedule edits are refused and change nothing', async () => {
  for (const [body, message] of [
    [{ offAt: '25:00' }, /off time/],
    [{ onAt: 'noonish' }, /on time/],
    [{ onAt: '22:00', offAt: '22:00' }, /same/],
    [{ sunsetOffsetMinutes: '15' }, /must be a number/],
    [{ latitude: 95 }, /Latitude/],
    [{ lights: [] }, /at least one/],
    [{ lights: ['nope'] }, /Unknown light/],
  ]) {
    const r = await post('/api/schedule', body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match((await r.json()).error, message);
  }
  const after = (await (await fetch(`${base}/api/state`)).json()).schedule;
  assert.equal(after.sunsetOffsetMinutes, -15);
  assert.equal(after.offAt, '00:00');
});

test('cross-site and non-JSON requests are refused', async () => {
  assert.equal((await post('/api/all/power', { on: true }, { Origin: 'http://evil.example.com' })).status, 403);
  const form = await fetch(`${base}/api/all/power`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'on=true' });
  assert.equal(form.status, 415);
  assert.equal(device.state.onOff, 0);
});

test('the phone link sets the cookie and hides the key', async () => {
  const good = await fetch(`${base}/?key=${KEY}`, { redirect: 'manual' });
  assert.equal(good.status, 303);
  assert.equal(good.headers.get('location'), '/');
  assert.match(good.headers.get('set-cookie'), new RegExp(`^govee_key=${KEY}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict$`));
  assert.equal((await fetch(`${base}/?key=wrong`, { redirect: 'manual' })).status, 401);
});

test('opening the page renews a phone\'s cookie, but not the Mac\'s or a wrong one', async () => {
  const phone = { 'X-Forwarded-Host': 'macbook.tail1234.ts.net', 'X-Forwarded-Proto': 'https' };
  const renewed = await fetch(`${base}/`, { headers: { ...phone, Cookie: `govee_key=${KEY}` } });
  assert.equal(renewed.status, 200);
  assert.match(renewed.headers.get('set-cookie'), new RegExp(`^govee_key=${KEY}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict; Secure$`));

  const api = await fetch(`${base}/api/state`, { headers: { ...phone, Cookie: `govee_key=${KEY}` } });
  assert.equal(api.headers.get('set-cookie'), null, 'only the page renews it');
  const mac = await fetch(`${base}/`);
  assert.equal(mac.headers.get('set-cookie'), null, 'the Mac needs no cookie');
  const stale = await fetch(`${base}/`, { headers: { ...phone, Cookie: 'govee_key=an-old-key-that-was-replaced' } });
  assert.equal(stale.status, 401);
  assert.equal(stale.headers.get('set-cookie'), null, 'an old key is not renewed');
});

test('through an HTTPS proxy the key cookie is marked Secure', async () => {
  const res = await fetch(`${base}/?key=${KEY}`, {
    redirect: 'manual',
    headers: { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'macbook.tail1234.ts.net' },
  });
  assert.equal(res.status, 303);
  assert.match(res.headers.get('set-cookie'), /; Secure$/);
  const relayed = await fetch(`${base}/api/state`, { headers: { 'X-Forwarded-Host': 'macbook.tail1234.ts.net', 'Tailscale-User-Login': 'someone@example.com' } });
  assert.equal(relayed.status, 401);
});

test('remove all phones: only from the Mac, and old keys stop working', async () => {
  const phone = { 'X-Forwarded-Host': 'macbook.tail1234.ts.net', Cookie: `govee_key=${KEY}` };
  assert.equal((await (await fetch(`${base}/api/state`)).json()).thisMac, true);
  assert.equal((await (await fetch(`${base}/api/state`, { headers: phone })).json()).thisMac, false);

  const fromPhone = await post('/api/phones/reset', {}, phone);
  assert.equal(fromPhone.status, 403, 'a phone cannot lock everyone out');
  assert.equal((await fetch(`${base}/api/state`, { headers: phone })).status, 200, 'and nothing changed');

  const fromMac = await post('/api/phones/reset', {});
  assert.equal(fromMac.status, 200);
  assert.equal((await fetch(`${base}/api/state`, { headers: phone })).status, 401, 'the old cookie is refused');
  assert.equal((await fetch(`${base}/?key=${KEY}`, { redirect: 'manual' })).status, 401, 'the old link is refused');

  const newKey = (await readFile(join(dir, 'ui-key'), 'utf8')).trim();
  assert.notEqual(newKey, KEY);
  const share = await (await fetch(`${base}/api/share`)).json();
  assert.equal(share.links[0].url, `https://macbook.tail1234.ts.net/?key=${newKey}`, 'Add a phone uses the new key');
  const back = await fetch(`${base}/api/state`, { headers: { ...phone, Cookie: `govee_key=${newKey}` } });
  assert.equal(back.status, 200, 'a phone with the new key gets in');
});

test('refresh devices finds a new light even when the cloud fails', async () => {
  const devicesPath = join(dir, 'devices.json');
  await writeFile(devicesPath, JSON.stringify({ devices: [] }));
  await writeFile(join(dir, 'api-key'), 'wrong-key\n', { mode: 0o600 });
  const r = await (await post('/api/devices/refresh', {})).json();
  assert.equal(r.answered, 1);
  assert.equal(r.added.length, 1, 'the light is new again');
  assert.match(r.cloud.error, /rejected the API key/);
  const saved = JSON.parse(await readFile(devicesPath, 'utf8')).devices;
  assert.equal(saved[0].id, ID, 'saved anyway');
});
