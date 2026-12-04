// @ts-check
// Who may use the web UI. The Mac itself always may. Any other device (a
// phone on the Wi-Fi) needs the secret key, which it gets once from a link
// and then keeps in a cookie.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export const COOKIE = 'govee_key';

/**
 * Read the key, creating it (readable by this user only) on first use.
 * @param {string} path
 * @returns {Promise<string>}
 */
export async function loadOrCreateKey(path) {
  try {
    const key = (await readFile(path, 'utf8')).trim();
    if (key.length >= 20) return key;
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'ENOENT') throw err;
  }
  await mkdir(dirname(path), { recursive: true });
  const key = randomBytes(24).toString('base64url');
  await writeFile(path, `${key}\n`, { mode: 0o600 });
  return key;
}

/**
 * Replace the key with a new one, so every phone (and every old link or QR
 * code) is shut out. Written to a temporary file first, so a crash can't
 * leave a half-written key.
 * @param {string} path
 * @returns {Promise<string>} the new key
 */
export async function replaceKey(path) {
  await mkdir(dirname(path), { recursive: true });
  const key = randomBytes(24).toString('base64url');
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${key}\n`, { mode: 0o600 });
  await rename(tmp, path);
  return key;
}

/** @param {string | undefined} address */
export function isLoopback(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

/**
 * Hosts the UI answers to: localhost, IP addresses, *.local names and
 * Tailscale's *.ts.net names. Anything else is refused, which stops a web page
 * using DNS rebinding to reach it.
 * @param {string | undefined} hostHeader
 */
export function isAllowedHost(hostHeader) {
  if (!hostHeader) return false;
  const host = hostHeader.replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1').toLowerCase();
  return (
    host === 'localhost' ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
    /^[0-9a-f:]+$/.test(host) ||
    /^[a-z0-9-]+(\.[a-z0-9-]+)*\.local$/.test(host) ||
    /^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/.test(host)
  );
}

/** @param {string | undefined} header */
export function readCookie(header, name = COOKIE) {
  for (const part of (header ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

/** Constant-time comparison. @param {string | undefined} given @param {string} key */
export function keyMatches(given, key) {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * @typedef {object} RequestFacts
 * @property {string} method
 * @property {string | undefined} remoteAddress
 * @property {string | undefined} host     the Host header
 * @property {string | undefined} origin   the Origin header
 * @property {string | undefined} cookie   the Cookie header
 * @property {string | undefined} contentType
 * @property {string | undefined} [forwardedHost]  X-Forwarded-Host
 * @property {boolean} [proxied]  any forwarding header (X-Forwarded-*, Forwarded, Tailscale-User-*) was present
 */

/**
 * The host the browser asked for. A proxy on this Mac (tailscale serve) passes
 * it in X-Forwarded-Host; that header is believed only from a local proxy.
 * @param {RequestFacts} r
 */
export function requestedHost(r) {
  return isLoopback(r.remoteAddress) && r.forwardedHost ? r.forwardedHost.split(',')[0].trim() : r.host;
}

/**
 * Typed on this Mac: from the loopback address, not forwarded by a proxy, and
 * for a local host name. A request relayed by tailscale serve also arrives
 * from loopback, but carries forwarding headers, so it still needs the key.
 * @param {RequestFacts} r
 */
export function isFromThisMac(r) {
  if (!isLoopback(r.remoteAddress) || r.proxied) return false;
  const host = (r.host ?? '').replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/**
 * @param {RequestFacts} r
 * @param {string} key
 * @returns {{ ok: true } | { ok: false, status: number, reason: string }}
 */
export function authorize(r, key) {
  const host = requestedHost(r);
  if (!isAllowedHost(host)) return { ok: false, status: 421, reason: 'unrecognised host' };
  if (!isFromThisMac(r) && !keyMatches(readCookie(r.cookie), key)) {
    return { ok: false, status: 401, reason: 'this device has not been given the key' };
  }
  if (r.method !== 'GET' && r.method !== 'HEAD') {
    // A cross-site form can't send JSON, and a cross-site fetch carries a
    // foreign Origin: either way a page elsewhere can't press the buttons.
    if (!(r.contentType ?? '').toLowerCase().startsWith('application/json')) {
      return { ok: false, status: 415, reason: 'expected JSON' };
    }
    if (r.origin !== undefined) {
      let originHost;
      try {
        originHost = new URL(r.origin).host;
      } catch {
        originHost = null;
      }
      const sameHost = (/** @type {string | undefined} */ h) =>
        (h ?? '').toLowerCase().replace(/:(80|443)$/, '');
      if (originHost === null || sameHost(originHost) !== sameHost(host)) {
        return { ok: false, status: 403, reason: 'cross-site request' };
      }
    }
  }
  return { ok: true };
}

/**
 * Facts about a request, from its headers.
 * @param {import('node:http').IncomingMessage} req
 * @returns {RequestFacts}
 */
export function requestFacts(req) {
  const h = req.headers;
  const one = (/** @type {string | string[] | undefined} */ v) => (Array.isArray(v) ? v[0] : v);
  return {
    method: req.method ?? 'GET',
    remoteAddress: req.socket.remoteAddress,
    host: h.host,
    origin: one(h.origin),
    cookie: h.cookie,
    contentType: h['content-type'],
    forwardedHost: one(h['x-forwarded-host']),
    proxied: Object.keys(h).some((name) => name.startsWith('x-forwarded-') || name === 'forwarded' || name.startsWith('tailscale-')),
  };
}

/** Whether the browser reached us over HTTPS (through a local proxy). @param {import('node:http').IncomingMessage} req */
export function isHttps(req) {
  const proto = req.headers['x-forwarded-proto'];
  return isLoopback(req.socket.remoteAddress) && (Array.isArray(proto) ? proto[0] : proto) === 'https';
}
