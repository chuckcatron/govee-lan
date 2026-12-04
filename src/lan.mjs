// @ts-check
import dgram from 'node:dgram';
import {
  CONTROL_PORT,
  LISTEN_PORT,
  SCAN_ADDRESS,
  SCAN_PORT,
  parseReply,
  scanMessage,
  statusMessage,
} from './protocol.mjs';

/**
 * @typedef {object} LanOptions
 * @property {string} [scanAddress]  where discovery is sent (default: the Govee multicast group)
 * @property {number} [scanPort]
 * @property {number} [listenPort]   where devices reply (Govee fixes this at 4002)
 * @property {number} [controlPort]
 * @property {string} [iface]        local IPv4 address of the interface to use for multicast
 */

/**
 * @typedef {object} FoundDevice
 * @property {string} ip
 * @property {string} id   the device's MAC-like id
 * @property {string} sku  the model, e.g. H6199
 */

/** Options from the environment, so tests (and odd networks) can move the ports. */
export function lanOptionsFromEnv(env = process.env) {
  /** @type {LanOptions} */
  const options = {};
  if (env.GOVEE_SCAN_ADDRESS) options.scanAddress = env.GOVEE_SCAN_ADDRESS;
  if (env.GOVEE_SCAN_PORT) options.scanPort = Number(env.GOVEE_SCAN_PORT);
  if (env.GOVEE_LISTEN_PORT) options.listenPort = Number(env.GOVEE_LISTEN_PORT);
  if (env.GOVEE_CONTROL_PORT) options.controlPort = Number(env.GOVEE_CONTROL_PORT);
  if (env.GOVEE_IFACE) options.iface = env.GOVEE_IFACE;
  return options;
}

/**
 * Bind the reply port. Devices always answer on 4002, so only one program on
 * this computer can listen for them at a time.
 * @param {LanOptions} options
 * @returns {Promise<dgram.Socket>}
 */
function openListener(options) {
  const port = options.listenPort ?? LISTEN_PORT;
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  return new Promise((resolve, reject) => {
    socket.once('error', (err) => {
      socket.close();
      if (/** @type {NodeJS.ErrnoException} */ (err).code === 'EADDRINUSE') {
        reject(new Error(`UDP port ${port} is in use. Another Govee app (Home Assistant, Homebridge…) may be listening on it.`));
      } else {
        reject(err);
      }
    });
    socket.bind(port, () => {
      socket.removeAllListeners('error');
      socket.on('error', () => {});
      const group = options.scanAddress ?? SCAN_ADDRESS;
      if (isMulticast(group)) {
        try {
          socket.addMembership(group, options.iface);
        } catch {
          // Replies normally come back unicast, so membership is only a bonus.
        }
      }
      resolve(socket);
    });
  });
}

/** @param {string} address */
function isMulticast(address) {
  const first = Number(address.split('.')[0]);
  return first >= 224 && first <= 239;
}

/**
 * @param {dgram.Socket} socket
 * @param {object} message
 * @param {string} address
 * @param {number} port
 * @returns {Promise<void>}
 */
function sendOn(socket, message, address, port) {
  const payload = Buffer.from(JSON.stringify(message));
  return new Promise((resolve, reject) => {
    socket.send(payload, port, address, (err) => (err ? reject(err) : resolve()));
  });
}

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Discover devices. The request goes out three times across the window,
 * because UDP can drop a packet.
 * @param {LanOptions & { timeoutMs?: number }} [options]
 * @returns {Promise<FoundDevice[]>}
 */
export async function scan(options = {}) {
  const timeoutMs = options.timeoutMs ?? 2000;
  const socket = await openListener(options);
  /** @type {Map<string, FoundDevice>} */
  const found = new Map();
  socket.on('message', (payload) => {
    const reply = parseReply(payload);
    if (reply?.cmd !== 'scan') return;
    const { ip, device, sku } = reply.data;
    if (typeof ip !== 'string' || typeof device !== 'string') return;
    found.set(device, { ip, id: device, sku: typeof sku === 'string' ? sku : 'unknown' });
  });

  const address = options.scanAddress ?? SCAN_ADDRESS;
  const port = options.scanPort ?? SCAN_PORT;
  try {
    if (options.iface && isMulticast(address)) socket.setMulticastInterface(options.iface);
    for (let i = 0; i < 3; i += 1) {
      await sendOn(socket, scanMessage(), address, port);
      await sleep(timeoutMs / 3);
    }
  } finally {
    socket.close();
  }
  return [...found.values()].sort((a, b) => a.ip.localeCompare(b.ip, undefined, { numeric: true }));
}

/**
 * Send one command to each address. The LAN API does not acknowledge
 * commands; read the state back with statusMany to confirm.
 * @param {string[]} ips
 * @param {object} message
 * @param {LanOptions} [options]
 */
export async function sendCommand(ips, message, options = {}) {
  const socket = dgram.createSocket('udp4');
  try {
    await Promise.all(ips.map((ip) => sendOn(socket, message, ip, options.controlPort ?? CONTROL_PORT)));
  } finally {
    socket.close();
  }
}

/**
 * @typedef {object} DeviceStatus
 * @property {boolean} on
 * @property {number} brightness
 * @property {import('./protocol.mjs').Rgb} color
 * @property {number} colorTemInKelvin
 */

/**
 * Ask each device for its state. A device that does not answer in time maps
 * to null.
 * @param {string[]} ips
 * @param {LanOptions & { timeoutMs?: number }} [options]
 * @returns {Promise<Map<string, DeviceStatus | null>>}
 */
export async function statusMany(ips, options = {}) {
  const timeoutMs = options.timeoutMs ?? 1500;
  /** @type {Map<string, DeviceStatus | null>} */
  const results = new Map(ips.map((ip) => [ip, null]));
  if (ips.length === 0) return results;

  const socket = await openListener(options);
  let pending = ips.length;
  /** @type {() => void} */
  let done = () => {};
  const allAnswered = new Promise((resolve) => {
    done = () => resolve(undefined);
  });

  socket.on('message', (payload, rinfo) => {
    const reply = parseReply(payload);
    if (reply?.cmd !== 'devStatus' || !results.has(rinfo.address) || results.get(rinfo.address)) return;
    const d = reply.data;
    results.set(rinfo.address, {
      on: d.onOff === 1,
      brightness: Number(d.brightness ?? 0),
      color: { r: Number(d.color?.r ?? 0), g: Number(d.color?.g ?? 0), b: Number(d.color?.b ?? 0) },
      colorTemInKelvin: Number(d.colorTemInKelvin ?? 0),
    });
    pending -= 1;
    if (pending === 0) done();
  });

  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  try {
    const port = options.controlPort ?? CONTROL_PORT;
    await Promise.all(ips.map((ip) => sendOn(socket, statusMessage(), ip, port)));
    await Promise.race([allAnswered, new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); })]);
  } finally {
    clearTimeout(timer);
    socket.close();
  }
  return results;
}
