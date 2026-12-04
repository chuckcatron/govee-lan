// @ts-check
// Messages for the Govee LAN API (devices with "LAN Control" switched on in
// the Govee Home app). Discovery goes to a multicast group on UDP 4001,
// commands go to the device on UDP 4003, and devices answer on UDP 4002.

export const SCAN_ADDRESS = '239.255.255.250';
export const SCAN_PORT = 4001;
export const LISTEN_PORT = 4002;
export const CONTROL_PORT = 4003;

/** @typedef {{ r: number, g: number, b: number }} Rgb */
/** @typedef {{ msg: { cmd: string, data: Record<string, unknown> } }} GoveeMessage */

/** @returns {GoveeMessage} */
export function scanMessage() {
  return { msg: { cmd: 'scan', data: { account_topic: 'reserve' } } };
}

/** @param {boolean} on @returns {GoveeMessage} */
export function turnMessage(on) {
  return { msg: { cmd: 'turn', data: { value: on ? 1 : 0 } } };
}

/** @param {number} percent 1–100 @returns {GoveeMessage} */
export function brightnessMessage(percent) {
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) {
    throw new RangeError('Brightness must be a whole number from 1 to 100.');
  }
  return { msg: { cmd: 'brightness', data: { value: percent } } };
}

/** @param {Rgb} rgb @returns {GoveeMessage} */
export function colorMessage(rgb) {
  return { msg: { cmd: 'colorwc', data: { color: { ...rgb }, colorTemInKelvin: 0 } } };
}

/** @param {number} kelvin 2000–9000 @returns {GoveeMessage} */
export function colorTempMessage(kelvin) {
  if (!Number.isInteger(kelvin) || kelvin < 2000 || kelvin > 9000) {
    throw new RangeError('Color temperature must be a whole number of kelvin from 2000 to 9000.');
  }
  return { msg: { cmd: 'colorwc', data: { color: { r: 0, g: 0, b: 0 }, colorTemInKelvin: kelvin } } };
}

/** @returns {GoveeMessage} */
export function statusMessage() {
  return { msg: { cmd: 'devStatus', data: {} } };
}

/**
 * Parse a datagram from a device. Returns null for anything that is not a
 * Govee reply, so stray traffic on the port is ignored.
 * @param {Buffer | string} payload
 * @returns {{ cmd: string, data: Record<string, any> } | null}
 */
export function parseReply(payload) {
  try {
    const parsed = JSON.parse(payload.toString());
    const msg = parsed?.msg;
    if (msg && typeof msg.cmd === 'string' && msg.data && typeof msg.data === 'object') {
      return { cmd: msg.cmd, data: msg.data };
    }
  } catch {
    // not JSON
  }
  return null;
}

/** @type {Record<string, Rgb>} */
export const NAMED_COLORS = {
  red: { r: 255, g: 0, b: 0 },
  orange: { r: 255, g: 120, b: 0 },
  yellow: { r: 255, g: 200, b: 0 },
  green: { r: 0, g: 255, b: 0 },
  cyan: { r: 0, g: 255, b: 255 },
  blue: { r: 0, g: 0, b: 255 },
  purple: { r: 128, g: 0, b: 255 },
  magenta: { r: 255, g: 0, b: 255 },
  pink: { r: 255, g: 80, b: 150 },
  white: { r: 255, g: 255, b: 255 },
};

/**
 * Accepts a color name, #rgb, #rrggbb (the # is optional) or "r,g,b".
 * @param {string} input
 * @returns {Rgb}
 */
export function parseColor(input) {
  const text = input.trim().toLowerCase();
  const named = NAMED_COLORS[text];
  if (named) return { ...named };

  const triple = text.match(/^(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})$/);
  if (triple) {
    const [r, g, b] = triple.slice(1).map(Number);
    if ([r, g, b].every((v) => v <= 255)) return { r, g, b };
  }

  const hex = text.replace(/^#/, '');
  if (/^[0-9a-f]{3}$/.test(hex)) {
    const [r, g, b] = [...hex].map((c) => parseInt(c + c, 16));
    return { r, g, b };
  }
  if (/^[0-9a-f]{6}$/.test(hex)) {
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
    };
  }

  throw new RangeError(
    `Unknown color "${input}". Use a name (${Object.keys(NAMED_COLORS).join(', ')}), #rrggbb, or r,g,b.`,
  );
}
