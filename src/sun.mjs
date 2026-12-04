// @ts-check
// Sunset and sunrise from latitude and longitude, offline. This is the "sunrise equation"
// (as given on Wikipedia, after the NOAA and Meeus approximations), good to a
// minute or two away from the poles, which is plenty for lights.

const RAD = Math.PI / 180;
const J2000 = 2451545.0;
const UNIX_EPOCH_JD = 2440587.5;
const DAY_MS = 86_400_000;

/**
 * Sunrise on a local calendar date. See sunset for the arguments.
 * @param {{ year: number, month: number, day: number }} date
 * @param {number} latitude
 * @param {number} longitude
 * @returns {Date | null}
 */
export function sunrise(date, latitude, longitude) {
  return solarEvent(date, latitude, longitude, -1);
}

/**
 * Sunset on a local calendar date.
 * @param {{ year: number, month: number, day: number }} date  month is 1–12
 * @param {number} latitude   degrees, north positive
 * @param {number} longitude  degrees, east positive (the US is negative)
 * @returns {Date | null} null where the sun does not set or rise that day
 */
export function sunset(date, latitude, longitude) {
  return solarEvent(date, latitude, longitude, 1);
}

/**
 * @param {{ year: number, month: number, day: number }} date
 * @param {number} latitude
 * @param {number} longitude
 * @param {1 | -1} side  1 for sunset, -1 for sunrise
 */
function solarEvent(date, latitude, longitude, side) {
  // Days from J2000 to noon UTC on that date, then shifted to solar noon here.
  const n = Date.UTC(date.year, date.month - 1, date.day, 12) / DAY_MS + UNIX_EPOCH_JD - J2000;
  const meanSolarNoon = n - longitude / 360;

  const meanAnomaly = (357.5291 + 0.98560028 * meanSolarNoon) % 360;
  const m = meanAnomaly * RAD;
  const center = 1.9148 * Math.sin(m) + 0.02 * Math.sin(2 * m) + 0.0003 * Math.sin(3 * m);
  const eclipticLongitude = ((meanAnomaly + center + 180 + 102.9372) % 360) * RAD;
  const transit = J2000 + meanSolarNoon + 0.0053 * Math.sin(m) - 0.0069 * Math.sin(2 * eclipticLongitude);

  const sinDeclination = Math.sin(eclipticLongitude) * Math.sin(23.4397 * RAD);
  const cosDeclination = Math.cos(Math.asin(sinDeclination));
  const phi = latitude * RAD;
  const cosHourAngle =
    (Math.sin(-0.833 * RAD) - Math.sin(phi) * sinDeclination) / (Math.cos(phi) * cosDeclination);
  if (cosHourAngle < -1 || cosHourAngle > 1) return null;

  const event = transit + (side * Math.acos(cosHourAngle)) / RAD / 360;
  return new Date(Math.round((event - UNIX_EPOCH_JD) * DAY_MS));
}
