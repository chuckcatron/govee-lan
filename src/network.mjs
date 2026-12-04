// @ts-check
// This Mac's addresses, for the links that let a phone into the web UI.
import { execFile } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { promisify } from 'node:util';

const run = promisify(execFile);

/**
 * This Mac's Tailscale name (e.g. macbook.tail1234.ts.net), or null when
 * Tailscale isn't installed or running. launchd's PATH has no Tailscale, so
 * the app's own copy of the command is tried too. GOVEE_TAILSCALE names
 * another copy (tests use it).
 * @returns {Promise<string | null>}
 */
export async function tailscaleName() {
  const bins = ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'];
  if (process.env.GOVEE_TAILSCALE) bins.unshift(process.env.GOVEE_TAILSCALE);
  for (const bin of bins) {
    try {
      // The Mac App Store build is one program for the app and the command
      // line: with no TERM (as under launchd) it tries to start the app.
      const env = { ...process.env, TERM: process.env.TERM || 'dumb' };
      const { stdout } = await run(bin, ['status', '--json'], { timeout: 5000, env });
      const name = JSON.parse(stdout)?.Self?.DNSName;
      if (typeof name === 'string' && name.endsWith('.ts.net.')) return name.slice(0, -1);
    } catch {
      // try the next place, or Tailscale isn't running
    }
  }
  return null;
}

/** This computer's IPv4 addresses on the local network, Wi-Fi/Ethernet first. */
export function lanAddresses() {
  const all = Object.entries(networkInterfaces()).flatMap(([name, list]) =>
    (list ?? []).filter((i) => i.family === 'IPv4' && !i.internal).map((i) => ({ name, address: i.address })),
  );
  const isPrivate = (/** @type {string} */ a) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a);
  return all
    .filter((i) => isPrivate(i.address) && !/^(utun|bridge|vmnet|docker|veth)/.test(i.name))
    .sort((a, b) => Number(b.name.startsWith('en')) - Number(a.name.startsWith('en')))
    .map((i) => i.address);
}

/**
 * @typedef {object} ShareLink
 * @property {'tailscale' | 'wifi'} kind
 * @property {string} url   includes the key: treat it like a password
 */

/**
 * The links that let a phone in, best first: Tailscale's HTTPS address, then
 * plain http on the home Wi-Fi (only when the server answers on the Wi-Fi).
 * @param {{ accessKey: string, port: number, wifi: boolean, tailnetName: string | null, addresses: string[] }} o
 * @returns {ShareLink[]}
 */
export function shareLinks({ accessKey, port, wifi, tailnetName, addresses }) {
  const key = encodeURIComponent(accessKey);
  /** @type {ShareLink[]} */
  const links = [];
  if (tailnetName) links.push({ kind: 'tailscale', url: `https://${tailnetName}/?key=${key}` });
  if (wifi) for (const a of addresses) links.push({ kind: 'wifi', url: `http://${a}:${port}/?key=${key}` });
  return links;
}
