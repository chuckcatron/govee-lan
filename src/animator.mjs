// @ts-check
// Plays moving patterns: streams frames to each light over the LAN for as
// long as the web UI runs.
//
// Which lights move, and how, is read from the remembered modes and the saved
// patterns (see `load`), every few seconds and whenever the UI changes one. So
// a color set with the govee command, which forgets the pattern, stops the
// motion too, within a few seconds.
//
// "Start streaming" goes to a light once, when its pattern starts. Repeating
// it makes the light blink dark (seen on H805A), so it is only sent again when
// the light needs it: a light switched off and on again drops out of streaming
// and freezes on its last frame, and its state report doesn't show that. So
// each moving light is asked for its state every couple of seconds (see
// `status`), and told again when it has gone from off to on. The server also
// calls `wake` after it switches a light on itself, for an off and on too
// quick for the checks to see.
import dgram from 'node:dgram';
import { CONTROL_PORT } from './protocol.mjs';
import { frameAt, frameMs } from './patterns.mjs';
import { razerFrameMessage, razerModeMessage } from './razer.mjs';

/**
 * @typedef {object} Moving
 * @property {string} id
 * @property {string} ip
 * @property {import('./patterns.mjs').Pattern} pattern
 * @property {number} inUse  sections the pattern covers
 * @property {number} total  sections the light has; the rest stay dark
 */

/**
 * @typedef {object} AnimatorOptions
 * @property {() => Promise<Moving[]>} load  the lights that should be moving
 * @property {number} [controlPort]
 * @property {number} [refreshMs]  how often to reload
 * @property {(ips: string[]) => Promise<Map<string, { on: boolean } | null>>} [status]
 *   each light's state, null for no answer; without it nothing is checked
 * @property {number} [statusMs]  how often to check the moving lights' state
 * @property {() => number} [now]
 * @property {(line: string) => void} [log]
 */

/** @param {AnimatorOptions} options */
export function createAnimator(options) {
  const port = options.controlPort ?? CONTROL_PORT;
  const refreshMs = options.refreshMs ?? 5000;
  const statusMs = options.statusMs ?? 2000;
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});

  /**
   * on: what the last check said (null before the first answer). silent: how
   * many checks in a row went unanswered.
   * @type {Map<string, { key: string, ip: string, timer: NodeJS.Timeout, on: boolean | null, silent: number }>}
   */
  const playing = new Map();
  /** @type {dgram.Socket | null} */
  let socket = null;
  /** @type {NodeJS.Timeout | null} */
  let refreshTimer = null;
  /** @type {NodeJS.Timeout | null} */
  let statusTimer = null;
  let checking = false;
  let closed = false;
  let lastError = '';

  /** @param {string} ip @param {object} message */
  function send(ip, message) {
    if (!socket) {
      socket = dgram.createSocket('udp4');
      socket.on('error', () => {});
      socket.unref();
    }
    return new Promise((resolve) => {
      /** @type {dgram.Socket} */ (socket).send(Buffer.from(JSON.stringify(message)), port, ip, (err) => {
        // A dropped frame is replaced by the next one; log only a new problem.
        if (err && err.message !== lastError) log(`moving patterns: ${err.message}`);
        lastError = err ? err.message : '';
        resolve(undefined);
      });
    });
  }

  /** @param {Moving} m */
  function start(m) {
    const began = now();
    const frame = () => {
      const colors = frameAt(m.pattern, m.inUse, now() - began);
      for (let i = m.inUse; i < m.total; i += 1) colors.push([0, 0, 0]);
      return send(m.ip, razerFrameMessage(colors));
    };
    send(m.ip, razerModeMessage(true)).then(frame);
    const timer = setInterval(frame, frameMs(m.pattern));
    timer.unref();
    playing.set(m.id, { key: JSON.stringify([m.ip, m.pattern, m.inUse, m.total]), ip: m.ip, timer, on: null, silent: 0 });
  }

  /** @param {string} id */
  async function stop(id) {
    const p = playing.get(id);
    if (!p) return;
    clearInterval(p.timer);
    playing.delete(id);
    await send(p.ip, razerModeMessage(false));
  }

  let chain = Promise.resolve();
  /** Bring the moving lights in line with `load`. Calls run one at a time. */
  function sync() {
    const run = chain.then(async () => {
      if (closed) return;
      /** @type {Moving[]} */
      let wanted;
      try {
        wanted = await options.load();
      } catch (err) {
        log(`moving patterns: ${/** @type {Error} */ (err).message}`);
        return;
      }
      const ids = new Set(wanted.map((m) => m.id));
      for (const id of [...playing.keys()]) if (!ids.has(id)) await stop(id);
      for (const m of wanted) {
        const p = playing.get(m.id);
        const key = JSON.stringify([m.ip, m.pattern, m.inUse, m.total]);
        if (p && p.key === key) continue; // already streaming; telling it again would blink
        if (p) await stop(m.id);
        start(m);
      }
      if (playing.size === 0 && socket) {
        socket.close();
        socket = null;
      }
    });
    chain = run.catch(() => undefined);
    return run;
  }

  /** A light that goes unanswered this many checks in a row may have lost power. */
  const SILENT_LIMIT = 3;

  /** Ask each moving light for its state; tell one that came back on to stream. */
  async function check() {
    if (!options.status || checking || closed || playing.size === 0) return;
    checking = true;
    try {
      const ids = [...playing.keys()];
      const states = await options.status([...new Set(ids.map((id) => /** @type {any} */ (playing.get(id)).ip))]);
      if (closed) return;
      for (const id of ids) {
        const p = playing.get(id);
        if (!p) continue; // stopped while we asked
        const s = states.get(p.ip);
        if (!s) {
          // One lost reply means nothing, but a light silent for several
          // checks may have lost power, and will need telling when it's back.
          p.silent += 1;
          if (p.silent >= SILENT_LIMIT) p.on = false;
          continue;
        }
        p.silent = 0;
        if (s.on && p.on === false) await send(p.ip, razerModeMessage(true));
        p.on = s.on;
      }
    } catch (err) {
      log(`moving patterns: ${/** @type {Error} */ (err).message}`);
    } finally {
      checking = false;
    }
  }

  return {
    sync,
    check,
    /**
     * Tell these lights to stream again, if they are moving: call it after
     * switching them on.
     * @param {string[]} ips
     */
    async wake(ips) {
      for (const p of playing.values()) {
        if (!ips.includes(p.ip)) continue;
        await send(p.ip, razerModeMessage(true));
        p.on = true;
        p.silent = 0;
      }
    },
    /** Begin: sync now, then every refreshMs, and check state every statusMs. */
    begin() {
      if (refreshTimer || closed) return sync();
      refreshTimer = setInterval(() => { sync(); }, refreshMs);
      refreshTimer.unref();
      if (options.status) {
        statusTimer = setInterval(() => { check(); }, statusMs);
        statusTimer.unref();
      }
      return sync();
    },
    /** @param {string} id */
    isMoving: (id) => playing.has(id),
    /** Stop every light (each falls back to what it showed before) and let go. */
    async close() {
      await chain;
      closed = true;
      if (refreshTimer) clearInterval(refreshTimer);
      refreshTimer = null;
      if (statusTimer) clearInterval(statusTimer);
      statusTimer = null;
      for (const id of [...playing.keys()]) await stop(id);
      if (socket) socket.close();
      socket = null;
    },
  };
}
