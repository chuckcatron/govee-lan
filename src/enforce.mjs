// @ts-check
import { setPower } from './control.mjs';
import { readPlug, setPlug } from './plugs.mjs';
import { scan, sendCommand, statusMany } from './lan.mjs';
import { turnMessage } from './protocol.mjs';
import { currentWindow, loadState, writeJson } from './schedule.mjs';
import { label, loadDevices, mergeScan, resolveTargets, saveDevices } from './store.mjs';

/**
 * @typedef {object} EnforceContext
 * @property {Date} now
 * @property {import('./schedule.mjs').Schedule} schedule
 * @property {string} devicesPath
 * @property {string} statePath
 * @property {import('./control.mjs').ControlOptions} lan
 * @property {(line: string) => void} log
 * @property {(message: string) => Promise<void> | void} [notify]
 *   tells the person something they would want to know now (on macOS, a
 *   notification); a failure to notify never stops the check
 * @property {boolean} [dryRun]
 * @property {import('./cloud.mjs').Plug[]} [plugs]  the plugs in the schedule
 * @property {() => Promise<import('./cloud.mjs').CloudClient>} [cloud]  needed when there are plugs
 */

/**
 * One pass of the schedule, meant to run every few minutes:
 *
 * - Outside the on-window, every light that is on is switched off. Lights that
 *   don't answer get an off command anyway; it is harmless.
 * - Inside the window, each light is switched on once. After that it is left
 *   alone, so a light switched off by hand in the evening stays off. A light
 *   that was unreachable at sunset, or a Mac that was asleep, is caught up
 *   on the next pass.
 *
 * Saved addresses are refreshed with a scan when a light stops answering,
 * since routers hand out new ones.
 *
 * A light found on outside the window, other than at the first check after
 * the window ends, came on by some other means (a phone app, a voice
 * assistant, a power cut): that is worth a notification, as is a light that
 * won't switch off.
 * @param {EnforceContext} ctx
 * @returns {Promise<string>} a one-line summary
 */
