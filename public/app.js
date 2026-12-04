// Lights UI. Talks to the govee-lan server's JSON API; no build step.
'use strict';

const SWATCHES = [
  ['red', '#ff0000'],
  ['orange', '#ff7800'],
  ['yellow', '#ffc800'],
  ['green', '#00ff00'],
  ['cyan', '#00ffff'],
  ['blue', '#0000ff'],
  ['purple', '#8000ff'],
  ['magenta', '#ff00ff'],
  ['pink', '#ff5096'],
  ['white', '#ffffff'],
];

// Starting points in the pattern editor.
const PRESETS = [
  { name: 'Candy cane', style: 'alternate', width: 1, colors: ['#ff0000', '#ffffff'] },
  { name: 'Christmas', style: 'alternate', width: 2, colors: ['#ff0000', '#00ff00'] },
  { name: 'Red, white and green', style: 'blocks', width: 1, colors: ['#ff0000', '#ffffff', '#00ff00'] },
  { name: 'Stars and stripes', style: 'blocks', width: 1, colors: ['#ff0000', '#ffffff', '#0000ff'] },
  { name: 'Halloween', style: 'alternate', width: 1, colors: ['#ff7800', '#8000ff'] },
  { name: 'Winter', style: 'fade', width: 1, colors: ['#ffffff', '#00ffff', '#0000ff'] },
];
const MAX_COLORS = 6;
// The same timing as the server (src/patterns.mjs).
const STEP_MS = [2000, 1200, 800, 500, 300];
const MIN_FRAME_MS = 250;
const MOTION_NAMES = { chase: 'Chase', twinkle: 'Twinkle', breathe: 'Breathe' };
const isMoving = (p) => Boolean(p && p.motion && p.motion !== 'still');

const $ = (selector, root = document) => root.querySelector(selector);
const cards = new Map();
let busyCount = 0;
let pollTimer = null;

// ---------- API ----------

