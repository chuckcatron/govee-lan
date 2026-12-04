import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { authorize, isAllowedHost, loadOrCreateKey, readCookie } from '../src/auth.mjs';

const KEY = 'k'.repeat(32);
const base = { method: 'GET', remoteAddress: '192.168.4.50', host: '192.168.4.10:4200', origin: undefined, cookie: undefined, contentType: undefined };

test('the Mac itself needs no key', () => {
  assert.deepEqual(authorize({ ...base, remoteAddress: '127.0.0.1', host: '127.0.0.1:4200' }, KEY), { ok: true });
  assert.deepEqual(authorize({ ...base, remoteAddress: '::1', host: 'localhost:4200' }, KEY), { ok: true });
});

test('another device needs the key cookie', () => {
  assert.equal(authorize(base, KEY).status, 401);
  assert.equal(authorize({ ...base, cookie: 'govee_key=wrong' }, KEY).status, 401);
  assert.deepEqual(authorize({ ...base, cookie: `a=1; govee_key=${KEY}` }, KEY), { ok: true });
});

test('unknown host names are refused (DNS rebinding)', () => {
  assert.equal(authorize({ ...base, remoteAddress: '127.0.0.1', host: 'evil.example.com:4200' }, KEY).status, 421);
  assert.equal(authorize({ ...base, host: undefined }, KEY).status, 421);
  for (const ok of ['localhost', '127.0.0.1:4200', '192.168.4.10', 'my-mac.local:4200', '[::1]:4200']) assert.ok(isAllowedHost(ok), ok);
});

test('changes must be same-origin JSON', () => {
  const post = { ...base, method: 'POST', cookie: `govee_key=${KEY}`, contentType: 'application/json' };
  assert.deepEqual(authorize(post, KEY), { ok: true });
  assert.deepEqual(authorize({ ...post, origin: 'http://192.168.4.10:4200' }, KEY), { ok: true });
  assert.equal(authorize({ ...post, origin: 'http://evil.example.com' }, KEY).status, 403);
  assert.equal(authorize({ ...post, origin: 'null' }, KEY).status, 403);
  assert.equal(authorize({ ...post, contentType: 'application/x-www-form-urlencoded' }, KEY).status, 415);
  assert.equal(authorize({ ...post, contentType: 'text/plain' }, KEY).status, 415);
});

test('readCookie', () => {
  assert.equal(readCookie('a=1; govee_key=abc%3D; b=2'), 'abc=');
  assert.equal(readCookie(undefined), undefined);
});

test('the key is created once, private to the user', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'govee-auth-'));
  try {
    const path = join(dir, 'ui-key');
    const first = await loadOrCreateKey(path);
    assert.match(first, /^[A-Za-z0-9_-]{32}$/);
    assert.equal(await loadOrCreateKey(path), first);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a request relayed by tailscale serve still needs the key', () => {
  const relayed = {
    ...base,
    remoteAddress: '127.0.0.1',
    host: '127.0.0.1:4200',
    forwardedHost: 'macbook.tail1234.ts.net',
    proxied: true,
  };
  assert.equal(authorize(relayed, KEY).status, 401, 'loopback, but forwarded');
  assert.deepEqual(authorize({ ...relayed, cookie: `govee_key=${KEY}` }, KEY), { ok: true });
  assert.equal(authorize({ ...relayed, cookie: `govee_key=${KEY}`, forwardedHost: 'evil.example.com' }, KEY).status, 421);
});

test('same-origin check uses the host the browser asked for', () => {
  const post = {
    ...base,
    method: 'POST',
    remoteAddress: '127.0.0.1',
    host: '127.0.0.1:4200',
    forwardedHost: 'macbook.tail1234.ts.net',
    proxied: true,
    cookie: `govee_key=${KEY}`,
    contentType: 'application/json',
  };
  assert.deepEqual(authorize({ ...post, origin: 'https://macbook.tail1234.ts.net' }, KEY), { ok: true });
  assert.equal(authorize({ ...post, origin: 'https://other.tail1234.ts.net' }, KEY).status, 403);
});

test('a forwarded host is believed only from this Mac', () => {
  const remote = { ...base, cookie: `govee_key=${KEY}`, forwardedHost: 'evil.example.com', proxied: true };
  assert.deepEqual(authorize(remote, KEY), { ok: true }, 'the real Host header is used');
  assert.equal(authorize({ ...base, remoteAddress: '127.0.0.1', host: 'evil.example.com' }, KEY).status, 421);
});

test('loopback without a local host name is not trusted as the Mac', () => {
  assert.equal(authorize({ ...base, remoteAddress: '127.0.0.1', host: 'macbook.tail1234.ts.net' }, KEY).status, 401);
});
