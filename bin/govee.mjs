#!/usr/bin/env node
// @ts-check
import { execFile } from 'node:child_process';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { createClient, fetchSceneCatalog, findScene, loadApiKey } from '../src/cloud.mjs';
import { applyAndRead, setPower } from '../src/control.mjs';
import { lanOptionsFromEnv, scan, statusMany } from '../src/lan.mjs';
import {
  brightnessMessage,
  colorMessage,
  colorTempMessage,
  parseColor,
  turnMessage,
} from '../src/protocol.mjs';
import { loadOrCreateKey } from '../src/auth.mjs';
import { enforce, recordFailure } from '../src/enforce.mjs';
import { loadModes, rememberScene } from '../src/modes.mjs';
import { plugsOf, readPlug, resolvePlugs, setPlug } from '../src/plugs.mjs';
import { lanAddresses, shareLinks, tailscaleName } from '../src/network.mjs';
import { encodeQr, qrTerminal } from '../src/qr.mjs';
import { createUiServer } from '../src/server.mjs';
import { currentWindow, loadSchedule, loadState, schedulePaths, validateSchedule, windowOn, writeJson } from '../src/schedule.mjs';
import { adoptCloudNames, displayName, formatScenes, loadCatalog, pickCloudDevices, saveCatalog } from '../src/scenes.mjs';
import { configPath, label, loadDevices, mergeScan, resolveTargets, saveDevices } from '../src/store.mjs';

const USAGE = `Control Govee lights over the LAN.

Usage:
  govee scan                       find devices and save them
  govee list                       show saved devices
  govee name <device> <name>       give a device a short name
  govee status [devices...]
  govee on [devices...]
  govee off [devices...]
  govee toggle [devices...]
  govee brightness <1-100> [devices...]
  govee color <name|#rrggbb|r,g,b> [devices...]
  govee temp <2000-9000> [devices...]

Schedule (on at sunset or a set time, off at sunrise or a set time, checked every few minutes):
  govee schedule                   show the schedule and the last check
  govee schedule set [--lat <deg> --lon=<deg>] [--on-at sunset|HH:MM] [--offset <min>]
                     [--off-at sunrise|HH:MM] [--sunrise-offset <min>] [devices...|all]
                                   change only what you give; the location is needed the first time
  govee schedule enable | disable
  govee enforce [--dry-run]        one check; launchd runs this every 5 minutes

A device is a name, a device id or an IP address. No device, or "all",
means every saved device.

Scenes (Govee's own animated scenes, through Govee's cloud; needs an API key):
  govee scenes refresh             download every light's scenes, and the plug list, and save them
  govee scenes [devices...] [--find <text>]   list the saved scenes
  govee scene <name> [devices...]  apply a scene; quote names with spaces

Plugs (smart plugs, on and off only, through Govee's cloud; needs an API key):
  govee plugs                      list the plugs and whether each is on
  govee plugs on|off <plugs...|all>
  govee schedule set --plugs <name,name|all|none>   which plugs the schedule switches

Web UI:
  govee ui [--port 4200] [--phone]  serve the page; --phone also answers on the Wi-Fi
  govee ui link [--port 4200] [--qr]  print the link that lets a phone in; --qr also draws
                                   a QR code to scan (the web page's "Add a phone" does too)

Options:
  --timeout <ms>   how long to wait for replies (scan 2000, status 1500)
  --iface <ip>     this computer's LAN address, if discovery picks the wrong network
  --json           machine-readable output
  West longitudes are negative; write them with "=", e.g. --lon=-74.0
  -h, --help
`;

class UsageError extends Error {}

/** The current time; GOVEE_NOW (an ISO time) overrides it for tests. */
function clock() {
  const fixed = process.env.GOVEE_NOW;
  if (!fixed) return new Date();
  const d = new Date(fixed);
  if (Number.isNaN(d.getTime())) throw new UsageError('GOVEE_NOW must be an ISO date-time.');
  return d;
}

