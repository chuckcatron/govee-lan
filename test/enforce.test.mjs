// End to end: "govee enforce" against a fake light, with the clock pinned.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { enforce } from '../src/enforce.mjs';
import { lanOptionsFromEnv } from '../src/lan.mjs';
import { loadSchedule } from '../src/schedule.mjs';
import { freePort, startFakeDevice } from './fake-device.mjs';

const run = promisify(execFile);
const CLI = fileURLToPath(new URL('../bin/govee.mjs', import.meta.url));
let dir;
let device;
let env;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'govee-enforce-'));
  device = await startFakeDevice({ listenPort: await freePort() });
  // GOVEE_NOTIFY=0: no notifications on a Mac running the tests.
  env = { ...process.env, ...device.env, TZ: 'America/New_York', GOVEE_CONFIG: join(dir, 'devices.json'), GOVEE_NOTIFY: '0' };
});
after(async () => {
  device.close();
  await rm(dir, { recursive: true, force: true });
});

async function govee(at, ...args) {
  try {
    const { stdout } = await run(process.execPath, [CLI, ...args], { env: { ...env, GOVEE_NOW: `${at}-05:00` } });
    return { code: 0, stdout };
  } catch (err) {
    return { code: err.code, stdout: err.stdout, stderr: err.stderr };
  }
}

test('setting the schedule', async () => {
  assert.equal((await govee('2026-12-04T09:00', 'scan', '--timeout', '300')).code, 0);
  assert.equal((await govee('2026-12-04T09:00', 'name', '127.0.0.1', 'Desk')).code, 0);
  const shown = await govee('2026-12-04T09:00', 'schedule', 'set', '--lat', '40.7128', '--lon=-74.006');
  assert.equal(shown.code, 0, shown.stderr);
  assert.match(shown.stdout, /on at sunset, off at 00:00, every saved device/);
  assert.match(shown.stdout, /Today: on (04:2[789] PM until 12:00 AM|16:2[789] until 00:00)/);
  assert.match(shown.stdout, /Right now: lights should be off/);
  assert.match(shown.stdout, /Last check: never/);
});

test('a negative longitude without "=" is explained', async () => {
  const r = await govee('2026-12-04T09:00', 'schedule', 'set', '--lat', '40.7', '--lon', '-74.0');
  assert.equal(r.code, 2);
  assert.match(r.stderr, /--lon=/);
});

test('a light on in the daytime is switched off', async () => {
  device.state.onOff = 1;
  const r = await govee('2026-12-04T11:00', 'enforce');
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /outside schedule: turned off Desk/);
  assert.equal(device.state.onOff, 0);
});

test('nothing happens, and nothing is logged, when all is as it should be', async () => {
  const turnsBefore = device.received.filter((m) => m.cmd === 'turn').length;
  const r = await govee('2026-12-04T11:05', 'enforce');
  assert.equal(r.stdout, '');
  assert.equal(device.received.filter((m) => m.cmd === 'turn').length, turnsBefore);
});

test('dry run reports without acting', async () => {
  device.state.onOff = 1;
  const r = await govee('2026-12-04T12:00', 'enforce', '--dry-run');
  assert.match(r.stdout, /would turn off Desk/);
  assert.equal(device.state.onOff, 1);
  device.state.onOff = 0;
});

test('at sunset the light goes on, once', async () => {
  const r = await govee('2026-12-04T16:30', 'enforce');
  assert.match(r.stdout, /sunset: turned on Desk/);
  assert.equal(device.state.onOff, 1);

  device.state.onOff = 0;
  const later = await govee('2026-12-04T20:00', 'enforce');
  assert.equal(later.stdout, '');
  assert.equal(device.state.onOff, 0, 'a light switched off by hand in the evening stays off');
});

test('the next evening it goes on again, and at midnight off', async () => {
  device.state.onOff = 1;
  assert.match((await govee('2026-12-05T00:05', 'enforce')).stdout, /turned off Desk/);
  assert.match((await govee('2026-12-05T18:00', 'enforce')).stdout, /sunset: turned on Desk/);
  assert.equal(device.state.onOff, 1);
});

