// @ts-check
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { shareLinks, tailscaleName } from '../src/network.mjs';

const base = { accessKey: 'k+y/1', port: 4200, tailnetName: 'mac.tail1.ts.net', addresses: ['192.168.1.5'] };

test('the Tailscale link comes first, then Wi-Fi links when the UI answers on the Wi-Fi', () => {
  assert.deepEqual(shareLinks({ ...base, wifi: true }), [
    { kind: 'tailscale', url: 'https://mac.tail1.ts.net/?key=k%2By%2F1' },
    { kind: 'wifi', url: 'http://192.168.1.5:4200/?key=k%2By%2F1' },
  ]);
});

test('no Wi-Fi link when the UI is on the Mac only, and none at all without Tailscale', () => {
  assert.deepEqual(shareLinks({ ...base, wifi: false }).map((l) => l.kind), ['tailscale']);
  assert.deepEqual(shareLinks({ ...base, wifi: false, tailnetName: null }), []);
});

test('the Tailscale name is found even with no TERM, as under launchd', async () => {
  // Like the Mac App Store build: without TERM it tries to start the app instead.
  const dir = await mkdtemp(join(tmpdir(), 'govee-ts-'));
  const fake = join(dir, 'tailscale');
  await writeFile(fake, '#!/bin/sh\n[ -n "$TERM" ] || { echo "GUI failed to start" >&2; exit 1; }\necho \'{"Self":{"DNSName":"mac.tail1.ts.net."}}\'\n');
  await chmod(fake, 0o755);
  const saved = { term: process.env.TERM, bin: process.env.GOVEE_TAILSCALE };
  delete process.env.TERM;
  process.env.GOVEE_TAILSCALE = fake;
  try {
    assert.equal(await tailscaleName(), 'mac.tail1.ts.net');
  } finally {
    if (saved.term === undefined) delete process.env.TERM;
    else process.env.TERM = saved.term;
    if (saved.bin === undefined) delete process.env.GOVEE_TAILSCALE;
    else process.env.GOVEE_TAILSCALE = saved.bin;
    await rm(dir, { recursive: true, force: true });
  }
});