/** Local "YYYY-MM-DD HH:MM:SS" for logs. */
function stamp(/** @type {Date} */ d) {
  return d.toLocaleString('sv-SE');
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      timeout: { type: 'string' },
      iface: { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      lat: { type: 'string' },
      lon: { type: 'string' },
      offset: { type: 'string' },
      'off-at': { type: 'string' },
      'on-at': { type: 'string' },
      'sunrise-offset': { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      find: { type: 'string' },
      plugs: { type: 'string' },
      port: { type: 'string' },
      phone: { type: 'boolean', default: false },
      qr: { type: 'boolean', default: false },
    },
  });
  const [command, ...args] = positionals;
  if (values.help || !command) {
    process.stdout.write(USAGE);
    return 0;
  }

  const lan = lanOptionsFromEnv();
  if (values.iface) lan.iface = values.iface;
  const timeoutMs = values.timeout === undefined ? undefined : Number(values.timeout);
  if (timeoutMs !== undefined && !(timeoutMs > 0)) throw new UsageError('--timeout must be a positive number of milliseconds.');
  const json = values.json;
  const path = configPath();
  const paths = schedulePaths(path);
  const scenesPath = join(dirname(path), 'scenes.json');
  const keyFile = join(dirname(path), 'api-key');
  const uiKeyFile = join(dirname(path), 'ui-key');
  const modesPath = join(dirname(path), 'modes.json');
  const patternsPath = join(dirname(path), 'patterns.json');
  const port = values.port === undefined ? 4200 : Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UsageError('--port must be a port number.');

  async function cloudClient() {
    const apiKey = await loadApiKey({ keyFile, warn: (line) => process.stderr.write(`${line}\n`) });
    return createClient({ apiKey, baseUrl: process.env.GOVEE_API_BASE || undefined });
  }

  async function catalogOrExplain() {
    const catalog = await loadCatalog(scenesPath);
    if (!catalog) throw new UsageError('No saved scenes yet. Run "govee scenes refresh".');
    return catalog;
  }

  /** @param {unknown} data @param {string} text */
  const out = (data, text) => process.stdout.write(json ? `${JSON.stringify(data, null, 2)}\n` : `${text}\n`);

  async function runScan() {
    const found = await scan({ ...lan, timeoutMs });
    const devices = mergeScan(await loadDevices(path), found);
    await saveDevices(path, devices);
    return { found, devices };
  }

  /** Saved devices, scanning first if nothing is saved yet. */
  async function devicesFor(/** @type {string[]} */ targets) {
    let devices = await loadDevices(path);
    const onlyAddresses = targets.length > 0 && targets.every((t) => /^\d+\.\d+\.\d+\.\d+$/.test(t));
    if (devices.length === 0 && !onlyAddresses) {
      if (!json) process.stderr.write('No saved devices; scanning…\n');
      devices = (await runScan()).devices;
    }
    const chosen = resolveTargets(devices, targets);
    if (chosen.length === 0) {
      throw new Error('No devices found. Check that LAN Control is on for each light in the Govee Home app, and that this computer is on the same network.');
    }
    return chosen;
  }

  /**
   * Send a command, then read the state back. On/off is retried once if a
   * device answers with the wrong state.
   * @param {string[]} targets
   * @param {object} message
   * @param {boolean} [expectOn]
   * @param {{ endsScene?: boolean }} [opts]  a color or white replaces any scene
   */
  async function sendAndConfirm(targets, message, expectOn, { endsScene = false } = {}) {
    const devices = await devicesFor(targets);
    const ips = devices.map((d) => d.ip);
    const options = { ...lan, timeoutMs };
    const states = expectOn === undefined ? await applyAndRead(ips, message, options) : await setPower(ips, expectOn, options);
    if (endsScene) await rememberScene(modesPath, devices.map((d) => d.id), null);
    return report(devices, states, expectOn);
  }

  /**
   * @param {import('../src/store.mjs').Device[]} devices
   * @param {Map<string, import('../src/lan.mjs').DeviceStatus | null>} states
   * @param {boolean} [expectOn]
   */
  async function report(devices, states, expectOn) {
    const modes = await loadModes(modesPath);
    let failed = false;
    const rows = devices.map((d) => {
      const s = states.get(d.ip) ?? null;
      if (expectOn !== undefined && s && s.on !== expectOn) failed = true;
      return { ...d, status: s };
    });
    const lines = rows.map(({ status: s, ...d }) => {
      if (!s) return `${label(d)}: no reply (command sent, not confirmed)`;
      const scene = modes[d.id.toLowerCase()]?.scene;
      const shade = scene
        ? `scene "${scene}"`
        : s.colorTemInKelvin > 0
          ? `${s.colorTemInKelvin}K`
          : `rgb(${s.color.r}, ${s.color.g}, ${s.color.b})`;
      return `${label(d)}: ${s.on ? 'on' : 'off'}, ${s.brightness}%, ${shade}`;
    });
    out(rows, lines.join('\n'));
    return failed ? 1 : 0;
  }

  /** @param {string[]} rest */
  async function scheduleCommand(rest) {
    const [sub, ...targets] = rest;
    const existing = await loadSchedule(paths.schedule);
    if (sub === 'set') {
      const hasLocation = values.lat !== undefined && values.lon !== undefined;
      if (!existing && !hasLocation) {
        throw new UsageError('The first time, give a location: govee schedule set --lat <deg> --lon=<deg> [...]');
      }
      if ((values.lat === undefined) !== (values.lon === undefined)) throw new UsageError('Give both --lat and --lon.');
      const schedule = validateSchedule({
        ...existing,
        latitude: hasLocation ? Number(values.lat) : existing?.latitude,
        longitude: hasLocation ? Number(values.lon) : existing?.longitude,
        onAt: values['on-at']?.toLowerCase() ?? existing?.onAt,
        sunsetOffsetMinutes: values.offset === undefined ? existing?.sunsetOffsetMinutes : Number(values.offset),
        offAt: values['off-at']?.toLowerCase() ?? existing?.offAt,
        sunriseOffsetMinutes:
          values['sunrise-offset'] === undefined ? existing?.sunriseOffsetMinutes : Number(values['sunrise-offset']),
        devices: targets.length === 0 ? existing?.devices : targets.filter((t) => t.toLowerCase() !== 'all'),
        plugs: values.plugs === undefined ? existing?.plugs : await plugIdsFor(values.plugs),
      });
      resolveTargets(await loadDevices(path), schedule.devices);
      await writeJson(paths.schedule, schedule);
    } else if (sub === 'enable' || sub === 'disable') {
      if (!existing) throw new UsageError('No schedule yet. Run "govee schedule set" first.');
      await writeJson(paths.schedule, { ...existing, enabled: sub === 'enable' });
    } else if (sub !== undefined) {
      throw new UsageError(`Unknown schedule command "${sub}".`);
    }
    return showSchedule();
  }

  /** "Christmas tree,Wreath light", "all" or "none" → plug ids. @param {string} list */
  async function plugIdsFor(list) {
    if (list.trim().toLowerCase() === 'none') return [];
    const all = plugsOf(await loadCatalog(scenesPath));
    if (all.length === 0) throw new UsageError('No plugs saved. Run "govee scenes refresh" first.');
    return resolvePlugs(all, list.split(',').map((t) => t.trim()).filter(Boolean)).map((p) => p.id);
  }

  async function showSchedule() {
    const schedule = await loadSchedule(paths.schedule);
    if (!schedule) {
      out(null, 'No schedule yet. Run "govee schedule set --lat <deg> --lon=<deg>".');
      return 0;
    }
    const state = await loadState(paths.state);
    const now = clock();
    const today = windowOn(now, schedule);
    const active = currentWindow(now, schedule);
    const hm = (/** @type {Date} */ d) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const offset = schedule.sunsetOffsetMinutes;
    const withOffset = (/** @type {string} */ event, /** @type {number} */ minutes) =>
      `${event}${minutes ? ` ${minutes > 0 ? '+' : '-'} ${Math.abs(minutes)} min` : ''}`;
    const onText = schedule.onAt === 'sunset' ? withOffset('sunset', offset) : schedule.onAt;
    const offText = schedule.offAt === 'sunrise' ? withOffset('sunrise', schedule.sunriseOffsetMinutes) : schedule.offAt;
    let covered = 'every saved device';
    if (schedule.devices.length) {
      try {
        covered = resolveTargets(await loadDevices(path), schedule.devices).map(label).join(', ');
      } catch {
        covered = schedule.devices.join(', ');
      }
    }
    const plugNames = plugsOf(await loadCatalog(scenesPath))
      .filter((p) => schedule.plugs.includes(p.id))
      .map((p) => p.name);
    const lines = [
      `Schedule: ${schedule.enabled ? 'enabled' : 'DISABLED'}`,
      `  on at ${onText}, off at ${offText}, ${covered}`,
      ...(schedule.plugs.length ? [`  plugs: ${plugNames.join(', ') || '(not in the saved plug list; run "govee scenes refresh")'}`] : []),
      `  location ${schedule.latitude}, ${schedule.longitude}`,
      today ? `Today: on ${hm(today.start)} until ${hm(today.end)}` : 'Today: no sunset or sunrise here',
      `Right now: lights should be ${active ? 'on' : 'off'}`,
    ];
    if (state.lastRun) {
      const age = Math.round((now.getTime() - Date.parse(state.lastRun.at)) / 60_000);
      lines.push(`Last check: ${stamp(new Date(state.lastRun.at))}, ${state.lastRun.ok ? 'ok' : 'FAILED'}: ${state.lastRun.message}`);
      if (age > 15) lines.push(`  That was ${age} minutes ago. Is the launchd agent running? See README, "Run it every 5 minutes".`);
    } else {
      lines.push('Last check: never. Install the launchd agent to run it every 5 minutes.');
    }
    out({ schedule, today, active: Boolean(active), lastRun: state.lastRun ?? null }, lines.join('\n'));
    return 0;
  }

  switch (command) {
    case 'scan': {
      const { found, devices } = await runScan();
      const lines = found.length
        ? found.map((f) => {
            const d = devices.find((x) => x.id === f.id);
            return `${d?.name ?? '(unnamed)'}  ${f.ip}  ${f.sku}  ${f.id}`;
          })
        : ['No devices answered. Check that LAN Control is on in the Govee Home app, and try --iface <this computer\'s LAN IP>.'];
      out(found, `${lines.join('\n')}\nSaved to ${path}`);
      return found.length ? 0 : 1;
    }
    case 'list': {
      const devices = await loadDevices(path);
      const lines = devices.length
        ? devices.map((d) => `${d.name ?? '(unnamed)'}  ${d.ip}  ${d.sku}  ${d.id}`)
        : ['No saved devices. Run "govee scan".'];
      out(devices, lines.join('\n'));
      return 0;
    }
    case 'name': {
      const [target, ...rest] = args;
      const name = rest.join(' ').trim();
      if (!target || !name) throw new UsageError('Usage: govee name <device> <name>');
      if (name.toLowerCase() === 'all') throw new UsageError('"all" is reserved for every device.');
      const devices = await loadDevices(path);
      const [match] = resolveTargets(devices, [target]);
      const index = devices.findIndex((d) => d.id === match.id);
      if (index === -1) throw new Error(`"${target}" is not a saved device. Run "govee scan" first.`);
      if (devices.some((d, i) => i !== index && d.name?.toLowerCase() === name.toLowerCase())) {
        throw new UsageError(`Another device is already called "${name}".`);
      }
      devices[index] = { ...devices[index], name };
      await saveDevices(path, devices);
      out(devices[index], `${devices[index].ip} is now "${name}".`);
      return 0;
    }
    case 'status': {
      const devices = await devicesFor(args);
      return report(devices, await statusMany(devices.map((d) => d.ip), { ...lan, timeoutMs }));
    }
    case 'on':
      return sendAndConfirm(args, turnMessage(true), true);
    case 'off':
      return sendAndConfirm(args, turnMessage(false), false);
    case 'toggle': {
      const devices = await devicesFor(args);
      const states = await statusMany(devices.map((d) => d.ip), { ...lan, timeoutMs });
      const anyOn = [...states.values()].some((s) => s?.on);
      return sendAndConfirm(args, turnMessage(!anyOn), !anyOn);
    }
    case 'brightness': {
      const [value, ...targets] = args;
      if (!value) throw new UsageError('Usage: govee brightness <1-100> [devices...]');
      return sendAndConfirm(targets, brightnessMessage(Number(value)));
    }
    case 'color': {
      const [value, ...targets] = args;
      if (!value) throw new UsageError('Usage: govee color <name|#rrggbb|r,g,b> [devices...]');
      return sendAndConfirm(targets, colorMessage(parseColor(value)), undefined, { endsScene: true });
    }
    case 'temp': {
      const [value, ...targets] = args;
      if (!value) throw new UsageError('Usage: govee temp <2000-9000> [devices...]');
      return sendAndConfirm(targets, colorTempMessage(Number(value)), undefined, { endsScene: true });
    }
    case 'schedule':
      return scheduleCommand(args);
    case 'ui': {
      const accessKey = await loadOrCreateKey(uiKeyFile);
      const addresses = lanAddresses();
      if (args[0] === 'link') {
        const links = shareLinks({ accessKey, port, wifi: true, tailnetName: await tailscaleName(), addresses });
        if (links.length === 0) throw new Error('This computer has no network address.');
        const secure = links.filter((l) => l.kind === 'tailscale').map((l) => l.url);
        const local = links.filter((l) => l.kind === 'wifi').map((l) => l.url);
        const text = [];
        if (values.qr) text.push(qrTerminal(encodeQr(links[0].url)), `Scan this with the phone's camera. It opens ${links[0].url}`, '');
        if (secure.length) text.push('Over Tailscale (HTTPS, works away from home; needs "tailscale serve", see README):', ...secure, '');
        if (local.length) text.push('On the home Wi-Fi (plain http; the server must run with --phone):', ...local, '');
        text.push('Open one on the phone, then bookmark the page. Treat the link like a password.');
        out([...secure, ...local], text.join('\n'));
        return 0;
      }
      if (args.length > 0) throw new UsageError('Usage: govee ui [--port 4200] [--phone]');
      const server = await createUiServer({
        devicesPath: path,
        scenesPath,
        keyFile,
        schedulePaths: paths,
        accessKey,
        accessKeyPath: uiKeyFile,
        modesPath,
        patternsPath,
        shareLinks: async (key) =>
          shareLinks({ accessKey: key, port, wifi: values.phone, tailnetName: await tailscaleName(), addresses: lanAddresses() }),
        lan,
        apiBase: process.env.GOVEE_API_BASE || undefined,
        clock,
        log: (line) => process.stderr.write(`${new Date().toISOString()} ${line}\n`),
      });
      const host = values.phone ? '0.0.0.0' : '127.0.0.1';
      await new Promise((resolve, reject) => {
        server.once('error', (err) => {
          if (/** @type {NodeJS.ErrnoException} */ (err).code === 'EADDRINUSE') {
            reject(new Error(`Port ${port} is in use. Is the UI already running? Try --port.`));
          } else reject(err);
        });
        server.listen(port, host, () => resolve(undefined));
      });
      process.stdout.write(`Lights UI on http://127.0.0.1:${port}\n`);
      if (values.phone) {
        process.stdout.write(`Phones on the same Wi-Fi: ${addresses.map((a) => `http://${a}:${port}`).join(', ') || '(no LAN address yet)'}\n`);
        process.stdout.write('A phone needs the key once: run "govee ui link" for its link.\n');
      }
      // Moving patterns stop first, so the lights don't freeze mid-move.
      const stop = () => {
        const exit = () => process.exit(0);
        setTimeout(exit, 3000).unref();
        server.stopMoving().finally(() => server.close(exit));
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      return new Promise(() => {});
    }
    case 'scenes': {
      if (args[0] === 'refresh') {
        if (args.length > 1) throw new UsageError('Usage: govee scenes refresh');
        const catalog = await fetchSceneCatalog(await cloudClient());
        await saveCatalog(scenesPath, catalog);
        const { devices, named } = adoptCloudNames(await loadDevices(path), catalog);
        if (named.length > 0) await saveDevices(path, devices);
        const lines = catalog.devices.map((c) => {
          const count = (/** @type {string} */ i) => c.scenes.filter((x) => x.instance === i).length;
          return `${displayName(c, devices)} (${c.sku}): ${count('lightScene')} scenes, ${count('diyScene')} DIY, ${count('snapshot')} snapshots`;
        });
        if (catalog.devices.length === 0) lines.push('Govee returned no lights with scenes for this account.');
        if (named.length > 0) lines.push(`Named from the Govee app: ${named.join(', ')}`);
        const plugs = plugsOf(catalog);
        if (plugs.length > 0) lines.push(`Plugs: ${plugs.map((p) => p.name).join(', ')}`);
        for (const w of catalog.warnings) process.stderr.write(`warning: ${w}\n`);
        out(catalog, `${lines.join('\n')}\nSaved to ${scenesPath}`);
        return catalog.devices.length + plugsOf(catalog).length > 0 ? 0 : 1;
      }
      const catalog = await catalogOrExplain();
      const lanDevices = await loadDevices(path);
      const chosen = pickCloudDevices(catalog, lanDevices, args);
      const width = Math.max(40, process.stdout.columns ?? 80);
      const text = chosen.map((c) => formatScenes(c, displayName(c, lanDevices), values.find, width)).join('\n\n');
      const fetched = `Saved ${stamp(new Date(catalog.fetchedAt))}. "govee scenes refresh" gets new ones.`;
      out(chosen, `${text}\n\n${fetched}`);
      return 0;
    }
    case 'scene': {
      const [query, ...targets] = args;
      if (!query) throw new UsageError('Usage: govee scene <name> [devices...]');
      const catalog = await catalogOrExplain();
      const lanDevices = await loadDevices(path);
      const explicit = targets.length > 0 && !targets.some((t) => t.toLowerCase() === 'all');
      const chosen = pickCloudDevices(catalog, lanDevices, targets);

      /** @type {{ device: import('../src/cloud.mjs').CloudDevice, scene: import('../src/cloud.mjs').Scene }[]} */
      const plan = [];
      /** @type {string[]} */
      const problems = [];
      for (const device of chosen) {
        const name = displayName(device, lanDevices);
        const found = findScene(device.scenes, query);
        if ('scene' in found) {
          plan.push({ device, scene: found.scene });
        } else if (found.matches.length > 0) {
          const some = [...new Set(found.matches.map((m) => m.name))].slice(0, 8).join(', ');
          problems.push(`${name}: "${query}" matches several scenes: ${some}`);
        } else if (explicit) {
          problems.push(`${name}: no scene called "${query}"`);
        }
      }
      if (plan.length === 0) {
        throw new Error(problems.length ? problems.join('\n') : `No light has a scene called "${query}". Try: govee scenes --find "${query}"`);
      }

      const client = await cloudClient();
      const lines = [...problems];
      let failed = problems.length > 0;
      for (const { device, scene } of plan) {
        const name = displayName(device, lanDevices);
        try {
          await client.applyScene(device.sku, device.id, scene);
          await rememberScene(modesPath, [device.id], scene.name);
          lines.push(`${name}: ${scene.name}`);
        } catch (err) {
          failed = true;
          lines.push(`${name}: failed: ${/** @type {Error} */ (err).message}`);
        }
      }
      out(plan.map(({ device, scene }) => ({ device: device.id, scene: scene.name })), lines.join('\n'));
      return failed ? 1 : 0;
    }
    case 'plugs': {
      const [action, ...targets] = args;
      const all = plugsOf(await loadCatalog(scenesPath));
      if (all.length === 0) throw new UsageError('No plugs saved. Run "govee scenes refresh" (it finds the plugs too).');
      const client = await cloudClient();
      if (action === 'on' || action === 'off') {
        if (targets.length === 0) throw new UsageError('Name the plugs, or "all": govee plugs off "Christmas tree"');
        const chosen = resolvePlugs(all, targets);
        const lines = [];
        let failed = false;
        for (const plug of chosen) {
          try {
            await setPlug(client, plug, action === 'on');
            lines.push(`${plug.name}: ${action}`);
          } catch (err) {
            failed = true;
            lines.push(`${plug.name}: failed: ${/** @type {Error} */ (err).message}`);
          }
        }
        out(chosen.map((p) => ({ ...p, on: action === 'on' })), lines.join('\n'));
        return failed ? 1 : 0;
      }
      if (action !== undefined) throw new UsageError('Usage: govee plugs [on|off <plugs...|all>]');
      const rows = [];
      for (const plug of all) {
        let on = null;
        try {
          on = await readPlug(client, plug);
        } catch {
          on = null;
        }
        rows.push({ ...plug, on });
      }
      out(rows, rows.map((p) => `${p.name}: ${p.on === null ? 'offline or not answering' : p.on ? 'on' : 'off'}`).join('\n'));
      return 0;
    }
    case 'enforce': {
      const schedule = await loadSchedule(paths.schedule);
      if (!schedule) throw new UsageError('No schedule yet. Run "govee schedule set --lat <deg> --lon=<deg>".');
      const now = clock();
      /** @param {string} line */
      const log = (line) => process.stdout.write(`${stamp(now)} ${line}\n`);
      try {
        const plugs = plugsOf(await loadCatalog(scenesPath)).filter((p) => schedule.plugs.includes(p.id));
        const summary = await enforce({
          now,
          schedule,
          devicesPath: path,
          statePath: paths.state,
          lan: { ...lan, timeoutMs },
          log,
          notify: notifier(),
          dryRun: values['dry-run'],
          plugs,
          cloud: cloudClient,
        });
        if (values['dry-run'] || process.stdout.isTTY) log(summary);
        return 0;
      } catch (err) {
        if (!values['dry-run']) await recordFailure(paths.state, now, /** @type {Error} */ (err));
        throw err;
      }
    }
    default:
      throw new UsageError(`Unknown command "${command}". Run "govee --help".`);
  }
}

/**
 * How the schedule tells you something: a macOS notification, or nothing
 * elsewhere, or with GOVEE_NOTIFY=0. The text goes to osascript as an
 * argument, never as part of the script.
 * @returns {((message: string) => Promise<void>) | undefined}
 */
function notifier(env = process.env) {
  if (env.GOVEE_NOTIFY === '0' || process.platform !== 'darwin') return undefined;
  const script = ['on run argv', 'display notification (item 2 of argv) with title (item 1 of argv)', 'end run'];
  return (message) =>
    new Promise((resolve, reject) => {
      execFile('osascript', [...script.flatMap((line) => ['-e', line]), 'Govee lights', message], { timeout: 10_000 }, (err) =>
        err ? reject(err) : resolve(),
      );
    });
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(`govee: ${err.message}\n`);
    process.exitCode = err instanceof UsageError || err instanceof RangeError || err?.code?.startsWith?.('ERR_PARSE_ARGS') ? 2 : 1;
  },
);
