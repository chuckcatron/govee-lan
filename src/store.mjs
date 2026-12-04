// @ts-check
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * @typedef {object} Device
 * @property {string} id
 * @property {string} ip
 * @property {string} sku
 * @property {string} [name]
 * @property {number} [sections]  sections in use, for a string that was shortened
 */

/** Where the device list is kept: $GOVEE_CONFIG, else ~/.config/govee-lan/devices.json */
export function configPath(env = process.env) {
  if (env.GOVEE_CONFIG) return env.GOVEE_CONFIG;
  const base = env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return join(base, 'govee-lan', 'devices.json');
}

/** @param {string} path @returns {Promise<Device[]>} */
export async function loadDevices(path) {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8'));
    return Array.isArray(parsed.devices) ? parsed.devices : [];
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return [];
    throw new Error(`Could not read ${path}: ${/** @type {Error} */ (err).message}`);
  }
}

/**
 * Write via a temp file and rename, so a crash never leaves half a file.
 * @param {string} path
 * @param {Device[]} devices
 */
export async function saveDevices(path, devices) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify({ devices }, null, 2)}\n`, 'utf8');
  await rename(tmp, path);
}

/**
 * Fold a scan into the saved list: update addresses and models, keep names,
 * add new devices. Devices that did not answer are kept.
 * @param {Device[]} saved
 * @param {{ id: string, ip: string, sku: string }[]} found
 * @returns {Device[]}
 */
export function mergeScan(saved, found) {
  const byId = new Map(saved.map((d) => [d.id, { ...d }]));
  for (const f of found) {
    const existing = byId.get(f.id);
    byId.set(f.id, existing ? { ...existing, ip: f.ip, sku: f.sku } : { id: f.id, ip: f.ip, sku: f.sku });
  }
  return [...byId.values()];
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/**
 * Turn the targets typed on the command line into devices. No targets, or
 * "all", means every saved device. A target matches a name (any case), a
 * device id, or an IP address; an IP that is not saved is used as is.
 * @param {Device[]} devices
 * @param {string[]} targets
 * @returns {Device[]}
 */
export function resolveTargets(devices, targets) {
  if (targets.length === 0 || targets.some((t) => t.toLowerCase() === 'all')) return devices;

  /** @type {Map<string, Device>} */
  const chosen = new Map();
  for (const target of targets) {
    const lower = target.toLowerCase();
    const match =
      devices.find((d) => d.name?.toLowerCase() === lower) ??
      devices.find((d) => d.id.toLowerCase() === lower) ??
      devices.find((d) => d.ip === target);
    if (match) {
      chosen.set(match.id, match);
    } else if (IPV4.test(target)) {
      chosen.set(target, { id: target, ip: target, sku: 'unknown' });
    } else {
      const known = devices.map(label).join(', ') || 'none saved yet; run "govee scan"';
      throw new Error(`No device called "${target}". Known: ${known}.`);
    }
  }
  return [...chosen.values()];
}

/** @param {Device} d */
export function label(d) {
  return d.name ?? `${d.sku} ${d.ip}`;
}