async function api(path, body) {
  const response = await fetch(path, body === undefined
    ? { cache: 'no-store' }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let json = null;
  try { json = await response.json(); } catch { /* not JSON */ }
  if (!response.ok) throw new Error(json?.error ?? `HTTP ${response.status}`);
  return json;
}

async function busy(fn, card) {
  busyCount += 1;
  card?.classList.add('busy');
  try {
    return await fn();
  } catch (err) {
    toast(err.message, true);
    return null;
  } finally {
    busyCount -= 1;
    card?.classList.remove('busy');
  }
}

// ---------- Rendering ----------

function rgbToHex({ r, g, b }) {
  return `#${[r, g, b].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('')}`;
}

function kelvinToCss(k) {
  // Rough warm-to-cool white, for the glow only.
  const t = (k - 2000) / 7000;
  const lerp = (a, b) => Math.round(a + (b - a) * t);
  return `rgb(255, ${lerp(170, 235)}, ${lerp(90, 255)})`;
}

function relative(iso) {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : new Date(iso).toLocaleDateString();
}

const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function buildCard(light) {
  const node = $('#light-template').content.firstElementChild.cloneNode(true);
  node.dataset.id = light.id;
  const path = (action) => `/api/lights/${encodeURIComponent(light.id)}/${action}`;
  const send = (action, body) => busy(async () => {
    const result = await api(path(action), body);
    if (result?.light) updateCard(node, { ...result.light, scenes: node._scenes });
    return result;
  }, node);

  $('.power', node).addEventListener('change', (e) => send('power', { on: e.target.checked }));
  $('.copy-all', node).addEventListener('click', () => copyToAll(node, light));

  const brightness = $('.brightness', node);
  brightness.addEventListener('input', () => { $('.brightness-value', node).textContent = `${brightness.value}%`; });
  brightness.addEventListener('change', () => send('brightness', { value: Number(brightness.value) }));

  const swatches = $('.swatches', node);
  for (const [name, hex] of SWATCHES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.title = name;
    b.setAttribute('aria-label', name);
    b.style.setProperty('--swatch', hex);
    b.addEventListener('click', () => send('color', { color: hex }));
    swatches.append(b);
  }
  $('.color-input', node).addEventListener('change', (e) => send('color', { color: e.target.value }));

  const kelvin = $('.kelvin', node);
  kelvin.addEventListener('input', () => { $('.kelvin-value', node).textContent = `${kelvin.value} K`; });
  kelvin.addEventListener('change', () => send('temp', { kelvin: Number(kelvin.value) }));

  for (const tab of node.querySelectorAll('[data-tab]')) {
    tab.addEventListener('click', () => selectTab(node, tab.dataset.tab));
  }

  const sceneInput = $('.scene-input', node);
  sceneInput.addEventListener('input', () => renderScenes(node));
  const applyScene = (name) => {
    if (!name) return;
    send('scene', { name }).then((r) => { if (r) toast(`${light.name}: ${name}`); });
  };
  $('.scene-apply', node).addEventListener('click', () => applyScene(sceneInput.value.trim()));
  sceneInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') applyScene(sceneInput.value.trim()); });
  $('.scene-list', node).addEventListener('click', (e) => {
    const chip = e.target.closest('.scene-chip');
    if (chip) {
      sceneInput.value = chip.textContent;
      renderScenes(node);
      applyScene(chip.textContent);
    }
  });

  // Patterns
  $('.pattern-list', node).addEventListener('click', (e) => {
    const row = e.target.closest('.pattern-row');
    if (!row) return;
    node._patternSel = row.dataset.name;
    renderPatterns(node);
  });
  $('.pattern-here', node).addEventListener('click', () => {
    const name = node._patternSel;
    if (name) send('pattern', { name }).then((r) => { if (r) toast(`${light.name}: ${name}`); });
  });
  $('.pattern-all', node).addEventListener('click', () => applyPatternToAll(node._patternSel));
  $('.pattern-edit', node).addEventListener('click', () => openPatternEditor(node, patterns.find((p) => p.name === node._patternSel)));
  $('.pattern-new', node).addEventListener('click', () => openPatternEditor(node, null));
  const setCount = (n) => {
    const total = node._sections?.total ?? 1;
    node._count = Math.max(1, Math.min(total, n));
    $('.sections-value', node).textContent = String(node._count);
  };
  $('.sections-minus', node).addEventListener('click', () => setCount((node._count ?? 1) - 1));
  $('.sections-plus', node).addEventListener('click', () => setCount((node._count ?? 1) + 1));
  $('.sections-show', node).addEventListener('click', () => send('showsections', { count: node._count }));
  $('.sections-save', node).addEventListener('click', () => {
    send('sections', { count: node._count }).then((r) => { if (r) toast(`${light.name}: ${node._count} sections in use`); });
  });
  node._setCount = setCount;

  selectTab(node, 'color');
  return node;
}

/** The color of each section: the same rules as the server (src/patterns.mjs). */
function sectionColors(pattern, count, fadeSteps = MAX_COLORS) {
  const { colors, style, width } = pattern;
  const k = colors.length;
  const toRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const toHex = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
  return Array.from({ length: count }, (_, i) => {
    if (k === 1) return colors[0];
    if (style === 'alternate') return colors[Math.floor(i / width) % k];
    if (style === 'blocks') return colors[Math.min(k - 1, Math.floor((i * k) / count))];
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

/** The same "random" as the server, so the preview twinkles like the lights. */
function noise(a, b) {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** A moving pattern at a moment, as CSS colors: the same rules as the server. */
function frameAt(pattern, count, t) {
  const base = sectionColors(pattern, count, count).map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));
  const stepMs = STEP_MS[(pattern.speed ?? 3) - 1];
  const step = Math.floor(t / stepMs);
  let out = base;
  if (pattern.motion === 'chase') out = base.map((_, i) => base[(((i - step) % count) + count) % count]);
  else if (pattern.motion === 'twinkle') out = base.map((rgb, i) => (noise(step, i) < 0.33 ? rgb.map((v) => v * 0.15) : rgb));
  else if (pattern.motion === 'breathe') {
    const level = 0.15 + 0.85 * (0.5 + 0.5 * Math.cos((2 * Math.PI * t) / (stepMs * 8)));
    out = base.map((rgb) => rgb.map((v) => v * level));
  }
  return out.map((rgb) => `rgb(${rgb.map(Math.round).join(' ')})`);
}

function frameMs(pattern) {
  const step = STEP_MS[(pattern.speed ?? 3) - 1];
  return pattern.motion === 'breathe' ? MIN_FRAME_MS : Math.max(MIN_FRAME_MS, step);
}

/** A small bar of colored sections. */
function strip(pattern, count, className = 'strip') {
  const bar = document.createElement('div');
  bar.className = className;
  for (const c of sectionColors(pattern, count)) {
    const s = document.createElement('span');
    s.style.setProperty('--c', c);
    bar.append(s);
  }
  return bar;
}

function renderPatterns(node) {
  const sections = node._sections;
  $('[data-tab="pattern"]', node).hidden = !sections;
  if (!sections) return;
  const count = sections.inUse;
  if (node._patternSel && !patterns.some((p) => p.name === node._patternSel)) node._patternSel = null;
  $('.pattern-empty', node).hidden = patterns.length > 0;
  $('.pattern-list', node).replaceChildren(...patterns.map((p) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'pattern-row';
    row.dataset.name = p.name;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(p.name === node._patternSel));
    row.classList.toggle('current', node._mode?.kind === 'pattern' && node._mode.name === p.name);
    const name = document.createElement('span');
    name.className = 'pattern-name';
    name.textContent = isMoving(p) ? `${p.name} · ${MOTION_NAMES[p.motion]}` : p.name;
    row.append(strip(p, count), name);
    return row;
  }));
  for (const b of ['.pattern-here', '.pattern-all', '.pattern-edit']) $(b, node).disabled = !node._patternSel;
  $('.sections-count', node).textContent = `${sections.inUse} of ${sections.total}`;
  if (!$('.sections', node).open || node._count === undefined) node._setCount(sections.inUse);
}

/** Show what this light shows on every other light. */
async function copyToAll(node, light) {
  const name = $('.light-name', node).textContent || light.name;
  const what = modeView(node._mode)?.text;
  const showing = what ? ` (${what})` : '';
  if (!window.confirm(`Copy ${name} to all lights?\n\nThe others switch on and show the same${showing}, at the same brightness.`)) return;
  const result = await busy(() => api(`/api/lights/${encodeURIComponent(light.id)}/copy`, {}), node);
  if (!result) return;
  for (const l of result.lights) {
    const card = cards.get(l.id);
    if (card) updateCard(card, { ...l, scenes: card._scenes });
  }
  const parts = [];
  if (result.copied.length) parts.push(`Copied to ${result.copied.join(', ')}.`);
  if (result.skipped.length) parts.push(`${result.skipped.join(', ')} can't show it, so left as is.`);
  if (result.problems.length) parts.push(result.problems.join(' · '));
  if (!result.copied.length && !result.skipped.length && !result.problems.length) parts.push('There are no other lights.');
  toast(parts.join(' '), result.problems.length > 0);
}

async function applyPatternToAll(name) {
  if (!name) return;
  const result = await busy(() => api('/api/all/pattern', { name }));
  if (!result) return;
  for (const light of result.lights) {
    const node = cards.get(light.id);
    if (node) updateCard(node, { ...light, scenes: node._scenes });
  }
  if (result.problems.length) toast(result.problems.join(' · '), true);
  else toast(`${name} on all lights`);
}

// ---------- Pattern editor ----------

let editing = null; // { node, original }
let draft = null;

function openPatternEditor(node, pattern) {
  editing = { node, original: pattern };
  draft = pattern
    ? { ...pattern, colors: [...pattern.colors] }
    : { name: '', style: 'alternate', width: 1, colors: ['#ff0000', '#ffffff'], motion: 'still', speed: 3 };
  draft.motion ??= 'still';
  draft.speed ??= 3;
  $('#pattern-editor-title').textContent = pattern ? 'Edit pattern' : 'New pattern';
  $('#pattern-presets').hidden = Boolean(pattern);
  $('#pattern-delete').hidden = !pattern;
  $('#preset-list').replaceChildren(...PRESETS.map((preset) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'preset';
    const name = document.createElement('span');
    name.textContent = preset.name;
    b.append(strip(preset, 10), name);
    b.addEventListener('click', () => {
      const taken = new Set(patterns.map((p) => p.name.toLowerCase()));
      draft = { ...preset, colors: [...preset.colors], motion: draft.motion, speed: draft.speed, name: taken.has(preset.name.toLowerCase()) ? '' : preset.name };
      renderDraft();
    });
    return b;
  }));
  renderDraft();
  $('#pattern-editor').showModal();
}

