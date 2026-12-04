// @ts-check
// Color patterns: a few colors laid along a string of lights, one color per
// section.
//
// A still pattern goes through Govee's cloud (segmentedColorRgb), one request
// per color. Govee allows about 10 requests a minute per light, so a pattern
// has at most 6 colors, and a fade at most 6 steps.
//
// A moving pattern (chase, twinkle, breathe) is streamed from this computer
// over the LAN instead, many frames a second (see razer.mjs and animator.mjs).
import { readFile } from 'node:fs/promises';
import { writeJson } from './schedule.mjs';

export const MAX_COLORS = 6;
export const STYLES = /** @type {const} */ (['alternate', 'blocks', 'fade']);
export const MOTIONS = /** @type {const} */ (['still', 'chase', 'twinkle', 'breathe']);
/** Milliseconds per step at each speed, slow (1) to fast (5). */
export const STEP_MS = [2000, 1200, 800, 500, 300];
/** The shortest time between frames. Faster looked wrong on Peak lights. */
export const MIN_FRAME_MS = 250;

/**
 * @typedef {object} Pattern
 * @property {string} name
 * @property {'alternate' | 'blocks' | 'fade'} style
 *   alternate: the colors repeat along the string, `width` sections each;
 *   blocks: the string is split into one equal block per color;
 *   fade: the colors blend from one end to the other, in up to 6 steps.
 * @property {number} width     sections per color, for alternate (1–5)
 * @property {string[]} colors  "#rrggbb", 1 to 6 of them
 * @property {'still' | 'chase' | 'twinkle' | 'breathe'} [motion]
 *   still (the default): set once, through the cloud;
 *   chase: the pattern slides along the string;
 *   twinkle: random sections dim and come back;
 *   breathe: the whole string fades down and up.
 * @property {number} [speed]  1 (slow) to 5 (fast), for a moving pattern
 */

const HEX = /^#[0-9a-f]{6}$/;

/**
 * Check a pattern and tidy it. Throws RangeError on bad values.
 * @param {any} input
 * @returns {Pattern}
 */
export function validatePattern(input) {
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 40) throw new RangeError('A pattern needs a name of up to 40 characters.');
  const style = input.style ?? 'alternate';
  if (!STYLES.includes(style)) throw new RangeError('The style must be alternate, blocks or fade.');
  const width = Number(input.width ?? 1);
  if (!Number.isInteger(width) || width < 1 || width > 5) throw new RangeError('Sections per color must be 1 to 5.');
  /** @type {string[]} */
  const colors = Array.isArray(input.colors) ? input.colors.map((/** @type {unknown} */ c) => String(c).toLowerCase()) : [];
  if (colors.length < 1 || colors.length > MAX_COLORS) throw new RangeError(`A pattern has 1 to ${MAX_COLORS} colors.`);
  if (!colors.every((c) => HEX.test(c))) throw new RangeError('Colors must be written #rrggbb.');
  const motion = input.motion ?? 'still';
  if (!MOTIONS.includes(motion)) throw new RangeError('The motion must be still, chase, twinkle or breathe.');
  const speed = Number(input.speed ?? 3);
  if (!Number.isInteger(speed) || speed < 1 || speed > 5) throw new RangeError('The speed must be 1 to 5.');
  return { name, style, width, colors, motion, speed };
}

/** @param {Pattern} pattern */
export const isMoving = (pattern) => (pattern.motion ?? 'still') !== 'still';

/** @param {string} hex */
const toRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** @param {number[]} rgb */
const toHex = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

/**
 * The color of each of `count` sections.
 * @param {Pattern} pattern
 * @param {number} count
 * @param {number} [fadeSteps]  most steps in a fade (the cloud's limit by default)
 * @returns {string[]}
 */
export function sectionColors(pattern, count, fadeSteps = MAX_COLORS) {
  const { colors, style, width } = pattern;
  const k = colors.length;
  return Array.from({ length: count }, (_, i) => {
    if (k === 1) return colors[0];
    if (style === 'alternate') return colors[Math.floor(i / width) % k];
    if (style === 'blocks') return colors[Math.min(k - 1, Math.floor((i * k) / count))];
    // fade: up to fadeSteps bands, each a blend between neighbouring colors
    const steps = Math.min(fadeSteps, count);
    const band = Math.min(steps - 1, Math.floor((i * steps) / count));
    const t = steps === 1 ? 0 : band / (steps - 1);
    const pos = t * (k - 1);
    const lo = Math.min(k - 2, Math.floor(pos));
    const f = pos - lo;
    const a = toRgb(colors[lo]);
    const b = toRgb(colors[lo + 1]);
    return toHex(a.map((v, j) => v + (b[j] - v) * f));
  });
}

