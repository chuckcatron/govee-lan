// @ts-check
import { readFile } from 'node:fs/promises';
import { writeJson } from './schedule.mjs';

/** @typedef {import('./cloud.mjs').SceneCatalog} SceneCatalog */
/** @typedef {import('./cloud.mjs').CloudDevice} CloudDevice */
/** @typedef {import('./store.mjs').Device} Device */

/** @param {string} path @returns {Promise<SceneCatalog | null>} */
export async function loadCatalog(path) {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8'));
    return Array.isArray(parsed?.devices) ? parsed : null;
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return null;
    throw new Error(`Could not read ${path}: ${/** @type {Error} */ (err).message}`);
  }
}

/** @param {string} path @param {SceneCatalog} catalog */
export function saveCatalog(path, catalog) {
  return writeJson(path, catalog);
}

/**
 * The cloud and the LAN report the same device id; match them case-blind.
 * @param {string} id
 */
const idKey = (id) => id.toLowerCase();

/**
 * Give saved LAN devices without a name the name they have in the Govee app.
 * @param {Device[]} lanDevices
 * @param {SceneCatalog} catalog
 * @returns {{ devices: Device[], named: string[] }}
 */
export function adoptCloudNames(lanDevices, catalog) {
  const cloudById = new Map(catalog.devices.map((c) => [idKey(c.id), c]));
  const taken = new Set(lanDevices.filter((d) => d.name).map((d) => d.name?.toLowerCase()));
  /** @type {string[]} */
  const named = [];
  const devices = lanDevices.map((d) => {
    const cloud = cloudById.get(idKey(d.id));
    if (d.name || !cloud || cloud.name.toLowerCase() === 'all' || taken.has(cloud.name.toLowerCase())) return d;
    taken.add(cloud.name.toLowerCase());
    named.push(cloud.name);
    return { ...d, name: cloud.name };
  });
  return { devices, named };
}

/**
 * The name to show: the LAN name if one is set, else the Govee app name.
 * @param {CloudDevice} c
 * @param {Device[]} lanDevices
 */
export function displayName(c, lanDevices) {
  return lanDevices.find((d) => idKey(d.id) === idKey(c.id))?.name ?? c.name;
}

/**
 * Lights in the scene list matching the command-line targets: a LAN name or
 * IP, a Govee app name, or a device id. None, or "all", means every light.
 * @param {SceneCatalog} catalog
 * @param {Device[]} lanDevices
 * @param {string[]} targets
 * @returns {CloudDevice[]}
 */
export function pickCloudDevices(catalog, lanDevices, targets) {
  if (targets.length === 0 || targets.some((t) => t.toLowerCase() === 'all')) return catalog.devices;
  /** @type {Map<string, CloudDevice>} */
  const chosen = new Map();
  for (const target of targets) {
    const lower = target.toLowerCase();
    const lan = lanDevices.find((d) => d.name?.toLowerCase() === lower || d.ip === target || idKey(d.id) === lower);
    const match = catalog.devices.find(
      (c) => (lan && idKey(c.id) === idKey(lan.id)) || c.name.toLowerCase() === lower || idKey(c.id) === lower,
    );
    if (!match) {
      const known = catalog.devices.map((c) => displayName(c, lanDevices)).join(', ') || 'none';
      throw new Error(`No light called "${target}" in the scene list. Known: ${known}.`);
    }
    chosen.set(match.id, match);
  }
  return [...chosen.values()];
}

const GROUPS = /** @type {const} */ ([
  ['lightScene', 'Scenes'],
  ['diyScene', 'DIY'],
  ['snapshot', 'Snapshots'],
]);

/**
 * A readable listing of one light's scenes, wrapped to the terminal.
 * @param {CloudDevice} device
 * @param {string} name
 * @param {string} [find]  only scenes whose name contains this
 * @param {number} [width]
 */
export function formatScenes(device, name, find, width = 80) {
  const needle = find?.toLowerCase();
  const scenes = needle ? device.scenes.filter((s) => s.name.toLowerCase().includes(needle)) : device.scenes;
  const lines = [`${name} (${device.sku}): ${scenes.length} ${needle ? `matching "${find}"` : 'scenes'}`];
  for (const [instance, title] of GROUPS) {
    const names = scenes.filter((s) => s.instance === instance).map((s) => s.name);
    if (names.length === 0) continue;
    const prefix = `  ${title}: `;
    let line = prefix;
    for (const [i, n] of names.entries()) {
      const piece = `${n}${i < names.length - 1 ? ',' : ''}`;
      if (line.length > prefix.length && line.length + 1 + piece.length > width) {
        lines.push(line);
        line = ' '.repeat(prefix.length) + piece;
      } else {
        line += line.length > prefix.length ? ` ${piece}` : piece;
      }
    }
    lines.push(line);
  }
  return lines.join('\n');
}
