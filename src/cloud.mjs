// @ts-check
// Govee's cloud Developer API (https://developer.govee.com), used for what the
// LAN API can't do: scenes, colors per section of a string, and smart plugs.
// Needs an API key from the Govee Home app (Profile, Settings, Apply for API
// Key). Govee allows about 10,000 requests a day per account, and 10 a minute
// per device.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { promisify } from 'node:util';

export const API_BASE = 'https://openapi.api.govee.com/router/api/v1';
export const KEYCHAIN_SERVICE = 'govee-lan';
export const KEYCHAIN_ACCOUNT = 'api-key';

/** Scene-like capability instances. Each is applied by sending back its own type, instance and value. */
const SCENE_INSTANCES = new Set(['lightScene', 'diyScene', 'snapshot']);

/**
 * @typedef {object} Scene
 * @property {string} name
 * @property {string} type      capability type, e.g. devices.capabilities.dynamic_scene
 * @property {string} instance  lightScene, diyScene or snapshot
 * @property {unknown} value    sent back unchanged to apply the scene
 */

/**
 * @typedef {object} CloudDevice
 * @property {string} id
 * @property {string} sku
 * @property {string} name    the name in the Govee Home app
 * @property {Scene[]} scenes
 * @property {number} [segments]  how many sections of the string take their own color
 */

/**
 * A smart plug: on and off only, through the cloud.
 * @typedef {object} Plug
 * @property {string} id
 * @property {string} sku
 * @property {string} name
 */

/** @typedef {{ fetchedAt: string, devices: CloudDevice[], plugs?: Plug[], warnings: string[] }} SceneCatalog */

/**
 * The API key: $GOVEE_API_KEY, else the macOS Keychain, else a file. Never
 * stored in the repo.
 * @param {{ env?: NodeJS.ProcessEnv, keyFile: string, warn?: (line: string) => void }} options
 * @returns {Promise<string>}
 */
export async function loadApiKey({ env = process.env, keyFile, warn = () => {} }) {
  if (env.GOVEE_API_KEY?.trim()) return env.GOVEE_API_KEY.trim();

  if (process.platform === 'darwin') {
    try {
      const { stdout } = await promisify(execFile)('security', [
        'find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT, '-w',
      ]);
      if (stdout.trim()) return stdout.trim();
    } catch {
      // not in the Keychain
    }
  }

  try {
    const key = (await readFile(keyFile, 'utf8')).trim();
    if (key) {
      if (((await stat(keyFile)).mode & 0o077) !== 0) {
        warn(`${keyFile} can be read by other users. Run: chmod 600 ${keyFile}`);
      }
      return key;
    }
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'ENOENT') throw err;
  }

  throw new Error(
    'No Govee API key. Get one in the Govee Home app (Profile, Settings, Apply for API Key), then save it ' +
      `in the Keychain: security add-generic-password -s ${KEYCHAIN_SERVICE} -a ${KEYCHAIN_ACCOUNT} -w`,
  );
}

/**
 * @param {{ apiKey: string, baseUrl?: string, fetchImpl?: typeof fetch }} options
 */
export function createClient({ apiKey, baseUrl = API_BASE, fetchImpl = fetch }) {
  /**
   * @param {'GET' | 'POST'} method
   * @param {string} path
   * @param {object} [payload]
   * @returns {Promise<any>}
   */
  async function call(method, path, payload) {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'Govee-API-Key': apiKey },
      body: payload ? JSON.stringify({ requestId: randomUUID(), payload }) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    /** @type {any} */
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      // not JSON; handled below
    }
    if (response.status === 401) throw new Error('Govee rejected the API key (401). Check it, or apply for a new one.');
    if (response.status === 429) throw new Error('Govee rate limit reached (429). Wait a minute and try again.');
    const code = body?.code;
    if (!response.ok || body === null || (code !== undefined && code !== 200)) {
      const detail = body?.msg ?? body?.message ?? text.slice(0, 200);
      throw new Error(`Govee cloud ${path} failed: HTTP ${response.status}${code ? `, code ${code}` : ''}: ${detail}`);
    }
    return body;
  }

  return {
    /** @returns {Promise<any[]>} */
    async listDevices() {
      const body = await call('GET', '/user/devices');
      return Array.isArray(body.data) ? body.data : [];
    },
    /** @param {string} sku @param {string} device @returns {Promise<any[]>} */
    async scenes(sku, device) {
      return (await call('POST', '/device/scenes', { sku, device })).payload?.capabilities ?? [];
    },
    /** @param {string} sku @param {string} device @returns {Promise<any[]>} */
    async diyScenes(sku, device) {
      return (await call('POST', '/device/diy-scenes', { sku, device })).payload?.capabilities ?? [];
    },
    /** @param {string} sku @param {string} device @param {Scene} scene */
    async applyScene(sku, device, scene) {
      await call('POST', '/device/control', {
        sku,
        device,
        capability: { type: scene.type, instance: scene.instance, value: scene.value },
      });
    },
    /**
     * Send one capability, e.g. a plug's power or a section color.
     * @param {string} sku @param {string} device
     * @param {{ type: string, instance: string, value: unknown }} capability
     */
    async control(sku, device, capability) {
      await call('POST', '/device/control', { sku, device, capability });
    },
    /**
     * A device's current state, as capability instance → value.
     * @param {string} sku @param {string} device
     * @returns {Promise<Record<string, unknown>>}
     */
    async state(sku, device) {
      const caps = (await call('POST', '/device/state', { sku, device })).payload?.capabilities ?? [];
      return Object.fromEntries(
        caps.filter((/** @type {any} */ c) => typeof c?.instance === 'string').map((/** @type {any} */ c) => [c.instance, c.state?.value]),
      );
    },
  };
}

