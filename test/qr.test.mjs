// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import jsQR from 'jsqr';
import { encodeQr, qrSvg, qrTerminal } from '../src/qr.mjs';

/** Draw the modules as RGBA pixels with a quiet zone, and decode them. @param {boolean[][]} modules */
function decode(modules, scale = 4) {
  const quiet = 4;
  const side = (modules.length + quiet * 2) * scale;
  const data = new Uint8ClampedArray(side * side * 4).fill(255);
  modules.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (!dark) return;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const i = (((y + quiet) * scale + dy) * side + (x + quiet) * scale + dx) * 4;
          data[i] = data[i + 1] = data[i + 2] = 0;
        }
      }
    }),
  );
  return jsQR(data, side, side)?.data;
}

const link = 'https://my-mac.tail1234.ts.net/?key=';

test('codes of every version from 1 to 10 decode back to the text', () => {
  const seen = new Set();
  for (const ecl of /** @type {const} */ (['L', 'M'])) {
    for (let len = 1; len <= 213; len += 4) {
      const text = `${link}${'x'.repeat(len)}`.slice(0, len);
      const modules = encodeQr(text, { ecl });
      seen.add(modules.length);
      assert.equal(decode(modules), text, `ecl ${ecl}, ${len} bytes, ${modules.length} modules`);
    }
  }
  for (let ver = 1; ver <= 10; ver++) assert.ok(seen.has(ver * 4 + 17), `version ${ver} was exercised`);
});

test('a real-looking access link decodes, including UTF-8', () => {
  const text = `${link}Zk3mQ9vX_r2-Lp8sT1wYbN4cH7dF0aGe`;
  assert.equal(decode(encodeQr(text)), text);
  assert.equal(decode(encodeQr('Lümen ✓')), 'Lümen ✓');
});

test('too much text is refused', () => {
  assert.throws(() => encodeQr('x'.repeat(400)), RangeError);
});

test('the SVG and terminal renderings are well formed', () => {
  const modules = encodeQr('hello');
  const svg = qrSvg(modules);
  assert.match(svg, /^<svg [^>]*viewBox="0 0 29 29"/);
  assert.ok(svg.endsWith('</svg>'));
  const lines = qrTerminal(modules).split('\n');
  assert.equal(lines.length, Math.ceil((21 + 4) / 2));
});
