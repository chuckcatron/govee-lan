// @ts-check
// A pretend Govee cloud API, shaped like the examples on developer.govee.com.
import { createServer } from 'node:http';

export const LAMP = 'AA:BB:CC:DD:EE:FF:00:11';
export const STRIP = '11:22:33:44:55:66:77:88';
export const PLUG = '77:77:77:77:77:77:77:77';

const devices = [
  {
    sku: 'H6199',
    device: LAMP,
    deviceName: 'Living Room',
    capabilities: [
      { type: 'devices.capabilities.on_off', instance: 'powerSwitch', parameters: { dataType: 'ENUM', options: [{ name: 'on', value: 1 }] } },
      { type: 'devices.capabilities.dynamic_scene', instance: 'lightScene', parameters: { dataType: 'ENUM', options: [{ name: 'Party', value: 3055 }, { name: 'Sunrise', value: 1 }] } },
      { type: 'devices.capabilities.dynamic_scene', instance: 'snapshot', parameters: { dataType: 'ENUM', options: [{ name: 'Movie night', value: 0 }] } },
      {
        type: 'devices.capabilities.segment_color_setting',
        instance: 'segmentedColorRgb',
        parameters: {
          dataType: 'STRUCT',
          fields: [
            { fieldName: 'segment', dataType: 'Array', elementRange: { min: 0, max: 14 }, elementType: 'INTEGER', required: true },
            { fieldName: 'rgb', dataType: 'INTEGER', range: { min: 0, max: 16777215 }, required: true },
          ],
        },
      },
    ],
  },
  {
    sku: 'H6110',
    device: STRIP,
    deviceName: 'Strip',
    capabilities: [{ type: 'devices.capabilities.dynamic_scene', instance: 'lightScene', parameters: { dataType: 'ENUM', options: [] } }],
  },
  { sku: 'H5179', device: '99:99:99:99:99:99:99:99', deviceName: 'Thermometer', capabilities: [] },
  {
    sku: 'H5083',
    device: PLUG,
    type: 'devices.types.socket',
    deviceName: 'Christmas tree',
    capabilities: [{ type: 'devices.capabilities.on_off', instance: 'powerSwitch', parameters: { dataType: 'ENUM', options: [{ name: 'on', value: 1 }, { name: 'off', value: 0 }] } }],
  },
];

/** @type {Record<string, object[]>} */
const scenes = {
  [LAMP]: [
    {
      type: 'devices.capabilities.dynamic_scene',
      instance: 'lightScene',
      parameters: {
        dataType: 'ENUM',
        options: [
          { name: 'Sunrise', value: { paramId: 4280, id: 3853 } },
          { name: 'Sunset', value: { paramId: 4281, id: 3854 } },
          { name: 'Sunset Glow', value: { paramId: 4282, id: 3855 } },
          { name: 'Aurora', value: { paramId: 4284, id: 3857 } },
        ],
      },
    },
  ],
  [STRIP]: [
    {
      type: 'devices.capabilities.dynamic_scene',
      instance: 'lightScene',
      parameters: { dataType: 'ENUM', options: [{ name: 'Aurora', value: { paramId: 9, id: 99 } }] },
    },
  ],
};

/** @type {Record<string, object[]>} */
const diy = {
  [LAMP]: [
    { type: 'devices.capabilities.diy_color_setting', instance: 'diyScene', parameters: { dataType: 'ENUM', options: [{ name: 'Xmas', value: 8216930 }] } },
  ],
};

export async function startFakeCloud({ apiKey = 'test-key', failDiyFor = '' } = {}) {
  /** @type {{ path: string, body: any }[]} */
  const requests = [];
  /** Plug power, by device id. */
  const power = { [PLUG]: 1 };
  /** Section colors, by device id: segment → rgb. */
  /** @type {Record<string, Record<number, number>>} */
  const sections = {};
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      requests.push({ path: req.url ?? '', body });
      const send = (/** @type {number} */ status, /** @type {object} */ json) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(json));
      };
      if (req.headers['govee-api-key'] !== apiKey) return send(401, { code: 401, message: 'Unauthorized' });
      const id = body?.payload?.device;
      switch (req.url) {
        case '/user/devices':
          return send(200, { code: 200, message: 'success', data: devices });
        case '/device/scenes':
          return send(200, { requestId: body.requestId, msg: 'success', code: 200, payload: { sku: body.payload.sku, device: id, capabilities: scenes[id] ?? [] } });
        case '/device/diy-scenes':
          if (id === failDiyFor) return send(400, { code: 400, msg: 'device not support' });
          return send(200, { requestId: body.requestId, msg: 'success', code: 200, payload: { sku: body.payload.sku, device: id, capabilities: diy[id] ?? [] } });
        case '/device/control': {
          const cap = body.payload.capability;
          if (cap.instance === 'powerSwitch') power[id] = cap.value;
          if (cap.instance === 'segmentedColorRgb') {
            sections[id] ??= {};
            for (const s of cap.value.segment) sections[id][s] = cap.value.rgb;
          }
          return send(200, { requestId: body.requestId, msg: 'success', code: 200, capability: cap });
        }
        case '/device/state':
          return send(200, {
            requestId: body.requestId,
            msg: 'success',
            code: 200,
            payload: {
              sku: body.payload.sku,
              device: id,
              capabilities: [
                { type: 'devices.capabilities.online', instance: 'online', state: { value: true } },
                { type: 'devices.capabilities.on_off', instance: 'powerSwitch', state: { value: power[id] ?? 0 } },
              ],
            },
          });
        default:
          return send(404, { code: 404, msg: 'not found' });
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());
  return {
    requests,
    power,
    sections,
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(() => resolve(undefined))),
  };
}