function renderDraft() {
  $('#pattern-name').value = draft.name;
  for (const b of document.querySelectorAll('[data-style]')) b.setAttribute('aria-checked', String(b.dataset.style === draft.style));
  $('#pattern-width-field').hidden = draft.style !== 'alternate';
  $('#pattern-width').value = String(draft.width);
  for (const b of document.querySelectorAll('[data-motion]')) b.setAttribute('aria-checked', String(b.dataset.motion === draft.motion));
  $('#pattern-speed-field').hidden = !isMoving(draft);
  $('#pattern-speed').value = String(draft.speed);
  $('#pattern-colors').replaceChildren(...draft.colors.map((c, i) => {
    const wrap = document.createElement('div');
    wrap.className = 'pattern-color';
    const input = document.createElement('input');
    input.type = 'color';
    input.value = c;
    input.setAttribute('aria-label', `Color ${i + 1}`);
    input.addEventListener('input', () => { draft.colors[i] = input.value; renderPreview(); });
    wrap.append(input);
    if (draft.colors.length > 1) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      remove.setAttribute('aria-label', `Remove color ${i + 1}`);
      remove.addEventListener('click', () => { draft.colors.splice(i, 1); renderDraft(); });
      wrap.append(remove);
    }
    return wrap;
  }));
  $('#pattern-add-color').disabled = draft.colors.length >= MAX_COLORS;
  renderPreview();
}

let previewTimer = null;

function renderPreview() {
  clearInterval(previewTimer);
  previewTimer = null;
  const count = editing?.node?._sections?.inUse ?? 15;
  $('#pattern-preview').replaceWith(strip(draft, count, 'pattern-preview'));
  $('.pattern-preview').id = 'pattern-preview';
  const name = editing?.node ? $('.light-name', editing.node).textContent : 'a light';
  const note = [`How it looks on ${name} (${count} sections).`];
  if (isMoving(draft)) {
    // Play it here the way the Mac will play it on the lights.
    const spans = [...$('#pattern-preview').children];
    const began = performance.now();
    const show = () => frameAt(draft, count, performance.now() - began).forEach((c, i) => spans[i]?.style.setProperty('--c', c));
    show();
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) previewTimer = setInterval(show, frameMs(draft));
    note.push('Moving patterns are sent from the Mac over the home Wi-Fi, so they move while the Mac is awake.'
      + ' A light that is off stays off, and starts moving when it is switched on.');
  } else if (draft.colors.length > 1 && draft.style === 'fade') {
    note.push('A still fade has at most 6 steps.');
  }
  $('#pattern-preview-note').textContent = note.join(' ');
}

