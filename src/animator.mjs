// @ts-check
// Plays moving patterns: streams frames to each light over the LAN for as
// long as the web UI runs.
//
// Which lights move, and how, is read from the remembered modes and the saved
// patterns (see `load`), every few seconds and whenever the UI changes one. So
// a color set with the govee command, which forgets the pattern, stops the
// motion too, within a few seconds.
//
// Frames go out whether the light is on or off: a light that is off ignores
// them, so the motion picks up when the schedule switches the light on, with
// no need to ask each light for its state.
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
 * @property {number} [refreshMs]  how often to reload, and to repeat "start streaming"
 * @property {() => number} [now]
 * @property {(line: string) => void} [log]
 */

/** @param {AnimatorOptions} options */
export function createAnimator(options) {
  const port = options.controlPort ?? CONTROL_PORT;
  const refreshMs = options.refreshMs ?? 5000;
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});

  /** @type {Map<string, { key: string, ip: string, timer: NodeJS.Timeout }>} */
  const playing = new Map();
  /** @type {dgram.Socket | null} */
  let socket = null;
  /** @type {NodeJS.Timeout | null} */
  let refreshTimer = null;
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
    playing.set(m.id, { key: JSON.stringify([m.ip, m.pattern, m.inUse, m.total]), ip: m.ip, timer });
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
        if (p && p.key === key) {
          // A light that was off, or restarted, needs telling again.
          await send(m.ip, razerModeMessage(true));
        } else {
          if (p) await stop(m.id);
          start(m);
        }
      }
      if (playing.size === 0 && socket) {
        socket.close();
        socket = null;
      }
    });
    chain = run.catch(() => undefined);
    return run;
  }

  return {
    sync,
    /** Begin: sync now, then every refreshMs. */
    begin() {
      if (refreshTimer || closed) return sync();
      refreshTimer = setInterval(() => { sync(); }, refreshMs);
      refreshTimer.unref();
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
      for (const id of [...playing.keys()]) await stop(id);
      if (socket) socket.close();
      socket = null;
    },
  };
}
