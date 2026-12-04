// @ts-check
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { sunrise, sunset } from './sun.mjs';

/**
 * @typedef {object} Schedule
 * @property {boolean} enabled
 * @property {number} latitude
 * @property {number} longitude
 * @property {string} onAt                 "sunset", or a local time "HH:MM" to switch on
 * @property {number} sunsetOffsetMinutes  with onAt "sunset": minutes after sunset (negative: before)
 * @property {string} offAt                "sunrise", or a local time "HH:MM" to switch off
 * @property {number} sunriseOffsetMinutes with offAt "sunrise": minutes after sunrise (negative: before)
 * @property {string[]} devices            names, ids or IPs; empty means every saved device
 * @property {string[]} plugs              plug ids; empty means none (plugs go through the cloud)
 */

/**
 * @typedef {object} ScheduleState
 * @property {string} [windowStart]  the on-window the "done" list belongs to
 * @property {string[]} [done]       devices already switched on in that window
 * @property {string[]} [unreachable]
 * @property {string} [plugError]    the last cloud problem with plugs, logged once
 * @property {{ at: string, ok: boolean, message: string }} [lastRun]
 */

/** Kept next to devices.json. */
export function schedulePaths(/** @type {string} */ devicesPath) {
  const dir = dirname(devicesPath);
  return { schedule: join(dir, 'schedule.json'), state: join(dir, 'schedule-state.json') };
}

const HH_MM = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/**
 * Check a schedule and fill in defaults. Throws RangeError on bad values.
 * @param {Partial<Schedule>} input
 * @returns {Schedule}
 */
export function validateSchedule(input) {
  const s = {
    enabled: input.enabled ?? true,
    latitude: Number(input.latitude),
    longitude: Number(input.longitude),
    onAt: input.onAt ?? 'sunset',
    sunsetOffsetMinutes: Number(input.sunsetOffsetMinutes ?? 0),
    offAt: input.offAt ?? '00:00',
    sunriseOffsetMinutes: Number(input.sunriseOffsetMinutes ?? 0),
    devices: input.devices ?? [],
    plugs: input.plugs ?? [],
  };
  if (!(s.latitude >= -90 && s.latitude <= 90)) throw new RangeError('Latitude must be between -90 and 90.');
  if (!(s.longitude >= -180 && s.longitude <= 180)) throw new RangeError('Longitude must be between -180 and 180 (west is negative).');
  for (const [field, what] of /** @type {const} */ ([['sunsetOffsetMinutes', 'sunset'], ['sunriseOffsetMinutes', 'sunrise']])) {
    if (!Number.isInteger(s[field]) || Math.abs(s[field]) > 180) {
      throw new RangeError(`The ${what} offset must be a whole number of minutes, at most 180 either way.`);
    }
  }
  if (typeof s.offAt !== 'string' || (s.offAt !== 'sunrise' && !HH_MM.test(s.offAt))) {
    throw new RangeError('The off time must be "sunrise" or HH:MM, 24-hour, e.g. 00:00 or 23:30.');
  }
  if (typeof s.onAt !== 'string' || (s.onAt !== 'sunset' && !HH_MM.test(s.onAt))) {
    throw new RangeError('The on time must be "sunset" or HH:MM, 24-hour, e.g. 18:30.');
  }
  if (s.onAt !== 'sunset' && s.offAt !== 'sunrise' && minutesOf(s.onAt) === minutesOf(s.offAt)) {
    throw new RangeError('The on and off times are the same.');
  }
  if (!Array.isArray(s.devices) || !s.devices.every((d) => typeof d === 'string')) {
    throw new RangeError('devices must be a list of names.');
  }
  if (!Array.isArray(s.plugs) || !s.plugs.every((d) => typeof d === 'string')) {
    throw new RangeError('plugs must be a list of plug ids.');
  }
  return s;
}

/** @param {string} hhmm */
function minutesOf(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/** @param {string} path @returns {Promise<Schedule | null>} */
export async function loadSchedule(path) {
  const raw = await readJson(path);
  return raw === null ? null : validateSchedule(raw);
}

/** @param {string} path @returns {Promise<ScheduleState>} */
export async function loadState(path) {
  return (await readJson(path)) ?? {};
}

/** @param {string} path @param {unknown} value */
export async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(tmp, path);
}

/** @param {string} path */
async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return null;
    throw new Error(`Could not read ${path}: ${/** @type {Error} */ (err).message}`);
  }
}

/**
 * The on-window that starts on a local calendar date: at sunset plus the
 * offset, or at onAt; until the next sunrise plus its offset, or the next
 * offAt (the next day when offAt is midnight, or earlier than the start).
 * Dates and times are in this computer's time zone.
 * @param {Date} day  any moment on that local date
 * @param {Schedule} s
 * @returns {{ start: Date, end: Date } | null}
 */
export function windowOn(day, s) {
  const y = day.getFullYear();
  const m = day.getMonth();
  const d = day.getDate();
  /** @type {Date} */
  let start;
  if (s.onAt === 'sunset') {
    const set = sunset({ year: y, month: m + 1, day: d }, s.latitude, s.longitude);
    if (!set) return null;
    start = new Date(set.getTime() + s.sunsetOffsetMinutes * 60_000);
  } else {
    const [onH, onM] = s.onAt.split(':').map(Number);
    start = new Date(y, m, d, onH, onM);
  }
  /** @type {Date | undefined} */
  let end;
  if (s.offAt === 'sunrise') {
    // The first sunrise (plus offset) after the start: normally the next morning.
    for (const offset of [0, 1, 2]) {
      const rise = sunrise({ year: y, month: m + 1, day: d + offset }, s.latitude, s.longitude);
      if (!rise) return null;
      const candidate = new Date(rise.getTime() + s.sunriseOffsetMinutes * 60_000);
      if (candidate > start) {
        end = candidate;
        break;
      }
    }
    if (!end) return null;
  } else {
    const [hh, mm] = s.offAt.split(':').map(Number);
    end = new Date(y, m, d, hh, mm);
    if (end <= start) end = new Date(y, m, d + 1, hh, mm);
  }
  return { start, end };
}

/**
 * The window "now" falls in, if any. Yesterday's is checked too, because a
 * window can run past midnight.
 * @param {Date} now
 * @param {Schedule} s
 */
export function currentWindow(now, s) {
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12);
  for (const day of [yesterday, now]) {
    const w = windowOn(day, s);
    if (w && w.start <= now && now < w.end) return w;
  }
  return null;
}
