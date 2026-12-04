// @ts-check
// Smart plugs (such as the H5083): on and off only, and only through Govee's
// cloud, so they need the internet and an API key. The plug list comes with
// "scenes refresh" and is saved alongside the scenes.

/** @typedef {import('./cloud.mjs').Plug} Plug */
/** @typedef {import('./cloud.mjs').CloudClient} CloudClient */

const POWER = 'devices.capabilities.on_off';

/** @param {import('./cloud.mjs').SceneCatalog | null} catalog @returns {Plug[]} */
export function plugsOf(catalog) {
  return Array.isArray(catalog?.plugs) ? catalog.plugs : [];
}

/**
 * Plugs by name or id, any case. No names, or "all", means every plug.
 * @param {Plug[]} plugs
 * @param {string[]} targets
 * @returns {Plug[]}
 */
export function resolvePlugs(plugs, targets) {
  if (targets.length === 0 || targets.some((t) => t.toLowerCase() === 'all')) return plugs;
  return targets.map((t) => {
    const lower = t.toLowerCase();
    const found = plugs.find((p) => p.name.toLowerCase() === lower || p.id.toLowerCase() === lower);
    if (!found) throw new RangeError(`No plug called "${t}". Plugs: ${plugs.map((p) => p.name).join(', ') || 'none'}.`);
    return found;
  });
}

/**
 * Whether a plug is on, or null when Govee says it is offline.
 * @param {CloudClient} client
 * @param {Plug} plug
 * @returns {Promise<boolean | null>}
 */
export async function readPlug(client, plug) {
  const state = await client.state(plug.sku, plug.id);
  if (state.online === false) return null;
  return Number(state.powerSwitch) === 1;
}

/** @param {CloudClient} client @param {Plug} plug @param {boolean} on */
export async function setPlug(client, plug, on) {
  await client.control(plug.sku, plug.id, { type: POWER, instance: 'powerSwitch', value: on ? 1 : 0 });
}
