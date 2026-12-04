// @ts-check
// The web UI: a small HTTP server with a JSON API and a static page.
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAnimator } from './animator.mjs';
import { COOKIE, authorize, isAllowedHost, isFromThisMac, isHttps, keyMatches, readCookie, replaceKey, requestFacts, requestedHost } from './auth.mjs';
import { createClient, findScene, loadApiKey, fetchSceneCatalog } from './cloud.mjs';
import { applyAndRead, setPower } from './control.mjs';
import { scan, statusMany } from './lan.mjs';
import { brightnessMessage, colorMessage, colorTempMessage, parseColor } from './protocol.mjs';
import { currentMode, loadModes, rememberMode, rememberScene } from './modes.mjs';
import { applyPattern, findPattern, isMoving, loadPatterns, savePatterns, showSections, validatePattern } from './patterns.mjs';
import { plugsOf, readPlug, setPlug } from './plugs.mjs';
import { encodeQr, qrSvg } from './qr.mjs';
import { currentWindow, loadSchedule, loadState, validateSchedule, windowOn, writeJson } from './schedule.mjs';
import { adoptCloudNames, loadCatalog, saveCatalog } from './scenes.mjs';
import { label, loadDevices, mergeScan, resolveTargets, saveDevices } from './store.mjs';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const STATIC = /** @type {const} */ ({
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
});

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
    "base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store',
};

/** How long a phone stays let in without opening the page: a year. */
const COOKIE_MAX_AGE = 365 * 24 * 3600;

/**
 * The cookie that lets a phone in.
 * @param {string} key
 * @param {import('node:http').IncomingMessage} req
 */
function keyCookie(key, req) {
  return `${COOKIE}=${encodeURIComponent(key)}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; SameSite=Strict${isHttps(req) ? '; Secure' : ''}`;
}

class HttpError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * @typedef {object} UiOptions
 * @property {string} devicesPath
 * @property {string} scenesPath
 * @property {string} keyFile         the Govee API key file
 * @property {{ schedule: string, state: string }} schedulePaths
 * @property {string} accessKey       the phone key
 * @property {string} [accessKeyPath] its file, so "Remove all phones" can replace it
 * @property {string} modesPath       remembered scenes and patterns (modes.json)
 * @property {string} patternsPath    saved color patterns (patterns.json)
 * @property {(accessKey: string) => Promise<import('./network.mjs').ShareLink[]>} [shareLinks]  links that let a phone in
 * @property {import('./control.mjs').ControlOptions} lan
 * @property {string} [apiBase]
 * @property {() => Date} [clock]
 * @property {(line: string) => void} [log]
 */

