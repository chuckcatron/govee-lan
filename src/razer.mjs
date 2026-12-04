// @ts-check
// Streaming colors to a light over the LAN, one color per section, many times
// a second. Govee doesn't document this: it is the "razer" command the Govee
// desktop app uses for DreamView and game sync. Each message carries a small
// binary packet, base64-encoded:
//
//   enable:  BB 00 01 B1 01 <xor>          (00 at the end disables)
//   frame:   BB 00 <len> B0 00 <n> [r g b]×n <xor>    len = n×3 + 2
//
// <xor> is every byte before it XORed together. The byte after B0 switches
// a blended transition between frames on (01) or off (00). With it on, an
// H805A string blinked dark at every frame, so it is off. Frames sent to a
// light that is off leave it off (tested on H706A).

const MAX_SECTIONS = 84; // len must fit in one byte: 84×3 + 2 = 254

/** @param {number[]} bytes */
function packet(bytes) {
  const xor = bytes.reduce((a, b) => a ^ b, 0);
  return Buffer.from([...bytes, xor]).toString('base64');
}

/** @param {string} pt @returns {import('./protocol.mjs').GoveeMessage} */
const razer = (pt) => ({ msg: { cmd: 'razer', data: { pt } } });

/** Put the light in streaming mode, or take it out (on false). */
export function razerModeMessage(on = true) {
  return razer(packet([0xbb, 0x00, 0x01, 0xb1, on ? 0x01 : 0x00]));
}

/**
 * One frame: a color for each section, first to last.
 * @param {number[][]} colors  [r, g, b] each 0–255
 */
export function razerFrameMessage(colors) {
  if (colors.length < 1 || colors.length > MAX_SECTIONS) throw new RangeError(`A frame has 1 to ${MAX_SECTIONS} sections.`);
  const n = colors.length;
  const rgb = colors.flatMap((c) => c.map((v) => Math.max(0, Math.min(255, Math.round(v)))));
  return razer(packet([0xbb, 0x00, n * 3 + 2, 0xb0, 0x00, n, ...rgb]));
}