/** @typedef {ReturnType<typeof createClient>} CloudClient */

/**
 * Pick the scenes out of a list of capabilities.
 * @param {any[]} capabilities
 * @returns {Scene[]}
 */
export function scenesFromCapabilities(capabilities) {
  /** @type {Scene[]} */
  const scenes = [];
  for (const c of capabilities ?? []) {
    if (!SCENE_INSTANCES.has(c?.instance) || typeof c.type !== 'string') continue;
    for (const option of c.parameters?.options ?? []) {
      if (typeof option?.name === 'string' && option.name.trim() && option.value !== undefined) {
        scenes.push({ name: option.name.trim(), type: c.type, instance: c.instance, value: option.value });
      }
    }
  }
  return scenes;
}

/**
 * How many sections take their own color, from the segmentedColorRgb
 * capability's segment range (0–26 means 27). Undefined if it has none.
 * @param {any[]} capabilities
 * @returns {number | undefined}
 */
export function segmentCount(capabilities) {
  const cap = (capabilities ?? []).find((/** @type {any} */ c) => c?.instance === 'segmentedColorRgb');
  const field = (cap?.parameters?.fields ?? []).find((/** @type {any} */ f) => f?.fieldName === 'segment');
  const max = field?.elementRange?.max;
  return Number.isInteger(max) && max >= 0 ? max + 1 : undefined;
}

/**
 * A plug: Govee calls it a socket, or it can only be switched on and off.
 * @param {any} d a device from /user/devices
 */
export function isPlug(d) {
  const caps = Array.isArray(d?.capabilities) ? d.capabilities : [];
  const switchable = caps.some((/** @type {any} */ c) => c?.instance === 'powerSwitch');
  const onlyPower = caps.every((/** @type {any} */ c) => ['powerSwitch', 'online'].includes(c?.instance));
  return switchable && (d?.type === 'devices.types.socket' || onlyPower);
}

/** @param {any[]} capabilities */
function hasScenes(capabilities) {
  return (capabilities ?? []).some(
    (/** @type {any} */ c) => SCENE_INSTANCES.has(c?.instance) || c?.type === 'devices.capabilities.dynamic_scene',
  );
}

/**
 * Fetch every light's scenes: the full scene list, the DIY scenes, and the
 * static scenes and snapshots in the device list. Requests go one at a time to
 * stay inside Govee's rate limits. A light whose lookups fail is kept with
 * what was found, and noted in warnings.
 * @param {CloudClient} client
 * @param {Date} [now]
 * @returns {Promise<SceneCatalog>}
 */
export async function fetchSceneCatalog(client, now = new Date()) {
  /** @type {string[]} */
  const warnings = [];
  /** @type {CloudDevice[]} */
  const devices = [];
  /** @type {Plug[]} */
  const plugs = [];

  for (const d of await client.listDevices()) {
    if (typeof d?.device !== 'string' || typeof d?.sku !== 'string') continue;
    const name = typeof d.deviceName === 'string' && d.deviceName.trim() ? d.deviceName.trim() : `${d.sku} ${d.device}`;
    if (isPlug(d)) {
      plugs.push({ id: d.device, sku: d.sku, name });
      continue;
    }
    if (!hasScenes(d.capabilities)) continue;

    /** @type {Scene[]} */
    const found = [];
    for (const [what, lookup] of /** @type {const} */ ([['scenes', client.scenes], ['DIY scenes', client.diyScenes]])) {
      try {
        found.push(...scenesFromCapabilities(await lookup(d.sku, d.device)));
      } catch (err) {
        warnings.push(`${name}: could not fetch ${what}: ${/** @type {Error} */ (err).message}`);
      }
    }
    found.push(...scenesFromCapabilities(d.capabilities));

    // The same scene can appear in more than one list; keep the first.
    const seen = new Set();
    const scenes = found.filter((s) => {
      const key = `${s.instance}\u0000${s.name.toLowerCase()}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const segments = segmentCount(d.capabilities);
    devices.push({ id: d.device, sku: d.sku, name, scenes, ...(segments ? { segments } : {}) });
  }

  return { fetchedAt: now.toISOString(), devices, plugs, warnings };
}

/**
 * Find a scene by name: an exact match (any case) first, then a single
 * partial match. Scenes beat DIY scenes beat snapshots when names collide.
 * @param {Scene[]} scenes
 * @param {string} query
 * @returns {{ scene: Scene } | { matches: Scene[] }}
 */
export function findScene(scenes, query) {
  const q = query.trim().toLowerCase();
  const order = ['lightScene', 'diyScene', 'snapshot'];
  const sorted = [...scenes].sort((a, b) => order.indexOf(a.instance) - order.indexOf(b.instance));
  const exact = sorted.find((s) => s.name.toLowerCase() === q);
  if (exact) return { scene: exact };
  const partial = sorted.filter((s) => s.name.toLowerCase().includes(q));
  const names = new Set(partial.map((s) => s.name.toLowerCase()));
  if (names.size === 1) return { scene: partial[0] };
  return { matches: partial };
}