/**
 * How often a moving pattern needs a new frame.
 * @param {Pattern} pattern
 */
export function frameMs(pattern) {
  const step = STEP_MS[(pattern.speed ?? 3) - 1];
  return pattern.motion === 'breathe' ? MIN_FRAME_MS : Math.max(MIN_FRAME_MS, step);
}

/**
 * A number from 0 to 1 that looks random but is the same for the same inputs,
 * so a twinkle can be tested.
 * @param {number} a @param {number} b
 */
function noise(a, b) {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * The colors of a moving pattern at a moment, one [r, g, b] per section in use.
 * @param {Pattern} pattern
 * @param {number} count  sections in use
 * @param {number} t      milliseconds since it started
 * @returns {number[][]}
 */
export function frameAt(pattern, count, t) {
  // Over the LAN a fade isn't limited to 6 steps.
  const base = sectionColors(pattern, count, count).map(toRgb);
  const stepMs = STEP_MS[(pattern.speed ?? 3) - 1];
  const step = Math.floor(t / stepMs);
  switch (pattern.motion) {
    case 'chase':
      // Moves away from the start of the string, one section a step.
      return base.map((_, i) => base[(((i - step) % count) + count) % count]);
    case 'twinkle':
      // About a third of the sections dim each step.
      return base.map((rgb, i) => (noise(step, i) < 0.33 ? rgb.map((v) => v * 0.15) : rgb));
    case 'breathe': {
      // From full to 15% and back, over 8 steps.
      const level = 0.15 + 0.85 * (0.5 + 0.5 * Math.cos((2 * Math.PI * t) / (stepMs * 8)));
      return base.map((rgb) => rgb.map((v) => v * level));
    }
    default:
      return base;
  }
}

/**
 * Sections grouped by color, one cloud request each.
 * @param {string[]} colors one per section
 * @returns {{ rgb: number, segment: number[] }[]}
 */
export function colorGroups(colors) {
  /** @type {Map<string, number[]>} */
  const groups = new Map();
  colors.forEach((c, i) => groups.set(c, [...(groups.get(c) ?? []), i]));
  return [...groups].map(([hex, segment]) => ({ rgb: parseInt(hex.slice(1), 16), segment }));
}

/**
 * Send a pattern to a light, one request per color.
 * @param {import('./cloud.mjs').CloudClient} client
 * @param {{ sku: string, id: string }} light
 * @param {Pattern} pattern
 * @param {number} sections  sections in use (a shortened string has fewer)
 */
export async function applyPattern(client, light, pattern, sections) {
  for (const group of colorGroups(sectionColors(pattern, sections))) {
    await client.control(light.sku, light.id, {
      type: 'devices.capabilities.segment_color_setting',
      instance: 'segmentedColorRgb',
      value: group,
    });
  }
}

/**
 * Light the string so its length can be counted: every section in use green,
 * the last one red, and any beyond it dark. When the count is right, the red
 * section is the last one on the string.
 * @param {import('./cloud.mjs').CloudClient} client
 * @param {{ sku: string, id: string }} light
 * @param {number} sections  the count to show
 * @param {number} total     every section the light reports
 */
export async function showSections(client, light, sections, total) {
  const colors = Array.from({ length: total }, (_, i) => (i < sections - 1 ? '#00ff00' : i === sections - 1 ? '#ff0000' : '#000000'));
  for (const group of colorGroups(colors)) {
    await client.control(light.sku, light.id, {
      type: 'devices.capabilities.segment_color_setting',
      instance: 'segmentedColorRgb',
      value: group,
    });
  }
}

/** @param {string} path @returns {Promise<Pattern[]>} */
export async function loadPatterns(path) {
  try {
    const data = JSON.parse(await readFile(path, 'utf8'));
    return Array.isArray(data?.patterns) ? data.patterns : [];
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return [];
    throw new Error(`Could not read ${path}: ${/** @type {Error} */ (err).message}`);
  }
}

/** @param {string} path @param {Pattern[]} patterns */
export function savePatterns(path, patterns) {
  return writeJson(path, { patterns });
}

/** @param {Pattern[]} patterns @param {string} name */
export function findPattern(patterns, name) {
  const lower = name.trim().toLowerCase();
  return patterns.find((p) => p.name.toLowerCase() === lower);
}
