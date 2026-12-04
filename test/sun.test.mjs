import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sunrise, sunset } from '../src/sun.mjs';

// Published sunset times (timeanddate.com / NOAA), in UTC.
const cases = [
  { place: 'New York, June solstice', lat: 40.7128, lon: -74.006, date: { year: 2024, month: 6, day: 21 }, utc: '2024-06-22T00:31Z' },
  { place: 'New York, December solstice', lat: 40.7128, lon: -74.006, date: { year: 2024, month: 12, day: 21 }, utc: '2024-12-21T21:32Z' },
  { place: 'London, June solstice', lat: 51.5074, lon: -0.1278, date: { year: 2024, month: 6, day: 21 }, utc: '2024-06-21T20:21Z' },
  { place: 'Sydney, June solstice', lat: -33.8688, lon: 151.2093, date: { year: 2024, month: 6, day: 21 }, utc: '2024-06-21T06:54Z' },
];

for (const c of cases) {
  test(`sunset: ${c.place}`, () => {
    const got = sunset(c.date, c.lat, c.lon);
    assert.ok(got);
    const minutesOff = Math.abs(got.getTime() - Date.parse(c.utc)) / 60_000;
    assert.ok(minutesOff <= 3, `${got.toISOString()} is ${minutesOff.toFixed(1)} min from ${c.utc}`);
  });
}

test('no sunset in polar summer', () => {
  assert.equal(sunset({ year: 2024, month: 6, day: 21 }, 78.22, 15.65), null);
});

// Published sunrise times, in UTC.
for (const c of [
  { place: 'New York, June solstice', lat: 40.7128, lon: -74.006, date: { year: 2024, month: 6, day: 21 }, utc: '2024-06-21T09:25Z' },
  { place: 'New York, December solstice', lat: 40.7128, lon: -74.006, date: { year: 2024, month: 12, day: 21 }, utc: '2024-12-21T12:16Z' },
  { place: 'London, June solstice', lat: 51.5074, lon: -0.1278, date: { year: 2024, month: 6, day: 21 }, utc: '2024-06-21T03:43Z' },
]) {
  test(`sunrise: ${c.place}`, () => {
    const got = sunrise(c.date, c.lat, c.lon);
    assert.ok(got);
    const minutesOff = Math.abs(got.getTime() - Date.parse(c.utc)) / 60_000;
    assert.ok(minutesOff <= 3, `${got.toISOString()} is ${minutesOff.toFixed(1)} min from ${c.utc}`);
  });
}