async function savePattern(event) {
  event.preventDefault();
  draft.name = $('#pattern-name').value.trim();
  if (!draft.name) return toast('Give the pattern a name.', true);
  const body = { pattern: draft };
  if (editing.original) body.replaces = editing.original.name;
  const result = await busy(() => api('/api/patterns', body));
  if (!result) return;
  patterns = result.patterns;
  editing.node._patternSel = draft.name;
  $('#pattern-editor').close();
  for (const node of cards.values()) renderPatterns(node);
  toast(`Saved “${draft.name}”. Press Show here or Show on all lights.`);
}

async function deletePattern() {
  const name = editing.original?.name;
  if (!name || !window.confirm(`Delete the pattern “${name}”?`)) return;
  const result = await busy(() => api('/api/patterns/delete', { name }));
  if (!result) return;
  patterns = result.patterns;
  $('#pattern-editor').close();
  for (const node of cards.values()) renderPatterns(node);
}

/** The words and dot color for a light's mode. */
function modeView(mode) {
  if (!mode) return null;
  if (mode.kind === 'scene') return { kind: 'scene', text: `Scene · ${mode.name}`, tab: 'scene' };
  if (mode.kind === 'pattern') {
    const p = patterns.find((x) => x.name === mode.name);
    const stripe = p ? `linear-gradient(90deg, ${p.colors.map((c, i) => `${c} ${(i / p.colors.length) * 100}% ${((i + 1) / p.colors.length) * 100}%`).join(', ')})` : '';
    return { kind: 'pattern', text: `${isMoving(p) ? 'Moving' : 'Pattern'} · ${mode.name}`, tab: 'pattern', stripe };
  }
  if (mode.kind === 'white') return { kind: 'white', text: `White · ${mode.kelvin} K`, tab: 'white', dot: kelvinToCss(mode.kelvin) };
  const hex = rgbToHex(mode.color);
  const named = SWATCHES.find(([, h]) => h === hex);
  const name = named ? named[0].replace(/^./, (c) => c.toUpperCase()) : hex;
  return { kind: 'color', text: `Color · ${name}`, tab: 'color', dot: hex };
}

function renderMode(node, mode) {
  const view = modeView(mode);
  const line = $('.light-mode', node);
  line.hidden = !view;
  node._mode = mode;
  if (!view) return;
  line.className = `light-mode ${view.kind}`;
  $('.mode-text', node).textContent = view.text;
  line.style.setProperty('--mode', view.dot ?? '');
  if (view.stripe) line.style.setProperty('--mode-strip', view.stripe);
  else line.style.removeProperty('--mode-strip');
  // Open the card on its mode's tab once; after that the tabs are the user's.
  if (!node._tabChosen) {
    node._tabChosen = true;
    selectTab(node, view.tab);
  }
  const hex = mode.kind === 'color' ? rgbToHex(mode.color) : null;
  for (const b of node.querySelectorAll('.swatch')) {
    b.setAttribute('aria-pressed', String(b.style.getPropertyValue('--swatch') === hex));
  }
}

function selectTab(node, name) {
  for (const tab of node.querySelectorAll('[data-tab]')) tab.setAttribute('aria-selected', String(tab.dataset.tab === name));
  for (const panel of node.querySelectorAll('[data-panel]')) panel.hidden = panel.dataset.panel !== name;
}

function renderScenes(node) {
  const list = $('.scene-list', node);
  const query = $('.scene-input', node).value.trim().toLowerCase();
  const scenes = node._scenes ?? [];
  $('.scene-empty', node).hidden = scenes.length > 0;
  $('.scene-row', node).hidden = scenes.length === 0;
  const shown = scenes.filter((s) => s.toLowerCase().includes(query)).slice(0, 60);
  list.replaceChildren(...shown.map((name) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'scene-chip';
    chip.setAttribute('role', 'option');
    chip.setAttribute('aria-selected', String(name.toLowerCase() === query));
    const current = node._mode?.kind === 'scene' && node._mode.name === name;
    chip.classList.toggle('current', current);
    if (current) chip.setAttribute('aria-current', 'true');
    chip.textContent = name;
    return chip;
  }));
}