/** @param {UiOptions} options */
export async function createUiServer(options) {
  const clock = options.clock ?? (() => new Date());
  // Replaced by "Remove all phones".
  let accessKey = options.accessKey;
  /** @type {Map<string, Buffer>} */
  const files = new Map();
  for (const [route, [file]] of Object.entries(STATIC)) files.set(route, await readFile(join(PUBLIC_DIR, file)));

  // One LAN conversation at a time: lights always answer on UDP 4002, so two
  // overlapping status reads could take each other's replies.
  let chain = Promise.resolve();
  /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
  function exclusive(fn) {
    const run = chain.then(fn, fn);
    chain = run.then(() => undefined, () => undefined);
    return run;
  }

  // Plug states, kept 2 minutes: they come from Govee's cloud, which allows
  // about 10,000 requests a day, and an open page asks every 20 seconds.
  /** @type {Map<string, { on: boolean | null, at: number }>} */
  const plugCache = new Map();
  const PLUG_CACHE_MS = 120_000;

  /** @param {import('./cloud.mjs').Plug[]} plugs */
  async function plugViews(plugs) {
    if (plugs.length === 0) return [];
    /** @type {Awaited<ReturnType<typeof cloud>> | null} */
    let client = null;
    const views = [];
    for (const plug of plugs) {
      let cached = plugCache.get(plug.id);
      if (!cached || Date.now() - cached.at > PLUG_CACHE_MS) {
        let on = null;
        try {
          client ??= await cloud();
          on = await readPlug(client, plug);
        } catch {
          on = null;
        }
        cached = { on, at: Date.now() };
        plugCache.set(plug.id, cached);
      }
      views.push({ id: plug.id, name: plug.name, sku: plug.sku, on: cached.on });
    }
    return views;
  }

  async function cloud() {
    try {
      const apiKey = await loadApiKey({ keyFile: options.keyFile });
      return createClient({ apiKey, baseUrl: options.apiBase });
    } catch (err) {
      throw new HttpError(400, /** @type {Error} */ (err).message);
    }
  }

  // Moving patterns: every light whose remembered pattern moves, streamed
  // over the LAN. Frames are only sent, never answered, so they don't need
  // exclusive(); the state checks are answered, so they do.
  const animator = createAnimator({
    controlPort: options.lan.controlPort,
    log: options.log,
    status: (ips) => exclusive(() => statusMany(ips, { ...options.lan, timeoutMs: 1000 })),
    load: async () => {
      const [devices, modes, patterns, catalog] = await Promise.all([
        loadDevices(options.devicesPath),
        loadModes(options.modesPath),
        loadPatterns(options.patternsPath),
        loadCatalog(options.scenesPath),
      ]);
      /** @type {import('./animator.mjs').Moving[]} */
      const moving = [];
      for (const d of devices) {
        const name = modes[d.id.toLowerCase()]?.pattern;
        const pattern = name ? findPattern(patterns, name) : undefined;
        const sections = sectionsOf(d, catalog);
        if (pattern && isMoving(pattern) && sections) moving.push({ id: d.id, ip: d.ip, pattern, inUse: sections.inUse, total: sections.total });
      }
      return moving;
    },
  });

  /**
   * Before anything else is shown on a moving light, stop the motion, so the
   * new color isn't lost when the stream ends.
   * @param {import('./store.mjs').Device} d
   */
  async function stopMoving(d) {
    if (!animator.isMoving(d.id)) return;
    await rememberMode(options.modesPath, [d.id], null);
    await animator.sync();
    await new Promise((r) => setTimeout(r, 300));
  }

  /** @param {string} id */
  async function deviceById(id) {
    const device = (await loadDevices(options.devicesPath)).find((d) => d.id === id);
    if (!device) throw new HttpError(404, 'No such light. Reload the page.');
    return device;
  }

  /**
   * How many sections a light has, and how many are in use. Null when it
   * can't take a color per section (or scenes haven't been refreshed).
   * @param {import('./store.mjs').Device} d
   * @param {import('./cloud.mjs').SceneCatalog | null} catalog
   */
  function sectionsOf(d, catalog) {
    const total = catalog?.devices.find((c) => c.id.toLowerCase() === d.id.toLowerCase())?.segments;
    if (!total) return null;
    const inUse = Number.isInteger(d.sections) && /** @type {number} */ (d.sections) >= 1 ? Math.min(total, /** @type {number} */ (d.sections)) : total;
    return { total, inUse };
  }

  /**
   * @param {import('./store.mjs').Device} d
   * @param {import('./lan.mjs').DeviceStatus | null} status
   * @param {import('./modes.mjs').RememberedScenes} modes
   * @param {import('./cloud.mjs').SceneCatalog | null} catalog
   */
  const lightView = (d, status, modes, catalog) => ({
    id: d.id,
    name: label(d),
    sku: d.sku,
    ip: d.ip,
    status,
    mode: currentMode(status, modes[d.id.toLowerCase()]),
    sections: sectionsOf(d, catalog),
    moving: animator.isMoving(d.id),
  });

  /**
   * Switch a light on and lay a pattern along it. A still pattern goes
   * through the cloud; a moving one is streamed from here.
   * @param {import('./store.mjs').Device} d
   * @param {import('./patterns.mjs').Pattern} pattern
   * @param {import('./cloud.mjs').SceneCatalog | null} catalog
   * @param {() => Promise<import('./cloud.mjs').CloudClient>} client
   */
  async function patternOn(d, pattern, catalog, client) {
    const sections = sectionsOf(d, catalog);
    if (!sections) throw new HttpError(400, `${label(d)} can't take a color per section, or scenes need a refresh.`);
    await exclusive(() => setPower([d.ip], true, { ...options.lan, timeoutMs: 1500 }));
    await animator.wake([d.ip]);
    if (isMoving(pattern)) {
      await rememberMode(options.modesPath, [d.id], { pattern: pattern.name }, clock());
      await animator.sync();
      return;
    }
    await stopMoving(d);
    await applyPattern(await client(), { sku: d.sku, id: d.id }, pattern, sections.inUse);
    await rememberMode(options.modesPath, [d.id], { pattern: pattern.name }, clock());
  }

  /** The cloud client, made once, on first use. */
  function lazyCloud() {
    /** @type {Promise<import('./cloud.mjs').CloudClient> | null} */
    let made = null;
    return () => (made ??= cloud());
  }

  /** @param {import('./auth.mjs').RequestFacts} facts */
  async function state(facts) {
    const devices = await loadDevices(options.devicesPath);
    const states = await exclusive(() => statusMany(devices.map((d) => d.ip), { ...options.lan, timeoutMs: 1200 }));
    const catalog = await loadCatalog(options.scenesPath);
    const modes = await loadModes(options.modesPath);
    const scenesById = new Map((catalog?.devices ?? []).map((c) => [c.id.toLowerCase(), c.scenes]));

    const schedule = await loadSchedule(options.schedulePaths.schedule);
    let scheduleView = null;
    if (schedule) {
      const now = clock();
      const today = windowOn(now, schedule);
      const runState = await loadState(options.schedulePaths.state);
      // Lights in the schedule, as ids, so the page can tick them. Empty: all.
      /** @type {string[]} */
      let lightIds = [];
      try {
        lightIds = schedule.devices.length ? resolveTargets(devices, schedule.devices).map((d) => d.id) : [];
      } catch {
        lightIds = [];
      }
      scheduleView = {
        enabled: schedule.enabled,
        onAt: schedule.onAt,
        offAt: schedule.offAt,
        sunsetOffsetMinutes: schedule.sunsetOffsetMinutes,
        sunriseOffsetMinutes: schedule.sunriseOffsetMinutes,
        latitude: schedule.latitude,
        longitude: schedule.longitude,
        lights: lightIds,
        plugs: schedule.plugs,
        today: today && { start: today.start.toISOString(), end: today.end.toISOString() },
        active: Boolean(currentWindow(now, schedule)),
        lastRun: runState.lastRun ?? null,
      };
    }

    return {
      lights: devices.map((d) => ({
        ...lightView(d, states.get(d.ip) ?? null, modes, catalog),
        scenes: [...new Set((scenesById.get(d.id.toLowerCase()) ?? []).map((s) => s.name))],
      })),
      plugs: await plugViews(plugsOf(catalog)),
      patterns: await loadPatterns(options.patternsPath),
      scenesFetchedAt: catalog?.fetchedAt ?? null,
      schedule: scheduleView,
      // Only the Mac itself may remove all phones, so only it shows the button.
      thisMac: isFromThisMac(facts),
    };
  }

  /**
   * @param {string} id
   * @param {string} action
   * @param {any} body
   */
  async function act(id, action, body) {
    const d = await deviceById(id);
    const lan = { ...options.lan, timeoutMs: 1500 };
    /** @type {Map<string, import('./lan.mjs').DeviceStatus | null>} */
    let states;
    switch (action) {
      case 'power':
        if (typeof body.on !== 'boolean') throw new HttpError(400, 'on must be true or false');
        states = await exclusive(() => setPower([d.ip], body.on, lan));
        if (body.on) await animator.wake([d.ip]);
        break;
      case 'brightness':
        states = await exclusive(() => applyAndRead([d.ip], brightnessMessage(Number(body.value)), lan));
        break;
      case 'color':
        await stopMoving(d);
        states = await exclusive(() => applyAndRead([d.ip], colorMessage(parseColor(String(body.color ?? ''))), lan));
        await rememberScene(options.modesPath, [d.id], null);
        break;
      case 'temp':
        await stopMoving(d);
        states = await exclusive(() => applyAndRead([d.ip], colorTempMessage(Number(body.kelvin)), lan));
        await rememberScene(options.modesPath, [d.id], null);
        break;
      case 'scene': {
        const catalog = await loadCatalog(options.scenesPath);
        const entry = catalog?.devices.find((c) => c.id.toLowerCase() === d.id.toLowerCase());
        if (!entry) throw new HttpError(400, 'No saved scenes for this light. Refresh scenes first.');
        const found = findScene(entry.scenes, String(body.name ?? ''));
        if (!('scene' in found)) throw new HttpError(400, `No single scene called "${body.name}".`);
        const client = await cloud();
        await stopMoving(d);
        await client.applyScene(entry.sku, entry.id, found.scene);
        await rememberScene(options.modesPath, [d.id], found.scene.name, clock());
        await new Promise((r) => setTimeout(r, 1000));
        states = await exclusive(() => statusMany([d.ip], lan));
        break;
      }
      case 'pattern': {
        const pattern = findPattern(await loadPatterns(options.patternsPath), String(body.name ?? ''));
        if (!pattern) throw new HttpError(400, `No pattern called "${body.name}".`);
        await patternOn(d, pattern, await loadCatalog(options.scenesPath), lazyCloud());
        states = await exclusive(() => statusMany([d.ip], lan));
        break;
      }
      case 'sections':
      case 'showsections': {
        const sections = sectionsOf(d, await loadCatalog(options.scenesPath));
        if (!sections) throw new HttpError(400, `${label(d)} can't take a color per section, or scenes need a refresh.`);
        const count = Number(body.count);
        if (!Number.isInteger(count) || count < 1 || count > sections.total) {
          throw new HttpError(400, `The number of sections must be 1 to ${sections.total}.`);
        }
        if (action === 'sections') {
          const devices = await loadDevices(options.devicesPath);
          await saveDevices(options.devicesPath, devices.map((x) => (x.id === d.id ? { ...x, sections: count } : x)));
          d.sections = count;
          await animator.sync();
        } else {
          await stopMoving(d);
          await exclusive(() => setPower([d.ip], true, lan));
          await showSections(await cloud(), { sku: d.sku, id: d.id }, count, sections.total);
          await rememberMode(options.modesPath, [d.id], null);
        }
        states = await exclusive(() => statusMany([d.ip], lan));
        break;
      }
      default:
        throw new HttpError(404, 'Unknown action.');
    }
    return { light: lightView(d, states.get(d.ip) ?? null, await loadModes(options.modesPath), await loadCatalog(options.scenesPath)) };
  }

  /**
   * Lights remembered as showing one pattern now show it under its new name.
   * @param {string} from  lower case
   * @param {string} to
   */
  async function renameRemembered(from, to) {
    const modes = await loadModes(options.modesPath);
    const ids = Object.keys(modes).filter((id) => modes[id].pattern?.toLowerCase() === from);
    if (ids.length > 0) await rememberMode(options.modesPath, ids, { pattern: to }, clock());
  }

  /**
   * Show what one light shows on every other light: its color or white, its
   * scene or pattern, and its brightness. A light that can't show it (a scene
   * its model doesn't have, a pattern on a light without sections) is left
   * alone and named in `skipped`.
   * @param {string} id
   */
  async function copyToAll(id) {
    const from = await deviceById(id);
    const lan = { ...options.lan, timeoutMs: 1500 };
    const status = (await exclusive(() => statusMany([from.ip], lan))).get(from.ip) ?? null;
    if (!status) throw new HttpError(400, `${label(from)} isn't answering, so there is nothing to copy.`);
    if (!status.on) throw new HttpError(400, `${label(from)} is off. Switch it on, then copy.`);
    const mode = /** @type {import('./modes.mjs').Mode} */ (currentMode(status, (await loadModes(options.modesPath))[from.id.toLowerCase()]));
    const catalog = await loadCatalog(options.scenesPath);
    const devices = await loadDevices(options.devicesPath);
    const others = devices.filter((d) => d.id !== from.id);

    /** @type {import('./patterns.mjs').Pattern | undefined} */
    let pattern;
    /** @param {import('./store.mjs').Device} d */
    const sceneOf = (d) => {
      if (mode.kind !== 'scene') return undefined;
      const entry = catalog?.devices.find((c) => c.id.toLowerCase() === d.id.toLowerCase());
      const found = entry ? findScene(entry.scenes, mode.name) : null;
      // Only the same name: a near match on another model could be anything.
      return entry && found && 'scene' in found && found.scene.name.toLowerCase() === mode.name.toLowerCase()
        ? { entry, scene: found.scene }
        : undefined;
    };
    let takers = others;
    if (mode.kind === 'pattern') {
      pattern = findPattern(await loadPatterns(options.patternsPath), mode.name);
      if (!pattern) throw new HttpError(400, `The pattern "${mode.name}" no longer exists.`);
      takers = others.filter((d) => sectionsOf(d, catalog));
    } else if (mode.kind === 'scene') {
      takers = others.filter((d) => sceneOf(d));
    }
    const skipped = others.filter((d) => !takers.includes(d)).map(label);
    /** @type {string[]} */
    const problems = [];
    /** @type {Set<string>} */
    const failed = new Set();

    if (takers.length > 0) {
      const ips = takers.map((d) => d.ip);
      await exclusive(() => setPower(ips, true, lan));
      if (mode.kind === 'color' || mode.kind === 'white') {
        for (const d of takers) await stopMoving(d);
        const message = mode.kind === 'white' ? colorTempMessage(mode.kelvin) : colorMessage(mode.color);
        await exclusive(() => applyAndRead(ips, message, lan));
        await rememberMode(options.modesPath, takers.map((d) => d.id), null);
      } else {
        const client = lazyCloud();
        for (const d of takers) {
          try {
            if (pattern) {
              await patternOn(d, pattern, catalog, client);
            } else {
              const found = /** @type {NonNullable<ReturnType<typeof sceneOf>>} */ (sceneOf(d));
              const c = await client();
              await stopMoving(d);
              await c.applyScene(found.entry.sku, found.entry.id, found.scene);
              await rememberScene(options.modesPath, [d.id], found.scene.name, clock());
            }
          } catch (err) {
            failed.add(d.id);
            problems.push(`${label(d)}: ${/** @type {Error} */ (err).message}`);
          }
        }
      }
      await exclusive(() => applyAndRead(ips, brightnessMessage(Math.max(1, Math.min(100, status.brightness))), lan));
    }

    const states = await exclusive(() => statusMany(devices.map((d) => d.ip), lan));
    const modes = await loadModes(options.modesPath);
    return {
      lights: devices.map((d) => lightView(d, states.get(d.ip) ?? null, modes, catalog)),
      copied: takers.filter((d) => !failed.has(d.id)).map(label),
      skipped,
      problems,
    };
  }

  /** @param {string} path @param {any} body */
  async function route(path, body) {
    const copy = path.match(/^\/api\/lights\/([^/]+)\/copy$/);
    if (copy) return copyToAll(decodeURIComponent(copy[1]));
    const light = path.match(/^\/api\/lights\/([^/]+)\/([a-z]+)$/);
    if (light) return act(decodeURIComponent(light[1]), light[2], body);

    const plugAction = path.match(/^\/api\/plugs\/([^/]+)\/power$/);
    if (plugAction) {
      if (typeof body.on !== 'boolean') throw new HttpError(400, 'on must be true or false');
      const id = decodeURIComponent(plugAction[1]);
      const plug = plugsOf(await loadCatalog(options.scenesPath)).find((p) => p.id === id);
      if (!plug) throw new HttpError(404, 'No such plug. Reload the page.');
      await setPlug(await cloud(), plug, body.on);
      plugCache.set(plug.id, { on: body.on, at: Date.now() });
      return { plug: { id: plug.id, name: plug.name, sku: plug.sku, on: body.on } };
    }
    if (path === '/api/all/power') {
      if (typeof body.on !== 'boolean') throw new HttpError(400, 'on must be true or false');
      const devices = await loadDevices(options.devicesPath);
      const states = await exclusive(() => setPower(devices.map((d) => d.ip), body.on, { ...options.lan, timeoutMs: 1500 }));
      if (body.on) await animator.wake(devices.map((d) => d.ip));
      const modes = await loadModes(options.modesPath);
      const catalog = await loadCatalog(options.scenesPath);
      return { lights: devices.map((d) => lightView(d, states.get(d.ip) ?? null, modes, catalog)) };
    }
    if (path === '/api/all/pattern') {
      const pattern = findPattern(await loadPatterns(options.patternsPath), String(body.name ?? ''));
      if (!pattern) throw new HttpError(400, `No pattern called "${body.name}".`);
      const catalog = await loadCatalog(options.scenesPath);
      const devices = (await loadDevices(options.devicesPath)).filter((d) => sectionsOf(d, catalog));
      if (devices.length === 0) throw new HttpError(400, 'No light takes a color per section. Refresh scenes first.');
      const client = lazyCloud();
      /** @type {string[]} */
      const problems = [];
      for (const d of devices) {
        try {
          await patternOn(d, pattern, catalog, client);
        } catch (err) {
          problems.push(`${label(d)}: ${/** @type {Error} */ (err).message}`);
        }
      }
      const states = await exclusive(() => statusMany(devices.map((d) => d.ip), { ...options.lan, timeoutMs: 1500 }));
      const modes = await loadModes(options.modesPath);
      return { lights: devices.map((d) => lightView(d, states.get(d.ip) ?? null, modes, catalog)), problems };
    }
    if (path === '/api/patterns') {
      const pattern = validatePattern(body.pattern);
      const patterns = await loadPatterns(options.patternsPath);
      const replacing = String(body.replaces ?? pattern.name).toLowerCase();
      const clash = patterns.find((p) => p.name.toLowerCase() === pattern.name.toLowerCase() && p.name.toLowerCase() !== replacing);
      if (clash) throw new HttpError(400, `There is already a pattern called "${clash.name}".`);
      const kept = patterns.filter((p) => p.name.toLowerCase() !== replacing);
      const index = patterns.findIndex((p) => p.name.toLowerCase() === replacing);
      kept.splice(index === -1 ? kept.length : index, 0, pattern);
      await savePatterns(options.patternsPath, kept);
      // A renamed pattern stays on the lights showing it.
      if (body.replaces !== undefined && pattern.name.toLowerCase() !== replacing) await renameRemembered(replacing, pattern.name);
      // A moving pattern that was changed moves the new way.
      await animator.sync();
      return { patterns: kept };
    }
    if (path === '/api/patterns/delete') {
      const patterns = await loadPatterns(options.patternsPath);
      const kept = patterns.filter((p) => p.name.toLowerCase() !== String(body.name ?? '').toLowerCase());
      if (kept.length === patterns.length) throw new HttpError(404, 'No such pattern.');
      await savePatterns(options.patternsPath, kept);
      await animator.sync();
      return { patterns: kept };
    }
    if (path === '/api/schedule') {
      const existing = await loadSchedule(options.schedulePaths.schedule);
      const devices = await loadDevices(options.devicesPath);
      /** @type {Partial<import('./schedule.mjs').Schedule>} */
      const change = {};
      if (body.enabled !== undefined) {
        if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'enabled must be true or false');
        change.enabled = body.enabled;
      }
      for (const field of /** @type {const} */ (['onAt', 'offAt'])) {
        if (body[field] !== undefined) change[field] = String(body[field]).toLowerCase();
      }
      for (const field of /** @type {const} */ (['sunsetOffsetMinutes', 'sunriseOffsetMinutes', 'latitude', 'longitude'])) {
        if (body[field] !== undefined) {
          if (typeof body[field] !== 'number') throw new HttpError(400, `${field} must be a number`);
          change[field] = body[field];
        }
      }
      if (body.lights !== undefined) {
        if (!Array.isArray(body.lights) || !body.lights.every((/** @type {unknown} */ l) => typeof l === 'string')) {
          throw new HttpError(400, 'lights must be a list of light ids');
        }
        const unknown = body.lights.filter((/** @type {string} */ id) => !devices.some((d) => d.id === id));
        if (unknown.length) throw new HttpError(400, 'Unknown light. Reload the page.');
        if (body.lights.length === 0) throw new HttpError(400, 'Pick at least one light.');
        // Every light ticked is stored as "all", so lights found later join in.
        change.devices = body.lights.length === devices.length ? [] : body.lights;
      }
      if (body.plugs !== undefined) {
        const known = plugsOf(await loadCatalog(options.scenesPath)).map((p) => p.id);
        if (!Array.isArray(body.plugs) || !body.plugs.every((/** @type {unknown} */ p) => typeof p === 'string' && known.includes(p))) {
          throw new HttpError(400, 'Unknown plug. Reload the page.');
        }
        change.plugs = body.plugs;
      }
      if (!existing && (change.latitude === undefined || change.longitude === undefined)) {
        throw new HttpError(400, 'No schedule yet: give a location.');
      }
      const schedule = validateSchedule({ ...existing, ...change });
      await writeJson(options.schedulePaths.schedule, schedule);
      return { schedule };
    }
    if (path === '/api/devices/refresh') {
      // 1. The home network: new lights, and lights with a new address.
      const before = await loadDevices(options.devicesPath);
      const found = await exclusive(() => scan({ ...options.lan, timeoutMs: 2500 }));
      let devices = mergeScan(before, found);
      await saveDevices(options.devicesPath, devices);
      const known = new Set(before.map((d) => d.id));
      const added = devices.filter((d) => !known.has(d.id));

      // 2. Govee's cloud: scenes, plugs, section counts, and app names for new
      // lights. Its failure doesn't undo the network part.
      /** @type {{ scenesFor: number, plugs: number, warnings: string[] } | { error: string }} */
      let fromCloud;
      try {
        const catalog = await fetchSceneCatalog(await cloud());
        await saveCatalog(options.scenesPath, catalog);
        const adopted = adoptCloudNames(devices, catalog);
        if (adopted.named.length > 0) {
          devices = adopted.devices;
          await saveDevices(options.devicesPath, devices);
        }
        plugCache.clear();
        fromCloud = { scenesFor: catalog.devices.length, plugs: plugsOf(catalog).length, warnings: catalog.warnings };
      } catch (err) {
        fromCloud = { error: /** @type {Error} */ (err).message };
      }
      return {
        answered: found.length,
        lights: devices.length,
        added: devices.filter((d) => added.some((a) => a.id === d.id)).map(label),
        cloud: fromCloud,
      };
    }
    throw new HttpError(404, 'Not found.');
  }

  /** @param {import('node:http').IncomingMessage} req */
  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      /** @type {Buffer[]} */
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > 10_000) {
          reject(new HttpError(413, 'Request too large.'));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => {
        try {
          resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
        } catch {
          reject(new HttpError(400, 'Body must be JSON.'));
        }
      });
      req.on('error', reject);
    });
  }

  const server = createServer(async (req, res) => {
    /** @param {number} status @param {unknown} json @param {Record<string, string>} [extra] */
    const sendJson = (status, json, extra = {}) => {
      res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...extra });
      res.end(JSON.stringify(json));
    };
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const method = req.method ?? 'GET';

      // The phone link: ?key=… sets the cookie, then drops the key from the address bar.
      const offered = url.searchParams.get('key');
      if (method === 'GET' && url.pathname === '/' && offered !== null) {
        if (!isAllowedHost(requestedHost(requestFacts(req))) || !keyMatches(offered, accessKey)) {
          res.writeHead(401, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('That link has the wrong key. Run "govee ui link" on the Mac for the current one.');
          return;
        }
        res.writeHead(303, {
          ...SECURITY_HEADERS,
          Location: '/',
          'Set-Cookie': keyCookie(accessKey, req),
        });
        res.end();
        return;
      }

      const facts = requestFacts(req);
      const verdict = authorize(facts, accessKey);
      if (!verdict.ok) {
        if (url.pathname.startsWith('/api/')) return sendJson(verdict.status, { error: verdict.reason });
        res.writeHead(verdict.status, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(
          verdict.status === 401
            ? 'This device needs the key. On the Mac, run "govee ui link" and open that link here.'
            : `Refused: ${verdict.reason}.`,
        );
        return;
      }

      if (method === 'GET' && url.pathname in STATIC) {
        const [, type] = STATIC[/** @type {keyof typeof STATIC} */ (url.pathname)];
        /** @type {Record<string, string>} */
        const headers = { ...SECURITY_HEADERS, 'Content-Type': type };
        // Each visit renews a phone's cookie for another year, so a phone in
        // use never has to scan the code again. Only a cookie holding the
        // current key is renewed: a new key still locks old phones out.
        if (url.pathname === '/' && !isFromThisMac(facts) && keyMatches(readCookie(facts.cookie), accessKey)) {
          headers['Set-Cookie'] = keyCookie(accessKey, req);
        }
        res.writeHead(200, headers);
        res.end(files.get(url.pathname));
        return;
      }
      if (method === 'GET' && url.pathname === '/api/state') return sendJson(200, await state(facts));
      if (method === 'GET' && url.pathname === '/api/share') {
        // Anyone allowed in already holds the key, so showing it adds no access.
        const links = options.shareLinks ? await options.shareLinks(accessKey) : [];
        return sendJson(200, {
          links: links.map((l) => ({ ...l, svg: qrSvg(encodeQr(l.url)) })),
        });
      }
      if (method === 'POST' && url.pathname === '/api/phones/reset') {
        if (!isFromThisMac(facts)) return sendJson(403, { error: 'Only the Mac itself can remove all phones.' });
        if (!options.accessKeyPath) return sendJson(500, { error: 'The key file is not known.' });
        accessKey = await replaceKey(options.accessKeyPath);
        return sendJson(200, { ok: true });
      }
      if (method === 'POST' && url.pathname.startsWith('/api/')) {
        return sendJson(200, await route(url.pathname, await readBody(req)));
      }
      return sendJson(404, { error: 'Not found.' });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : err instanceof RangeError ? 400 : 502;
      if (!res.headersSent) sendJson(status, { error: /** @type {Error} */ (err).message });
    }
  });
  server.on('listening', () => { animator.begin(); });
  server.on('close', () => { animator.close(); });
  // So the command can stop the motion, and the lights fall back to what they
  // showed before, before it exits.
  return Object.assign(server, { stopMoving: () => animator.close() });
}