test('disabled means hands off', async () => {
  assert.match((await govee('2026-12-06T10:00', 'schedule', 'disable')).stdout, /Schedule: DISABLED/);
  device.state.onOff = 1;
  await govee('2026-12-06T10:00', 'enforce');
  assert.equal(device.state.onOff, 1);
  await govee('2026-12-06T10:00', 'schedule', 'enable');
  await govee('2026-12-06T10:00', 'enforce');
  assert.equal(device.state.onOff, 0);
});

test('the last check is shown, and flagged when stale', async () => {
  const fresh = await govee('2026-12-06T10:03', 'schedule');
  assert.match(fresh.stdout, /Last check: 2026-12-06 10:00:00, ok: turned off 1/);
  const stale = await govee('2026-12-06T11:00', 'schedule');
  assert.match(stale.stdout, /60 minutes ago/);
  const state = JSON.parse(await readFile(join(dir, 'schedule-state.json'), 'utf8'));
  assert.equal(state.lastRun.ok, true);
});

test('schedule set changes only what is given', async () => {
  const r = await govee('2026-12-06T10:00', 'schedule', 'set', '--on-at', '18:30', '--off-at', '23:00');
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /on at 18:30, off at 23:00, every saved device/);
  assert.match(r.stdout, /location 40.7128, -74.006/);
  const named = await govee('2026-12-06T10:00', 'schedule', 'set', '--on-at', 'sunset', 'desk');
  assert.match(named.stdout, /on at sunset, off at 23:00, Desk/);
  const rise = await govee('2026-12-06T10:00', 'schedule', 'set', '--off-at', 'Sunrise', '--sunrise-offset=-15');
  assert.match(rise.stdout, /on at sunset, off at sunrise - 15 min, Desk/);
  const all = await govee('2026-12-06T10:00', 'schedule', 'set', '--off-at', '00:00', 'all');
  assert.match(all.stdout, /on at sunset, off at 00:00, every saved device/);
});

/**
 * One check, called directly, with the notifications collected. The times are
 * UTC; with the schedule above (New York, on at sunset, off at midnight) they
 * fall in or out of the window the same way in UTC and in New York.
 * @param {string} at
 * @param {{ dryRun?: boolean, notify?: (message: string) => void }} [extra]
 */
async function check(at, extra = {}) {
  /** @type {string[]} */
  const told = [];
  /** @type {string[]} */
  const logged = [];
  const schedule = await loadSchedule(join(dir, 'schedule.json'));
  assert.ok(schedule);
  await enforce({
    now: new Date(at),
    schedule,
    devicesPath: join(dir, 'devices.json'),
    statePath: join(dir, 'notify-state.json'),
    lan: { ...lanOptionsFromEnv(device.env), timeoutMs: 500 },
    log: (line) => logged.push(line),
    notify: extra.notify ?? ((message) => { told.push(message); }),
    dryRun: extra.dryRun,
  });
  return { told, logged };
}

test('a light that comes on outside the schedule is reported; the scheduled off is not', async () => {
  device.state.onOff = 1;
  const daytime = await check('2026-12-07T16:00:00Z');
  assert.deepEqual(daytime.told, ['Desk came on outside the schedule. It was switched off.']);
  assert.equal(device.state.onOff, 0);

  const evening = await check('2026-12-07T22:00:00Z');
  assert.match(evening.logged.join('\n'), /sunset: turned on Desk/);
  assert.deepEqual(evening.told, []);

  // The first check after the window ends: switched off as planned, quietly.
  const ended = await check('2026-12-08T06:00:00Z');
  assert.match(ended.logged.join('\n'), /outside schedule: turned off Desk/);
  assert.deepEqual(ended.told, []);

  device.state.onOff = 1;
  const night = await check('2026-12-08T07:00:00Z');
  assert.deepEqual(night.told, ['Desk came on outside the schedule. It was switched off.']);
});

test('a dry run tells nobody, and a failed notification does not stop the check', async () => {
  device.state.onOff = 1;
  assert.deepEqual((await check('2026-12-08T07:05:00Z', { dryRun: true })).told, []);
  assert.equal(device.state.onOff, 1);

  const failing = await check('2026-12-08T07:10:00Z', { notify: () => { throw new Error('no notifications here'); } });
  assert.equal(device.state.onOff, 0, 'switched off all the same');
  assert.match(failing.logged.join('\n'), /could not show a notification: no notifications here/);
});