function updateCard(node, light) {
  const s = light.status;
  $('.light-name', node).textContent = light.name;
  $('.light-meta', node).textContent = `${light.sku} · ${light.ip}`;
  node.classList.toggle('unreachable', !s);
  node.classList.toggle('on', Boolean(s?.on));
  $('.offline', node).hidden = Boolean(s);
  $('.power', node).disabled = !s;
  $('.power', node).setAttribute('aria-label', `${light.name} power`);

  if (s) {
    $('.power', node).checked = s.on;
    const brightness = $('.brightness', node);
    if (document.activeElement !== brightness) {
      brightness.value = String(s.brightness || 1);
      $('.brightness-value', node).textContent = `${s.brightness}%`;
    }
    const kelvin = $('.kelvin', node);
    if (s.colorTemInKelvin > 0 && document.activeElement !== kelvin) {
      kelvin.value = String(s.colorTemInKelvin);
      $('.kelvin-value', node).textContent = `${s.colorTemInKelvin} K`;
    } else if (!kelvin.value || s.colorTemInKelvin === 0) {
      $('.kelvin-value', node).textContent = 'Showing a color';
    }
    const glow = s.colorTemInKelvin > 0 ? kelvinToCss(s.colorTemInKelvin) : rgbToHex(s.color);
    node.style.setProperty('--glow', glow);
    if (s.colorTemInKelvin === 0) $('.color-input', node).value = rgbToHex(s.color);
  }

  if (light.sections !== undefined) node._sections = light.sections;
  renderMode(node, light.mode ?? null);
  if (light.scenes) node._scenes = light.scenes;
  renderScenes(node);
  renderPatterns(node);
}

function offsetText(minutes, event = 'sunset') {
  if (minutes === 0) return event;
  const amount = Math.abs(minutes) % 60 === 0 ? `${Math.abs(minutes) / 60} h` : `${Math.abs(minutes)} min`;
  return `${amount} ${minutes > 0 ? 'after' : 'before'} ${event}`;
}

function renderSchedule(schedule) {
  const section = $('#schedule');
  section.hidden = !schedule;
  if (!schedule) return;
  $('#schedule-enabled').checked = schedule.enabled;
  const onRule = schedule.onAt === 'sunset' ? ` (${offsetText(schedule.sunsetOffsetMinutes)})` : '';
  const offRule = schedule.offAt === 'sunrise' ? ` (${offsetText(schedule.sunriseOffsetMinutes, 'sunrise')})` : '';
  $('#schedule-times').textContent = schedule.today
    ? `On ${time(schedule.today.start)}${onRule} until ${time(schedule.today.end)}${offRule}${schedule.enabled ? '' : ' · paused'}`
    : 'No sunset or sunrise here today';
  const meta = $('#schedule-meta');
  const last = schedule.lastRun;
  const stale = !last || Date.now() - Date.parse(last.at) > 15 * 60000;
  meta.classList.toggle('warn', Boolean(schedule.enabled && (stale || !last?.ok)));
  const plugCount = (schedule.plugs ?? []).length;
  const covers = (schedule.lights.length === 0 ? 'All lights' : `${schedule.lights.length} of ${lastState?.lights.length ?? '?'} lights`)
    + (plugCount ? ` and ${plugCount} plug${plugCount === 1 ? '' : 's'}` : '');
  meta.textContent = !last
    ? `${covers} · not checked yet: is the background job installed?`
    : `${covers} · last check ${relative(last.at)}${last.ok ? '' : `, failed: ${last.message}`}`;
}

// ---------- Schedule editor ----------

let onMode = 'sunset';
let offMode = 'time';

function setOnMode(mode) {
  onMode = mode;
  for (const b of document.querySelectorAll('[data-on-mode]')) b.setAttribute('aria-checked', String(b.dataset.onMode === mode));
  for (const p of document.querySelectorAll('[data-on-panel]')) p.hidden = p.dataset.onPanel !== mode;
}

function setOffMode(mode) {
  offMode = mode;
  for (const b of document.querySelectorAll('[data-off-mode]')) b.setAttribute('aria-checked', String(b.dataset.offMode === mode));
  for (const p of document.querySelectorAll('[data-off-panel]')) p.hidden = p.dataset.offPanel !== mode;
}

/** Select the offset, adding an option for a value set from the command line. */
function setOffsetSelect(select, minutes, event) {
  if (![...select.options].some((o) => Number(o.value) === minutes)) {
    const text = minutes === 0 ? `At ${event}` : offsetText(minutes, event).replace(/^./, (c) => c.toUpperCase());
    select.add(new Option(text, String(minutes)));
  }
  select.value = String(minutes);
}

// ---------- Location ----------

/**
 * One latitude or longitude as a map shows it: "-74.006", "74.006° W" or
 * "74.006 W". W and S are negative. NaN when it isn't one.
 */
function parseCoordinate(text) {
  const m = String(text).trim().replace(/[\u2212\u2013]/g, '-')
    .match(/^([+-]?\d+(?:\.\d+)?)\s*°?\s*([NSEW])?$/i);
  if (!m) return NaN;
  const value = Number(m[1]);
  return m[2] && /[SW]/i.test(m[2]) ? -Math.abs(value) : value;
}

/**
 * Both numbers, as a map copies them: "40.71280, -74.00600" from Google or
 * "40.7128° N, 74.0060° W" from Apple. Null when it isn't a pair.
 */
