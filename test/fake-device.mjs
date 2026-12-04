// @ts-check
// A pretend Govee light on 127.0.0.1, speaking the LAN API on spare ports.
import dgram from 'node:dgram';

/** @param {dgram.Socket} socket */
const bound = (socket) =>
  new Promise((resolve) => socket.bind(0, '127.0.0.1', () => resolve(socket.address().port)));

export async function freePort() {
  const socket = dgram.createSocket('udp4');
  const port = await bound(socket);
  await new Promise((resolve) => socket.close(() => resolve(undefined)));
  return /** @type {number} */ (port);
}

/** @param {{ listenPort: number, ignoreTurns?: number }} options */
export async function startFakeDevice({ listenPort, ignoreTurns = 0 }) {
  const state = { onOff: 0, brightness: 50, color: { r: 0, g: 0, b: 0 }, colorTemInKelvin: 4000 };
  /** @type {object[]} */
  const received = [];
  let turnsToIgnore = ignoreTurns;

  const control = dgram.createSocket('udp4');
  const discovery = dgram.createSocket('udp4');
  const reply = (/** @type {object} */ msg) =>
    control.send(Buffer.from(JSON.stringify({ msg })), listenPort, '127.0.0.1');

  control.on('message', (payload) => {
    const { msg } = JSON.parse(payload.toString());
    received.push(msg);
    if (msg.cmd === 'turn') {
      if (turnsToIgnore > 0) {
        turnsToIgnore -= 1;
        return;
      }
      state.onOff = msg.data.value;
    } else if (msg.cmd === 'brightness') {
      state.brightness = msg.data.value;
    } else if (msg.cmd === 'colorwc') {
      state.color = msg.data.color;
      state.colorTemInKelvin = msg.data.colorTemInKelvin;
    } else if (msg.cmd === 'devStatus') {
      reply({ cmd: 'devStatus', data: state });
    }
  });
  discovery.on('message', (payload) => {
    const { msg } = JSON.parse(payload.toString());
    if (msg.cmd === 'scan' && msg.data.account_topic === 'reserve') {
      reply({ cmd: 'scan', data: { ip: '127.0.0.1', device: 'AA:BB:CC:DD:EE:FF:00:11', sku: 'H6199' } });
    }
  });

  const controlPort = await bound(control);
  const scanPort = await bound(discovery);
  return {
    state,
    received,
    env: {
      GOVEE_SCAN_ADDRESS: '127.0.0.1',
      GOVEE_SCAN_PORT: String(scanPort),
      GOVEE_LISTEN_PORT: String(listenPort),
      GOVEE_CONTROL_PORT: String(controlPort),
    },
    close() {
      control.close();
      discovery.close();
    },
  };
}