export async function enforce(ctx) {
  const { now, schedule, lan, log } = ctx;
  if (!schedule.enabled) return 'schedule disabled';

  const state = await loadState(ctx.statePath);
  let devices = await loadDevices(ctx.devicesPath);
  if (devices.length === 0) devices = await rescan(ctx, devices);
  let targets = resolveTargets(devices, schedule.devices);
  if (targets.length === 0) throw new Error('No devices saved. Run "govee scan".');

  let states = await statusMany(targets.map((d) => d.ip), lan);
  if (targets.some((d) => !states.get(d.ip))) {
    devices = await rescan(ctx, devices);
    targets = resolveTargets(devices, schedule.devices);
    states = await statusMany(targets.map((d) => d.ip), lan);
  }

  const silent = targets.filter((d) => !states.get(d.ip));
  noteReachability(state, silent, targets, log);

  const window = currentWindow(now, schedule);
  const act = ctx.dryRun ? 'would turn' : 'turned';
  let summary;

  if (!window) {
    const lit = targets.filter((d) => states.get(d.ip)?.on);
    // The first check after the window ends finds the lights on as expected.
    const windowJustEnded = state.windowStart !== undefined;
    if (lit.length > 0) {
      /** @type {import('./store.mjs').Device[]} */
      let stuck = [];
      if (!ctx.dryRun) {
        const after = await setPower(lit.map((d) => d.ip), false, lan);
        stuck = lit.filter((d) => after.get(d.ip)?.on);
        if (stuck.length > 0) log(`could not turn off: ${stuck.map(label).join(', ')}`);
      }
      log(`outside schedule: ${act} off ${lit.map(label).join(', ')}`);
      if (!ctx.dryRun) {
        const off = lit.filter((d) => !stuck.includes(d));
        if (off.length > 0 && !windowJustEnded) {
          await tell(ctx, `${names(off)} came on outside the schedule. ${off.length === 1 ? 'It was' : 'They were'} switched off.`);
        }
        if (stuck.length > 0) await tell(ctx, `Could not switch off ${names(stuck)}, which ${stuck.length === 1 ? 'is' : 'are'} on outside the schedule.`);
      }
    }
    if (silent.length > 0 && !ctx.dryRun) await sendCommand(silent.map((d) => d.ip), turnMessage(false), lan);
    summary = lit.length > 0 ? `${act} off ${lit.length}` : 'all off, as scheduled';
    delete state.windowStart;
    delete state.done;
  } else {
    const windowStart = window.start.toISOString();
    if (state.windowStart !== windowStart) {
      state.windowStart = windowStart;
      state.done = [];
    }
    const done = new Set(state.done);
    const pending = targets.filter((d) => !done.has(d.id) && states.get(d.ip));
    const alreadyOn = pending.filter((d) => states.get(d.ip)?.on);
    const toSwitch = pending.filter((d) => !states.get(d.ip)?.on);
    for (const d of alreadyOn) done.add(d.id);

    if (toSwitch.length > 0) {
      if (ctx.dryRun) {
        log(`sunset: ${act} on ${toSwitch.map(label).join(', ')}`);
      } else {
        const after = await setPower(toSwitch.map((d) => d.ip), true, lan);
        const lit = toSwitch.filter((d) => after.get(d.ip)?.on);
        for (const d of lit) done.add(d.id);
        if (lit.length > 0) log(`sunset: turned on ${lit.map(label).join(', ')}`);
        const missed = toSwitch.filter((d) => !after.get(d.ip)?.on);
        if (missed.length > 0) log(`could not turn on: ${missed.map(label).join(', ')}; will retry`);
      }
    }
    if (!ctx.dryRun) state.done = [...done];
    summary = `on until ${window.end.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  }

  const plugNote = await enforcePlugs(ctx, Boolean(window), state);
  if (plugNote) summary += `; ${plugNote}`;

  if (!ctx.dryRun) {
    state.lastRun = { at: now.toISOString(), ok: true, message: summary };
    await writeJson(ctx.statePath, state);
  }
  return summary;
}

/**
 * The schedule for plugs, through the cloud: the same rules as the lights.
 * A cloud failure is logged and noted, and never stops the lights' check.
 * Costs one request per plug per check (about 290 a day per plug, against
 * Govee's 10,000), plus one per switch.
 * @param {EnforceContext} ctx
 * @param {boolean} inWindow
 * @param {import('./schedule.mjs').ScheduleState} state
 * @returns {Promise<string>} a note for the summary, or ''
 */
async function enforcePlugs(ctx, inWindow, state) {
  const plugs = ctx.plugs ?? [];
  if (plugs.length === 0 || !ctx.cloud) return '';
  const act = ctx.dryRun ? 'would turn' : 'turned';
  let client;
  try {
    client = await ctx.cloud();
  } catch (err) {
    return noteCloudFailure(ctx, state, /** @type {Error} */ (err));
  }
  const done = new Set(state.done ?? []);
  /** @type {string[]} */
  const switched = [];
  /** @type {string[]} */
  const failed = [];
  for (const plug of plugs) {
    try {
      if (inWindow && done.has(plug.id)) continue;
      const on = await readPlug(client, plug);
      if (on === null) continue; // offline: nothing to do until it is back
      if (inWindow) {
        if (!on && !ctx.dryRun) await setPlug(client, plug, true);
        if (!on) switched.push(plug.name);
        done.add(plug.id);
      } else if (on) {
        if (!ctx.dryRun) await setPlug(client, plug, false);
        switched.push(plug.name);
      }
    } catch (err) {
      failed.push(`${plug.name}: ${/** @type {Error} */ (err).message}`);
    }
  }
  if (inWindow && !ctx.dryRun) state.done = [...done];
  if (switched.length > 0) ctx.log(`plugs: ${act} ${inWindow ? 'on' : 'off'} ${switched.join(', ')}`);
  if (failed.length > 0) return noteCloudFailure(ctx, state, new Error(failed.join('; ')));
  delete state.plugError;
  return switched.length > 0 ? `plugs ${act} ${inWindow ? 'on' : 'off'} ${switched.length}` : '';
}

/** "A", "A and B", "A, B and C" */
function names(/** @type {import('./store.mjs').Device[]} */ devices) {
  const all = devices.map(label);
  return all.length === 1 ? all[0] : `${all.slice(0, -1).join(', ')} and ${all[all.length - 1]}`;
}

/**
 * @param {EnforceContext} ctx
 * @param {string} message
 */
async function tell(ctx, message) {
  if (!ctx.notify) return;
  try {
    await ctx.notify(message);
  } catch (err) {
    ctx.log(`could not show a notification: ${/** @type {Error} */ (err).message}`);
  }
}

/**
 * Log a cloud problem once, not every 5 minutes.
 * @param {EnforceContext} ctx
 * @param {import('./schedule.mjs').ScheduleState} state
 * @param {Error} err
 */
function noteCloudFailure(ctx, state, err) {
  if (state.plugError !== err.message) ctx.log(`plugs: ${err.message}`);
  state.plugError = err.message;
  return 'plugs not checked (cloud)';
}

/**
 * @param {EnforceContext} ctx
 * @param {import('./store.mjs').Device[]} devices
 */
async function rescan(ctx, devices) {
  const found = await scan(ctx.lan);
  const merged = mergeScan(devices, found);
  if (!ctx.dryRun) await saveDevices(ctx.devicesPath, merged);
  return merged;
}

/**
 * Log a light going quiet, or coming back, once rather than every pass.
 * @param {import('./schedule.mjs').ScheduleState} state
 * @param {import('./store.mjs').Device[]} silent
 * @param {import('./store.mjs').Device[]} targets
 * @param {(line: string) => void} log
 */
function noteReachability(state, silent, targets, log) {
  const before = new Set(state.unreachable ?? []);
  const now = new Set(silent.map((d) => d.id));
  const lost = silent.filter((d) => !before.has(d.id));
  const back = targets.filter((d) => before.has(d.id) && !now.has(d.id));
  if (lost.length > 0) log(`not answering: ${lost.map(label).join(', ')}`);
  if (back.length > 0) log(`answering again: ${back.map(label).join(', ')}`);
  state.unreachable = [...now];
}

/**
 * Record a failed pass, so "govee schedule" can show it.
 * @param {string} statePath
 * @param {Date} now
 * @param {Error} err
 */
export async function recordFailure(statePath, now, err) {
  const state = await loadState(statePath).catch(() => ({}));
  await writeJson(statePath, { ...state, lastRun: { at: now.toISOString(), ok: false, message: err.message } });
}