function parseCoordinatePair(text) {
  const parts = String(text).trim().split(/\s*,\s*|\s+(?=[+\-\u2212]?\d)/);
  if (parts.length !== 2) return null;
  let [lat, lon] = parts;
  // Letters can put longitude first: "74.0060° W, 40.7128° N".
  if (/[EW]\s*$/i.test(lat) && /[NS]\s*$/i.test(lon)) [lat, lon] = [lon, lat];
  const latitude = parseCoordinate(lat);
  const longitude = parseCoordinate(lon);
  if (Number.isNaN(latitude) || Number.isNaN(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude, longitude };
}

/** A pasted pair, in either box, fills in both. */
function splitPastedPair(input) {
  const pair = parseCoordinatePair(input.value);
  if (!pair) return;
  $('#schedule-lat').value = String(pair.latitude);
  $('#schedule-lon').value = String(pair.longitude);
  toast('Filled in latitude and longitude.');
}

function openEditor() {
  const schedule = lastState?.schedule;
  if (!schedule) return;
  setOffsetSelect($('#schedule-offset'), schedule.sunsetOffsetMinutes, 'sunset');
  setOffsetSelect($('#schedule-sunrise-offset'), schedule.sunriseOffsetMinutes, 'sunrise');
  $('#schedule-on-at').value = schedule.onAt === 'sunset' ? '18:00' : schedule.onAt.padStart(5, '0');
  $('#schedule-off-at').value = schedule.offAt === 'sunrise' ? '00:00' : schedule.offAt.padStart(5, '0');
  setOffMode(schedule.offAt === 'sunrise' ? 'sunrise' : 'time');
  $('#schedule-lat').value = String(schedule.latitude);
  $('#schedule-lon').value = String(schedule.longitude);
  setOnMode(schedule.onAt === 'sunset' ? 'sunset' : 'time');

  const included = new Set(schedule.lights);
  $('#schedule-lights').replaceChildren(...lastState.lights.map((light) => {
    const label = document.createElement('label');
    label.className = 'check';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = light.id;
    box.checked = included.size === 0 || included.has(light.id);
    const name = document.createElement('span');
    name.textContent = light.name;
    label.append(box, name);
    return label;
  }));

  const plugs = lastState.plugs ?? [];
  const plugsIn = new Set(schedule.plugs ?? []);
  $('#schedule-plugs-set').hidden = plugs.length === 0;
  $('#schedule-plugs').replaceChildren(...plugs.map((plug) => {
    const label = document.createElement('label');
    label.className = 'check';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = plug.id;
    box.checked = plugsIn.has(plug.id);
    const name = document.createElement('span');
    name.textContent = plug.name;
    label.append(box, name);
    return label;
  }));

  $('#schedule-form').hidden = false;
  $('#schedule-edit').setAttribute('aria-expanded', 'true');
  $('#schedule-edit').hidden = true;
}

function closeEditor() {
  $('#schedule-form').hidden = true;
  $('#schedule-edit').setAttribute('aria-expanded', 'false');
  $('#schedule-edit').hidden = false;
}

function editorOpen() {
  return !$('#schedule-form').hidden;
}

async function saveSchedule(event) {
  event.preventDefault();
  const offAt = offMode === 'sunrise' ? 'sunrise' : $('#schedule-off-at').value;
  const onAt = onMode === 'sunset' ? 'sunset' : $('#schedule-on-at').value;
  const lights = [...document.querySelectorAll('#schedule-lights input:checked')].map((b) => b.value);
  for (const box of ['#schedule-lat', '#schedule-lon']) splitPastedPair($(box));
  const latitude = parseCoordinate($('#schedule-lat').value);
  const longitude = parseCoordinate($('#schedule-lon').value);
  if (!offAt || !onAt) return toast('Pick a time.', true);
  if (lights.length === 0) return toast('Pick at least one light.', true);
  if (Number.isNaN(latitude) || Math.abs(latitude) > 90) return toast('Latitude must be a number from -90 to 90. Press i for help.', true);
  if (Number.isNaN(longitude) || Math.abs(longitude) > 180) return toast('Longitude must be a number from -180 to 180. Press i for help.', true);
  // The usual slip: a US longitude without its minus sign.
  if (latitude >= 24 && latitude <= 50 && longitude >= 66 && longitude <= 125
    && !window.confirm(`Longitude ${longitude} is east of Greenwich. In the US it is negative (${-longitude}).\n\nSave it as it is?`)) return;
  const plugs = [...document.querySelectorAll('#schedule-plugs input:checked')].map((b) => b.value);
  const body = { onAt, offAt, lights, latitude, longitude };
  if ((lastState?.plugs ?? []).length > 0) body.plugs = plugs;
  if (onMode === 'sunset') body.sunsetOffsetMinutes = Number($('#schedule-offset').value);
  if (offMode === 'sunrise') body.sunriseOffsetMinutes = Number($('#schedule-sunrise-offset').value);

  const save = $('#schedule-save');
  save.disabled = true;
  const result = await busy(() => api('/api/schedule', body));
  save.disabled = false;
  if (result) {
    closeEditor();
    toast('Schedule saved. It takes effect at the next check, within 5 minutes.');
    await load({ quiet: true });
  }
}

let lastState = null;
let patterns = [];

function render(state) {
  lastState = state;
  patterns = state.patterns ?? [];
  $('#loading').hidden = state.lights.length > 0;
  if (state.lights.length === 0) $('#loading').textContent = 'No lights saved yet. Press \u201cRefresh devices\u201d below.';
  const container = $('#lights');
  const seen = new Set();
  for (const light of state.lights) {
    seen.add(light.id);
    let node = cards.get(light.id);
    if (!node) {
      node = buildCard(light);
      cards.set(light.id, node);
      container.append(node);
    }
    updateCard(node, light);
  }
  for (const [id, node] of cards) {
    if (!seen.has(id)) {
      node.remove();
      cards.delete(id);
    }
  }
  renderSchedule(state.schedule);
  renderPlugs(state.plugs ?? []);
  $('#phones-reset').hidden = !state.thisMac;
  $('#scenes-fetched').textContent = state.scenesFetchedAt
    ? `Finds new lights and plugs, and updates scenes. Last from Govee ${relative(state.scenesFetchedAt)}.`
    : 'Finds new lights and plugs, and gets scenes from Govee.';
}

// ---------- Loading ----------

async function load({ quiet = false } = {}) {
  if ((busyCount > 0 || editorOpen() || $('#share').open || $('#pattern-editor').open) && quiet) return;
  const button = $('#reload');
  button.classList.add('spinning');
  try {
    render(await api('/api/state'));
  } catch (err) {
    if (!quiet) toast(err.message, true);
    $('#loading').textContent = err.message;
  } finally {
    button.classList.remove('spinning');
  }
}

function schedulePoll() {
  clearInterval(pollTimer);
  pollTimer = document.hidden ? null : setInterval(() => load({ quiet: true }), 20000);
}

// ---------- Plugs ----------

function renderPlugs(plugs) {
  $('#plugs').hidden = plugs.length === 0;
  $('#plug-list').replaceChildren(...plugs.map((plug) => {
    const row = document.createElement('div');
    row.className = 'plug';
    const name = document.createElement('span');
    name.className = 'plug-name';
    name.textContent = plug.name;
    const note = document.createElement('span');
    note.className = 'plug-state';
    note.textContent = plug.on === null ? 'Not answering' : '';
    const label = document.createElement('label');
    label.className = 'switch';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = Boolean(plug.on);
    box.disabled = plug.on === null;
    box.setAttribute('aria-label', `${plug.name} power`);
    box.addEventListener('change', () => {
      row.classList.add('busy');
      busy(async () => {
        await api(`/api/plugs/${encodeURIComponent(plug.id)}/power`, { on: box.checked });
      }).then((result) => {
        row.classList.remove('busy');
        if (result === null) box.checked = !box.checked;
      });
    });
    label.append(box, document.createElement('span'));
    row.append(name, note, label);
    return row;
  }));
}

// ---------- Add a phone ----------

let shareLinks = [];

function showShare(kind) {
  const link = shareLinks.find((l) => l.kind === kind) ?? shareLinks[0];
  for (const tab of document.querySelectorAll('[data-share]')) {
    tab.setAttribute('aria-selected', String(tab.dataset.share === link?.kind));
  }
  const img = $('#share-qr');
  img.hidden = !link;
  $('#share-copy').hidden = !link || !navigator.clipboard;
  if (!link) {
    $('#share-note').textContent = 'No link to share: Tailscale isn\u2019t running on the Mac, and the page isn\u2019t open to the Wi-Fi. See the README, \u201cOpen it on a phone\u201d.';
    return;
  }
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(link.svg)}`;
  img.dataset.url = link.url;
  $('#share-note').textContent = link.kind === 'tailscale'
    ? 'Works anywhere. That phone needs the Tailscale app, signed in to an account this Mac is shared with.'
    : 'Works only on the home Wi-Fi, over plain http. Some phones refuse plain http; use Tailscale for those.';
}

async function openShare() {
  const result = await busy(() => api('/api/share'));
  if (!result) return;
  shareLinks = result.links;
  const kinds = new Set(shareLinks.map((l) => l.kind));
  $('#share-tabs').hidden = kinds.size < 2;
  showShare(shareLinks[0]?.kind);
  $('#share').showModal();
}

/** Don't leave the key on the page once the dialog is closed. */
function forgetShare() {
  $('#share-qr').removeAttribute('src');
  delete $('#share-qr').dataset.url;
  shareLinks = [];
}

function closeShare() {
  forgetShare();
  $('#share').close();
}

let toastTimer = null;
function toast(message, isError = false) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.toggle('error', isError);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, isError ? 6000 : 2500);
}

document.addEventListener('DOMContentLoaded', () => {
  $('#reload').addEventListener('click', () => load());
  for (const b of document.querySelectorAll('[data-all]')) {
    b.addEventListener('click', () => busy(async () => {
      const result = await api('/api/all/power', { on: b.dataset.all === 'on' });
      for (const light of result.lights) {
        const node = cards.get(light.id);
        if (node) updateCard(node, { ...light, scenes: node._scenes });
      }
    }));
  }
  $('#pattern-form').addEventListener('submit', savePattern);
  $('#pattern-cancel').addEventListener('click', () => $('#pattern-editor').close());
  $('#pattern-delete').addEventListener('click', deletePattern);
  $('#pattern-name').addEventListener('input', (e) => { draft.name = e.target.value; });
  $('#pattern-width').addEventListener('change', (e) => { draft.width = Number(e.target.value); renderPreview(); });
  $('#pattern-speed').addEventListener('change', (e) => { draft.speed = Number(e.target.value); renderPreview(); });
  for (const b of document.querySelectorAll('[data-motion]')) {
    b.addEventListener('click', () => { draft.motion = b.dataset.motion; renderDraft(); });
  }
  $('#pattern-editor').addEventListener('close', () => { clearInterval(previewTimer); previewTimer = null; });
  $('#pattern-add-color').addEventListener('click', () => {
    if (draft.colors.length < MAX_COLORS) draft.colors.push('#ff8800');
    renderDraft();
  });
  for (const b of document.querySelectorAll('[data-style]')) {
    b.addEventListener('click', () => { draft.style = b.dataset.style; renderDraft(); });
  }
  $('#share-open').addEventListener('click', openShare);
  $('#phones-reset').addEventListener('click', () => {
    const sure = window.confirm(
      'Remove all phones?\n\nEvery phone, and every link or code shared before, stops working. ' +
      'This Mac keeps working. Use \u201cAdd a phone\u201d to let your own phones back in.',
    );
    if (!sure) return;
    busy(async () => {
      await api('/api/phones/reset', {});
      toast('All phones removed. Use \u201cAdd a phone\u201d to let yours back in.');
    });
  });
  $('#share-close').addEventListener('click', closeShare);
  $('#location-info').addEventListener('click', () => $('#location-help').showModal());
  $('#location-help-close').addEventListener('click', () => $('#location-help').close());
  for (const box of ['#schedule-lat', '#schedule-lon']) {
    // On paste, at once; typed, once the box is left (so typing isn't moved).
    $(box).addEventListener('input', (e) => { if (e.inputType === 'insertFromPaste') splitPastedPair(e.target); });
    $(box).addEventListener('change', (e) => splitPastedPair(e.target));
  }
  $('#share').addEventListener('close', forgetShare);
  for (const tab of document.querySelectorAll('[data-share]')) tab.addEventListener('click', () => showShare(tab.dataset.share));
  $('#share-copy').addEventListener('click', () => {
    // The dialog sits above the toast, so the button itself says what happened.
    const button = $('#share-copy');
    navigator.clipboard.writeText($('#share-qr').dataset.url ?? '').then(
      () => { button.textContent = 'Copied'; },
      () => { button.textContent = 'Could not copy'; },
    );
    setTimeout(() => { button.textContent = 'Copy link'; }, 2500);
  });
  $('#schedule-edit').addEventListener('click', openEditor);
  $('#schedule-cancel').addEventListener('click', closeEditor);
  $('#schedule-form').addEventListener('submit', saveSchedule);
  for (const b of document.querySelectorAll('[data-on-mode]')) b.addEventListener('click', () => setOnMode(b.dataset.onMode));
  for (const b of document.querySelectorAll('[data-off-mode]')) b.addEventListener('click', () => setOffMode(b.dataset.offMode));
  $('#schedule-enabled').addEventListener('change', (e) => busy(async () => {
    await api('/api/schedule', { enabled: e.target.checked });
    toast(e.target.checked ? 'Schedule on' : 'Schedule paused');
  }).finally(() => load({ quiet: true })));
  $('#refresh-devices').addEventListener('click', (e) => {
    const button = e.target;
    button.disabled = true;
    button.textContent = 'Looking for devices…';
    busy(async () => {
      const r = await api('/api/devices/refresh', {});
      const n = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
      const parts = [`${n(r.answered, 'light')} answered`];
      if (r.added.length) parts.push(`new: ${r.added.join(', ')}`);
      if (r.answered < r.lights) parts.push(`${r.lights - r.answered} didn\u2019t answer`);
      if ('error' in r.cloud) {
        toast(`${parts.join(' · ')}. Govee\u2019s cloud: ${r.cloud.error}`, true);
      } else {
        if (r.cloud.plugs) parts.push(n(r.cloud.plugs, 'plug'));
        toast(`${parts.join(' · ')}. Scenes updated.`);
        if (r.cloud.warnings.length) setTimeout(() => toast(r.cloud.warnings.join(' · '), true), 3000);
      }
    }).finally(() => {
      button.disabled = false;
      button.textContent = 'Refresh devices';
      // After busy() has finished: a quiet reload skips itself while busy.
      load({ quiet: true });
    });
  });
  document.addEventListener('visibilitychange', () => {
    schedulePoll();
    if (!document.hidden) load({ quiet: true });
  });
  load();
  schedulePoll();
});
