// @ts-check
// Which mode each light is in: Color, White, Scene or Pattern.
//
// A light reports its color or its white temperature over the LAN, but not
// that a scene or a pattern is showing. So those are remembered when this app
// or the govee command starts one, and forgotten when either sets a color or
// a white. A scene started from the Govee app is not seen.
import { readFile } from 'node:fs/promises';
import { writeJson } from './schedule.mjs';

/** @typedef {{ scene?: string, pattern?: string, at: string }} Remembered */
/** @typedef {Record<string, Remembered>} RememberedScenes keyed by lower-case device id */

/**
 * @typedef {{ kind: 'scene', name: string }
 *   | { kind: 'pattern', name: string }
 *   | { kind: 'white', kelvin: number }
 *   | { kind: 'color', color: { r: number, g: number, b: number } }} Mode
 */

/** @param {string} path @returns {Promise<RememberedScenes>} */
export async function loadModes(path) {
  try {
    const data = JSON.parse(await readFile(path, 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch (err) {
    const code = /** @type {NodeJS.ErrnoException} */ (err).code;
    if (code === 'ENOENT' || err instanceof SyntaxError) return {};
    throw err;
  }
}

/**
 * Remember a scene for these lights, or forget it (scene null).
 * @param {string} path
 * @param {string[]} deviceIds
 * @param {string | null} scene
 * @param {Date} [now]
 */
export async function rememberScene(path, deviceIds, scene, now = new Date()) {
  return rememberMode(path, deviceIds, scene ? { scene } : null, now);
}

/**
 * Remember a scene or a pattern for these lights, or forget it (null).
 * @param {string} path
 * @param {string[]} deviceIds
 * @param {{ scene: string } | { pattern: string } | null} what
 * @param {Date} [now]
 */
export async function rememberMode(path, deviceIds, what, now = new Date()) {
  const modes = await loadModes(path);
  let changed = false;
  for (const id of deviceIds.map((i) => i.toLowerCase())) {
    if (what) {
      modes[id] = { ...what, at: now.toISOString() };
      changed = true;
    } else if (id in modes) {
      delete modes[id];
      changed = true;
    }
  }
  if (changed) await writeJson(path, modes);
}

/**
 * The mode to show for a light, or null when it isn't answering.
 * @param {import('./lan.mjs').DeviceStatus | null} status
 * @param {Remembered | undefined} remembered
 * @returns {Mode | null}
 */
export function currentMode(status, remembered) {
  if (remembered?.scene) return { kind: 'scene', name: remembered.scene };
  if (remembered?.pattern) return { kind: 'pattern', name: remembered.pattern };
  if (!status) return null;
  if (status.colorTemInKelvin > 0) return { kind: 'white', kelvin: status.colorTemInKelvin };
  return { kind: 'color', color: status.color };
}
