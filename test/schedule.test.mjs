import assert from 'node:assert/strict';
import { test } from 'node:test';
import { currentWindow, validateSchedule, windowOn } from '../src/schedule.mjs';

process.env.TZ = 'America/New_York';
const nyc = validateSchedule({ latitude: 40.7128, longitude: -74.006 });
const local = (s) => new Date(`${s}-05:00`);

test('the window runs from sunset to midnight', () => {
  const w = windowOn(local('2026-12-04T12:00'), nyc);
  assert.ok(w);
  const published = local('2026-12-04T16:28');
  assert.ok(Math.abs(w.start.getTime() - published.getTime()) <= 90_000, w.start.toString());
  assert.equal(w.end.getTime(), local('2026-12-05T00:00').getTime());
});

test('currentWindow is on between sunset and midnight only', () => {
  assert.equal(currentWindow(local('2026-12-04T15:00'), nyc), null);
  assert.ok(currentWindow(local('2026-12-04T17:00'), nyc));
  assert.ok(currentWindow(local('2026-12-04T23:59'), nyc));
  assert.equal(currentWindow(local('2026-12-05T00:00'), nyc), null);
  assert.equal(currentWindow(local('2026-12-05T09:00'), nyc), null);
});

test('an off time after midnight carries over from yesterday', () => {
  const late = validateSchedule({ ...nyc, offAt: '01:30', sunsetOffsetMinutes: 15 });
  assert.ok(currentWindow(local('2026-12-05T01:00'), late));
  assert.equal(currentWindow(local('2026-12-05T01:30'), late), null);
  assert.equal(currentWindow(local('2026-12-04T16:35'), late), null);
  assert.ok(currentWindow(local('2026-12-04T16:45'), late));
});

test('bad schedules are refused', () => {
  assert.throws(() => validateSchedule({ latitude: 91, longitude: 0 }), RangeError);
  assert.throws(() => validateSchedule({ latitude: 40, longitude: -181 }), RangeError);
  assert.throws(() => validateSchedule({ latitude: 40, longitude: 0, offAt: '24:00' }), RangeError);
  assert.throws(() => validateSchedule({ latitude: 40, longitude: 0, sunsetOffsetMinutes: 2.5 }), RangeError);
});

test('a fixed on time instead of sunset', () => {
  const fixed = validateSchedule({ ...nyc, onAt: '18:30', offAt: '23:00' });
  const w = windowOn(local('2026-12-04T12:00'), fixed);
  assert.equal(w.start.getTime(), local('2026-12-04T18:30').getTime());
  assert.equal(w.end.getTime(), local('2026-12-04T23:00').getTime());
  assert.equal(currentWindow(local('2026-12-04T18:00'), fixed), null);
  assert.ok(currentWindow(local('2026-12-04T22:59'), fixed));

  const overnight = validateSchedule({ ...nyc, onAt: '22:00', offAt: '06:00' });
  assert.ok(currentWindow(local('2026-12-05T05:00'), overnight));
  assert.equal(currentWindow(local('2026-12-05T06:00'), overnight), null);

  assert.throws(() => validateSchedule({ ...nyc, onAt: '7pm' }), RangeError);
  assert.throws(() => validateSchedule({ ...nyc, onAt: '23:00', offAt: '23:00' }), RangeError);
  assert.equal(validateSchedule({ latitude: 1, longitude: 1 }).onAt, 'sunset');
});

test('off at sunrise runs the window overnight to the next morning', () => {
  const dusk = validateSchedule({ ...nyc, offAt: 'sunrise' });
  const w = windowOn(local('2026-12-04T12:00'), dusk);
  // New York sunrise on 5 December 2026 is about 7:05 AM.
  const published = local('2026-12-05T07:05');
  assert.ok(Math.abs(w.end.getTime() - published.getTime()) <= 3 * 60_000, w.end.toString());
  assert.ok(currentWindow(local('2026-12-05T03:00'), dusk), 'still on in the small hours');
  assert.equal(currentWindow(local('2026-12-05T08:00'), dusk), null, 'off after sunrise');
  assert.ok(currentWindow(local('2026-12-05T17:00'), dusk), 'on again the next evening');

  const early = validateSchedule({ ...nyc, offAt: 'sunrise', sunriseOffsetMinutes: -30 });
  const we = windowOn(local('2026-12-04T12:00'), early);
  assert.equal(w.end.getTime() - we.end.getTime(), 30 * 60_000);

  const fixedOn = validateSchedule({ ...nyc, onAt: '05:00', offAt: 'sunrise' });
  const wf = windowOn(local('2026-12-04T12:00'), fixedOn);
  assert.equal(wf.start.getTime(), local('2026-12-04T05:00').getTime());
  assert.ok(wf.end.getTime() - wf.start.getTime() < 3 * 3600_000, 'ends the same morning');

  assert.throws(() => validateSchedule({ ...nyc, offAt: 'dawn' }), /sunrise/);
  assert.throws(() => validateSchedule({ ...nyc, offAt: 'sunrise', sunriseOffsetMinutes: 500 }), /sunrise offset/);
});
