// @ts-check
import { sendCommand, statusMany } from './lan.mjs';
import { turnMessage } from './protocol.mjs';

/** @typedef {import('./lan.mjs').LanOptions & { timeoutMs?: number }} ControlOptions */
/** @typedef {Map<string, import('./lan.mjs').DeviceStatus | null>} States */

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Send a command and read every light back. The LAN API never acknowledges a
 * command, so the read-back is the only confirmation.
 * @param {string[]} ips
 * @param {object} message
 * @param {ControlOptions} [options]
 * @returns {Promise<States>}
 */
export async function applyAndRead(ips, message, options = {}) {
  await sendCommand(ips, message, options);
  await sleep(300);
  return statusMany(ips, options);
}

/**
 * Switch lights on or off. A light that answers with the wrong state gets the
 * command once more.
 * @param {string[]} ips
 * @param {boolean} on
 * @param {ControlOptions} [options]
 * @returns {Promise<States>}
 */
export async function setPower(ips, on, options = {}) {
  const states = await applyAndRead(ips, turnMessage(on), options);
  const wrong = ips.filter((ip) => {
    const s = states.get(ip);
    return s && s.on !== on;
  });
  if (wrong.length > 0) {
    await sendCommand(wrong, turnMessage(on), options);
    await sleep(500);
    for (const [ip, s] of await statusMany(wrong, options)) if (s) states.set(ip, s);
  }
  return states;
}
