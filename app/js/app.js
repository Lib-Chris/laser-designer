// Laser Designer: a simple design tool for an Epilog laser.
// Canvas units are CSS pixels, 96 per inch; the bed's top-left corner is (0, 0).
// Each object carries lmode ('cut' | 'engrave'); the on-screen look and the exported
// laser colors and line widths are both derived from it, never stored separately.

import { SHAPES, CATEGORIES, PATH_KINDS, shapePath, shapeIcon } from './shapes.js';
import { FONTS, WEIGHT_NAMES, fontInfo, nearestWeight, loadFont, textPathData } from './fonts.js';
import { download, svgToPDF, printSVG } from './export.js';
import { traceImage, cleanBackground } from './trace.js';
import { weld, subtract, offsetOutline } from './combine.js';
import { CHANGES } from './changelog.js';

const PX = 96;
const PROPS = ['lmode', 'engStyle', 'engWidth', 'kind', 'params', 'lname', 'uid', 'cname'];
const DEFAULTS = {
  bedW: 24, bedH: 24, units: 'in', grid: 1, showGrid: true, snap: false,
  cutColor: '#ff0000', cutWidth: 0.001, engraveColor: '#000000', engWidth: 0.1,
};
const CUT_SCREEN_PX = 1.25; // cut lines are drawn this many screen pixels wide at any zoom

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

// ---------------------------------------------------------------- settings, units

let settings = loadSettings();

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem('ld.settings') || '{}');
    if (saved.engWidth === 0.02) delete saved.engWidth; // the old default; 0.1 in since 2026-12-03
    return { ...DEFAULTS, ...saved };
  } catch { return { ...DEFAULTS }; }
}
function saveSettings() {
  try { localStorage.setItem('ld.settings', JSON.stringify(settings)); } catch { /* private mode */ }
}

const unit = () => (settings.units === 'mm' ? { name: 'mm', k: 25.4, dp: 2 } : { name: 'in', k: 1, dp: 3 });
const fmt = inches => String(+(inches * unit().k).toFixed(unit().dp));
const parseU = v => parseFloat(v) / unit().k;
const bedPx = () => ({ w: settings.bedW * PX, h: settings.bedH * PX });

// ---------------------------------------------------------------- canvas

fabric.Object.NUM_FRACTION_DIGITS = 4; // SVG export precision; 2 would round 0.096 (0.001 in) to 0.1
Object.assign(fabric.Object.prototype, {
  transparentCorners: false, cornerColor: '#ffffff', cornerStrokeColor: '#2563eb', borderColor: '#2563eb',
  cornerSize: 10, cornerStyle: 'circle', objectCaching: false, borderScaleFactor: 1.5,
});

const wrap = $('#canvas-wrap');
const canvas = new fabric.Canvas('c', {
  preserveObjectStacking: true, stopContextMenu: true, fireMiddleClick: true,
  selectionColor: 'rgba(37,99,235,0.08)', selectionBorderColor: '#2563eb', selectionLineWidth: 1,
});
window.LD = { canvas }; // for the console and tests
canvas.targetFindTolerance = 6; // screen pixels of slack around a line when clicking it

// The selected object can still be dragged from anywhere inside its box, unless something
// else is under the pointer there.
const findTarget = canvas.findTarget.bind(canvas);
canvas.findTarget = function (e, skipGroup) {
  const t = findTarget(e, skipGroup);
  if (t || this.skipTargetFind) return t;
  const a = this.getActiveObject();
  return a && a.containsPoint(this.getPointer(e, true)) ? a : t;
};

let fitted = false;
new ResizeObserver(() => {
  canvas.setDimensions({ width: wrap.clientWidth, height: wrap.clientHeight });
  sizeRulers();
  if (!fitted && wrap.clientWidth > 0) { fitted = true; fit(); }
  canvas.requestRenderAll();
}).observe(wrap);

// The bed: white sheet with grid, drawn under the objects.
canvas.on('before:render', ({ ctx }) => {
  if (ctx !== canvas.contextContainer) return;
  const v = canvas.viewportTransform, z = v[0], { w, h } = bedPx();
  ctx.save();
  ctx.transform(...v);
  ctx.shadowColor = 'rgba(0,0,0,0.18)';
  ctx.shadowBlur = 14;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.shadowColor = 'transparent';
  if (settings.showGrid) {
    const step = settings.grid * PX, major = settings.units === 'mm' ? (10 / 25.4) * PX : PX;
    ctx.lineWidth = 1 / z;
    const lines = (s, color) => {
      if (s * z < 6) return;
      ctx.strokeStyle = color;
      ctx.beginPath();
      for (let x = s; x < w - 0.01; x += s) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
      for (let y = s; y < h - 0.01; y += s) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
      ctx.stroke();
    };
    if (step < major * 0.99) lines(step, '#f0f1f4');
    lines(Math.max(step, major), '#e1e4e9');
  }
  ctx.strokeStyle = '#9aa3b0';
  ctx.lineWidth = 1 / z;
  ctx.strokeRect(0, 0, w, h);
  ctx.restore();
});
canvas.on('after:render', drawRulers);

// ---------------------------------------------------------------- object helpers

const isContainer = o => o.type === 'group' || o.type === 'activeSelection';
const leaves = o => (isContainer(o) ? o.getObjects().flatMap(leaves) : [o]);
const allLeaves = () => canvas.getObjects().flatMap(leaves);
const isOpenPath = o => o.kind === 'line' || o.type === 'line' || o.type === 'polyline';
const isOutline = o => o.engStyle === 'outline' || isOpenPath(o);

function eachLeaf(o, fn) {
  if (o.type === 'group') o.getObjects().forEach(c => eachLeaf(c, fn));
  else fn(o);
}

// On-screen look for one object.
function styleLeaf(o) {
  if (o.type === 'image') return;
  const z = canvas.getZoom();
  if (o.lmode === 'cut') {
    o.set({ fill: '', stroke: settings.cutColor, strokeWidth: CUT_SCREEN_PX / z, strokeUniform: true });
  } else if (isOutline(o)) {
    o.set({ fill: '', stroke: settings.engraveColor, strokeWidth: (o.engWidth ?? settings.engWidth) * PX, strokeUniform: true });
  } else {
    o.set({ fill: settings.engraveColor, stroke: null, strokeWidth: 0 });
  }
  o.set({ strokeLineJoin: 'round', fillRule: o.fillRule || 'nonzero' });
}

// The laser's look: cut lines at the hairline width in real inches, whatever the object's scale.
function exportStyleLeaf(o) {
  if (o.type === 'image') return;
  const s = o.getObjectScaling();
  const k = Math.max(Math.abs(s.scaleX ?? s.x), Math.abs(s.scaleY ?? s.y)) || 1;
  if (o.lmode === 'cut') o.set({ fill: '', stroke: settings.cutColor, strokeWidth: (settings.cutWidth * PX) / k, strokeUniform: false });
  else if (isOutline(o)) o.set({ fill: '', stroke: settings.engraveColor, strokeWidth: ((o.engWidth ?? settings.engWidth) * PX) / k, strokeUniform: false });
  else o.set({ fill: settings.engraveColor, stroke: null, strokeWidth: 0, strokeUniform: false });
}

function restyleAll() {
  canvas.getObjects().forEach(o => { eachLeaf(o, styleLeaf); if (o.type === 'group') o.dirty = true; });
  canvas.requestRenderAll();
}

// Controls that can't be stored in JSON.
function prepare(o) {
  // Shapes are picked by their drawn lines, so a click in an open area reaches whatever is behind.
  // Text and pictures keep their whole box, which is easier to grab.
  o.perPixelTargetFind = !(o.type === 'image' || o.kind === 'text');
  if (!o.uid) o.uid = Math.random().toString(36).slice(2, 10); // links a picture to its traced outline
  if (o.kind === 'line') {
    o.setControlsVisibility({ mt: false, mb: false, tl: false, tr: false, bl: false, br: false });
    o.set({ lockScalingY: true, padding: 6 });
  }
}

// Bounding box of the object's geometry (without the display stroke), in canvas units.
function geomBBox(o) {
  const m = o.calcTransformMatrix(), w = o.width / 2, h = o.height / 2;
  const pts = [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => fabric.util.transformPoint(new fabric.Point(x, y), m));
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const left = Math.min(...xs), top = Math.min(...ys), right = Math.max(...xs), bottom = Math.max(...ys);
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function outsideBed(o) {
  const b = geomBBox(o), { w, h } = bedPx(), e = 0.01;
  return b.left < -e || b.top < -e || b.right > w + e || b.bottom > h + e;
}

// Replace a path's geometry, keeping it in place (by center, or by its top-left corner for text).
function setPath(o, d, anchor = 'center') {
  const before = geomBBox(o), c = o.getCenterPoint();
  o._setPath(d, {});
  o.setPositionByOrigin(c, 'center', 'center');
  o.setCoords();
  if (anchor === 'topleft') {
    const after = geomBBox(o);
    o.left += before.left - after.left;
    o.top += before.top - after.top;
    o.setCoords();
  }
  o.dirty = true;
}

// After a resize, rebuild a library shape at its new size instead of stretching it,
// so corners stay round and line widths stay true.
function bake(o) {
  if (o.type !== 'path' || !PATH_KINDS.has(o.kind) || o.group) return;
  let sx = o.scaleX, sy = o.scaleY;
  if (sx === 1 && sy === 1) return;
  if (sx < 0) { o.flipX = !o.flipX; sx = -sx; }
  if (sy < 0) { o.flipY = !o.flipY; sy = -sy; }
  const w = o.width * sx, h = o.height * sy;
  o.set({ scaleX: 1, scaleY: 1 });
  setPath(o, shapePath(o.kind, w, h, o.params));
}

function nameOf(o) {
  if (o.cname) return o.cname; // renamed in the layers list
  if (o.kind === 'text') {
    const t = (o.params?.text || '').split('\n')[0].trim();
    return t ? `“${t.length > 22 ? t.slice(0, 22) + '…' : t}”` : 'Text';
  }
  if (o.type === 'group') return o.lname || `Group (${o.getObjects().length})`;
  return o.lname || o.type;
}

function modeOf(o) {
  const ls = leaves(o);
  if (ls.every(l => l.type === 'image')) return 'image';
  const m = new Set(ls.filter(l => l.type !== 'image').map(l => l.lmode));
  return m.size === 1 ? [...m][0] : 'mixed';
}

// Where new things go: the middle of what's on screen, kept on the bed.
function dropPoint() {
  const inv = fabric.util.invertTransform(canvas.viewportTransform);
  const p = fabric.util.transformPoint(new fabric.Point(canvas.width / 2, canvas.height / 2), inv);
  const { w, h } = bedPx(), m = Math.min(w, h) * 0.1;
  return new fabric.Point(Math.min(w - m, Math.max(m, p.x)), Math.min(h - m, Math.max(m, p.y)));
}

// Each new object steps 1/4 in down and right from one already sitting at the drop point.
function freeSpot(p) {
  const step = 0.25 * PX;
  for (let i = 0; i < 40; i++) {
    const taken = canvas.getObjects().some(o => o.getCenterPoint().distanceFrom(p) < 1);
    if (!taken) break;
    p = new fabric.Point(p.x + step, p.y + step);
  }
  return p;
}

function place(o, at = freeSpot(dropPoint())) {
  prepare(o);
  eachLeaf(o, styleLeaf);
  o.setPositionByOrigin(at, 'center', 'center');
  o.setCoords();
  canvas.add(o);
  canvas.setActiveObject(o);
  canvas.requestRenderAll();
  commit();
}

// ---------------------------------------------------------------- adding things

function addShape(def) {
  const params = { ...(def.params || {}) };
  const o = new fabric.Path(shapePath(def.kind, def.w * PX, def.h * PX, params), { originX: 'center', originY: 'center' });
  // even-odd so holes (ring, tags, gear) stay open when engraved filled
  o.set({ kind: def.kind, params, lname: def.label, lmode: 'cut', engStyle: 'outline', engWidth: settings.engWidth, fillRule: 'evenodd' });
  place(o);
}

async function buildTextPath(params) {
  const font = await loadFont(params.font, params.weight);
  return textPathData(font, params) || 'M0 0';
}

async function addText() {
  const params = { text: 'Text', font: 'Montserrat', weight: 700, size: 72, align: 'left', lineHeight: 1.15, spacing: 0 };
  status('Loading font…');
  try {
    const d = await buildTextPath(params);
    const o = new fabric.Path(d, { originX: 'center', originY: 'center' });
    o.set({ kind: 'text', params, lname: 'Text', lmode: 'engrave', engStyle: 'fill', engWidth: settings.engWidth });
    place(o);
    status('');
    const ta = $('#p-text');
    ta.focus();
    ta.select();
  } catch (e) {
    status('Could not load the font (are you online?)', true);
    console.error(e);
  }
}

function readFile(file, as) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error);
    as === 'text' ? r.readAsText(file) : r.readAsDataURL(file);
  });
}

async function importFile(file) {
  if (!file) return;
  const base = file.name.replace(/\.[^.]+$/, '');
  if (/svg/i.test(file.type) || /\.svg$/i.test(file.name)) {
    const text = await readFile(file, 'text');
    fabric.loadSVGFromString(text, (objects, options) => {
      objects = objects.filter(Boolean);
      if (!objects.length) return status('No shapes found in that SVG', true);
      const o = fabric.util.groupSVGElements(objects, options);
      // keep the file's intent: unfilled strokes become cuts, everything else engraves
      eachLeaf(o, l => {
        const filled = l.fill && l.fill !== 'none' && l.fill !== 'transparent';
        l.set({ lmode: filled ? 'engrave' : 'cut', engStyle: 'fill', engWidth: settings.engWidth, kind: 'import' });
      });
      o.set({ lname: base, kind: o.type === 'group' ? 'group' : 'import', lmode: modeOf(o) });
      place(o);
      status(`Imported ${base}: check Cut / Engrave for each part`);
    });
  } else if (/^image\//.test(file.type)) {
    addImage(await readFile(file), base);
  } else {
    status('Import takes SVG, PNG or JPG files', true);
  }
}

function addImage(url, name) {
  return new Promise(res => fabric.Image.fromURL(url, img => {
    if (!img.width) { status('Could not read that image', true); return res(null); }
    const s = Math.min(1, (4 * PX) / img.width, (4 * PX) / img.height);
    img.set({ scaleX: s, scaleY: s, originX: 'center', originY: 'center', kind: 'image', lname: name, lmode: 'engrave' });
    place(img);
    res(img);
  }));
}

// ---------------------------------------------------------------- pictures: clean-up and trace

const TRACE_DEFAULTS = { mode: 'auto', sensitivity: 50, offset: 0.0625, holes: false, smooth: 2 };
const CLEAN_DEFAULTS = { tolerance: 12, everywhere: false };

// The picture the picture tools work on: a selected picture, or the one in a selected trace group.
function imageOf(o) {
  if (o?.type === 'image' && !o.group) return o;
  if (o?.type === 'group' && o.kind === 'tracegroup') return o.getObjects().find(c => c.type === 'image') || null;
  return null;
}
const selectedImage = () => imageOf(active());
const outlineOf = img => allLeaves().find(o => o.kind === 'trace' && o.params?.traceOf === img.uid);

async function cleanSelected() {
  const img = selectedImage();
  if (!img) return;
  const c = { tolerance: +$('#c-tol').value, everywhere: $('#c-all').checked };
  const original = img.params?.original || img.getSrc();
  // always clean from the original, so changing the tolerance can also bring pixels back
  const src = await new Promise(res => { const el = new Image(); el.onload = () => res(el); el.src = original; });
  const r = cleanBackground(src, { tolerance: c.tolerance * 2.5, everywhere: c.everywhere });
  if (!r) return status('The picture\'s edges are already transparent; nothing to clean', true);
  img.setSrc(r.url, () => {
    img.params = { ...img.params, original, clean: c };
    if (img.group) img.group.dirty = true;
    canvas.requestRenderAll();
    status(`Background cleared: ${Math.round(r.cleared * 100)}% of the picture is now blank`);
    commit();
  });
}

function restoreOriginal() {
  const img = selectedImage();
  if (!img?.params?.original) return;
  img.setSrc(img.params.original, () => {
    const { original, clean, ...rest } = img.params;
    img.params = rest;
    if (img.group) img.group.dirty = true;
    canvas.requestRenderAll();
    status('Original picture restored');
    commit();
  });
}

function traceSelected() {
  const img = selectedImage();
  if (!img) return;
  const t = {
    mode: $('#t-mode').value, sensitivity: +$('#t-sens').value, offset: Math.max(0, parseU($('#t-offset').value) || 0),
    holes: $('#t-holes').checked, smooth: +$('#t-smooth').value,
  };
  img.params = { ...img.params, trace: t };
  const m = img.calcTransformMatrix(); // picture to canvas, including any group it is in
  const natPerInch = PX / Math.abs(fabric.util.qrDecompose(m).scaleX); // picture pixels per inch at its current size
  const res = traceImage(img.getElement(), { ...t, offset: t.offset * natPerInch });
  if (!res) return status('Nothing found to trace: try another detection setting or sensitivity', true);
  const o = new fabric.Path(res.d, { originX: 'center', originY: 'center' });
  // the path is in the picture's pixels; give it the picture's transform so it sits right on it
  fabric.util.applyTransformToObject(o, fabric.util.multiplyTransformMatrices(m,
    [1, 0, 0, 1, o.pathOffset.x - img.width / 2, o.pathOffset.y - img.height / 2]));
  o.set({
    kind: 'trace', lname: `Cut outline (${img.lname || 'picture'})`, lmode: 'cut', engStyle: 'outline',
    engWidth: settings.engWidth, params: { traceOf: img.uid },
  });
  prepare(o);
  styleLeaf(o);
  o.setCoords();
  const old = outlineOf(img);
  let g = img.group;
  if (old) old.group ? old.group.removeWithUpdate(old) : canvas.remove(old);
  if (g) {
    g.addWithUpdate(o);
  } else {
    // picture and outline become one group, so they move and resize together
    const index = canvas.getObjects().indexOf(img);
    canvas.discardActiveObject();
    canvas.remove(img);
    g = new fabric.Group([img, o]);
    g.set({ kind: 'tracegroup', lname: `${img.lname || 'Picture'} + cut line` });
    prepare(g);
    canvas.insertAt(g, index);
  }
  g.lmode = modeOf(g);
  g.setCoords();
  g.dirty = true;
  canvas.setActiveObject(g); // stays selected so settings can be tweaked and traced again
  canvas.requestRenderAll();
  status(`Cut outline ${old ? 'updated' : 'made'}: ${res.loops} piece${res.loops > 1 ? 's' : ''}`);
  commit();
}

// ---------------------------------------------------------------- history and autosave

let history = [], hIndex = -1, restoring = false, commitTimer = null;

function snapshot() {
  return JSON.stringify({ app: 'laser-designer', version: 1, name: $('#doc-name').value, bed: { w: settings.bedW, h: settings.bedH }, canvas: canvas.toJSON(PROPS) });
}

function commit() {
  clearTimeout(commitTimer);
  commitTimer = null;
  if (restoring) return;
  const s = snapshot();
  if (history[hIndex] === s) return refreshUI();
  history = history.slice(0, hIndex + 1);
  history.push(s);
  if (history.length > 150) history.shift();
  hIndex = history.length - 1;
  try { localStorage.setItem('ld.autosave', s); } catch { /* full or private */ }
  refreshUI();
}
const commitSoon = () => { clearTimeout(commitTimer); commitTimer = setTimeout(commit, 400); };

function loadState(json, { resetHistory = false, refit = false } = {}) {
  const data = typeof json === 'string' ? JSON.parse(json) : json;
  if (!data?.canvas) throw new Error('not a Laser Designer file');
  restoring = true;
  return new Promise(res => {
    canvas.discardActiveObject();
    canvas.loadFromJSON(data.canvas, () => {
      canvas.getObjects().forEach(prepare);
      restyleAll();
      if (data.name) $('#doc-name').value = data.name;
      restoring = false;
      if (resetHistory) { history = []; hIndex = -1; commit(); }
      if (refit) fit();
      refreshUI();
      res();
    });
  });
}

// A text or nudge edit waiting in commitSoon() is saved first, so undo goes back over it.
function flushCommit() { if (commitTimer) commit(); }
function undo() { flushCommit(); if (hIndex > 0) return loadState(history[--hIndex]); }
function redo() { flushCommit(); if (hIndex < history.length - 1) return loadState(history[++hIndex]); }

// ---------------------------------------------------------------- selection helpers

const active = () => canvas.getActiveObject();
const selected = () => { const a = active(); return !a ? [] : a.type === 'activeSelection' ? a.getObjects() : [a]; };

function reselect(objs) {
  canvas.discardActiveObject();
  if (objs.length === 1) canvas.setActiveObject(objs[0]);
  else if (objs.length) canvas.setActiveObject(new fabric.ActiveSelection(objs, { canvas }));
  canvas.requestRenderAll();
}

// ---------------------------------------------------------------- properties panel

let lockAspect = true;

function refreshUI() {
  updateProps();
  renderLayers();
  $('#btn-undo').disabled = hIndex <= 0;
  $('#btn-redo').disabled = hIndex >= history.length - 1;
}

function updateProps() {
  const a = active();
  $('#props-empty').hidden = !!a;
  $('#props-sel').hidden = !a;
  $$('.u').forEach(e => (e.textContent = unit().name));
  if (!a) return renderSummary();

  const objs = selected(), single = objs.length === 1 ? objs[0] : null;
  $('#sel-title').textContent = single ? nameOf(single) : `${objs.length} objects`;

  const mode = modeOf(a);
  // a picture always engraves: show Engrave as chosen and Cut as unavailable
  $$('#p-mode button').forEach(b => {
    b.classList.toggle('active', b.dataset.mode === (mode === 'image' ? 'engrave' : mode));
    b.disabled = mode === 'image' && b.dataset.mode === 'cut';
  });
  $('#mode-note').textContent = {
    cut: `Cuts through along the red line (vector, ${settings.cutWidth} in).`,
    engrave: 'Burns the line into the surface (raster engrave).',
    mixed: 'Mixed: pick Cut or Engrave to set everything selected.',
    image: 'Pictures can only be engraved.',
  }[mode];

  const ls = leaves(a).filter(l => l.type !== 'image');
  const showEng = mode === 'engrave';
  $('#eng-opts').hidden = !showEng;
  if (showEng) {
    const allOpen = ls.every(isOpenPath);
    const style = ls.every(isOutline) ? 'outline' : ls.some(isOutline) ? '' : 'fill';
    $('#p-engstyle').hidden = allOpen;
    $$('#p-engstyle button').forEach(b => b.classList.toggle('active', b.dataset.style === style));
    $('#row-engwidth').hidden = !ls.some(isOutline);
    setField('#p-engwidth', fmt(ls.find(isOutline)?.engWidth ?? settings.engWidth));
  }

  updateGeom();

  const canEdit = single && !single.group && single.type === 'path';
  const shapeRows = canEdit && PATH_KINDS.has(single.kind) ? $$('#shape-opts [data-for]').filter(r => r.dataset.for.split(' ').includes(single.kind)) : [];
  $('#shape-opts').hidden = !shapeRows.length;
  $$('#shape-opts [data-for]').forEach(r => (r.hidden = !shapeRows.includes(r)));
  if (shapeRows.length) {
    const p = single.params || {};
    setField('#p-sides', p.sides ?? 6);
    setField('#p-points', p.points ?? 5);
    setField('#p-inner', Math.round((p.inner ?? 0.45) * 100));
    setField('#p-radius', fmt(p.radius ?? 0));
    setField('#p-thick', Math.round((p.thickness ?? (single.kind === 'ring' ? 0.3 : 0.34)) * 100));
    setField('#p-petals', p.petals ?? 6);
    setField('#p-teeth', p.teeth ?? 12);
    setField('#p-hole', fmt(p.hole ?? 0.1875));
  }

  const img = single ? imageOf(single) : null;
  $('#image-opts').hidden = !img;
  if (img) {
    const c = { ...CLEAN_DEFAULTS, ...img.params?.clean }, t = { ...TRACE_DEFAULTS, ...img.params?.trace };
    setField('#c-tol', c.tolerance);
    $('#c-tol-v').textContent = c.tolerance;
    $('#c-all').checked = c.everywhere;
    $('#c-reset').disabled = !img.params?.original;
    $('#t-mode').value = t.mode;
    setField('#t-sens', t.sensitivity);
    $('#row-sens').hidden = t.mode === 'alpha';
    setField('#t-offset', fmt(t.offset));
    $('#t-holes').checked = t.holes;
    $('#t-smooth').value = t.smooth;
    $('#t-run').textContent = outlineOf(img) ? 'Update cut outline' : 'Make cut outline';
  }

  const isText = canEdit && single.kind === 'text';
  $('#text-opts').hidden = !isText;
  if (isText) {
    const p = single.params;
    setField('#p-text', p.text);
    $('#p-font').value = fontInfo(p.font).name;
    fillWeights(p.font, p.weight);
    setField('#p-size', p.size);
    setField('#p-lineh', p.lineHeight);
    setField('#p-spacing', p.spacing);
    $$('#p-align button').forEach(b => b.classList.toggle('active', b.dataset.align === p.align));
    setField('#p-arc', p.arc || 0);
    setField('#p-arc-range', p.arc || 0);
    $('#font-preview').style.fontFamily = `"LD ${fontInfo(p.font).name}", sans-serif`;
    $('#font-preview').style.fontWeight = nearestWeight(p.font, p.weight);
    $('#text-note').textContent = single.lmode === 'cut'
      ? 'Cut text: letters that touch or overlap will be cut apart. Script fonts work best engraved.' : '';
  }

  const combinable = objs.every(o => !leaves(o).some(l => l.type === 'image' || isOpenPath(l)));
  $('#offset-opts').hidden = !(combinable && objs.length);
  if (combinable && objs.length) {
    const { srcs, outline } = offsetTarget();
    const opt = { ...offsetOpts, ...outline?.params?.offset };
    setField('#o-dist', fmt(opt.dist));
    $$('#o-dir button').forEach(b => b.classList.toggle('active', b.dataset.dir === opt.dir));
    $$('#o-corner button').forEach(b => b.classList.toggle('active', b.dataset.corner === opt.corner));
    $('#o-run').textContent = outline ? 'Update offset outline' : 'Make offset outline';
    $('#o-run').disabled = !srcs.length;
    $('#offset-note').textContent = !srcs.length ? 'The shapes this outline was made from are gone, so it can\'t be updated.'
      : srcs.length > 1 ? 'Overlapping parts share one outline.' : '';
  }
  const canWeld = combinable && (objs.length > 1 || (single && (single.kind === 'text' || single.type === 'group')));
  $('#combine-opts').hidden = !canWeld;
  $('[data-act="weld"]').disabled = !canWeld;
  $('[data-act="subtract"]').disabled = !(combinable && objs.length > 1);
  $('#combine-note').textContent = objs.length > 1
    ? 'Weld joins them into one outline. Subtract: the top one cuts away from the others.'
    : 'Weld joins letters or parts that touch, so they cut as one piece.';

  $('[data-act="group"]').disabled = objs.length < 2;
  $('[data-act="ungroup"]').disabled = !(single && single.type === 'group');
  $('#align-label').textContent = objs.length > 1 ? 'Align to each other' : 'Align on the bed';
}

function setField(sel, value) {
  const el = $(sel);
  if (document.activeElement !== el) el.value = value;
}

function updateGeom() {
  const a = active();
  if (!a) return;
  const b = geomBBox(a);
  setField('#p-x', fmt(b.left / PX));
  setField('#p-y', fmt(b.top / PX));
  setField('#p-w', fmt(Math.abs(a.width * a.scaleX) / PX));
  setField('#p-h', fmt(Math.abs(a.height * a.scaleY) / PX));
  setField('#p-rot', Math.round(a.angle * 10) / 10);
  $('#p-h').disabled = a.kind === 'line';
}

function fillWeights(fontName, weight) {
  const info = fontInfo(fontName), sel = $('#p-weight');
  sel.innerHTML = info.weights.map(w => `<option value="${w}">${WEIGHT_NAMES[w] || w}</option>`).join('');
  sel.value = nearestWeight(info.name, weight);
}

function renderSummary() {
  const ls = allLeaves();
  const cut = ls.filter(l => l.type !== 'image' && l.lmode === 'cut').length;
  const eng = ls.length - cut;
  const out = canvas.getObjects().filter(outsideBed).length;
  const el = $('#design-summary');
  el.innerHTML = '';
  const row = (cls, text) => {
    const d = document.createElement('div');
    d.className = 'row';
    d.innerHTML = `<span class="swatch ${cls}"></span>`;
    d.append(text);
    el.append(d);
  };
  row('', `Bed ${fmt(settings.bedW)} × ${fmt(settings.bedH)} ${unit().name}`);
  el.firstChild.querySelector('.swatch').remove();
  if (!ls.length) return el.append(Object.assign(document.createElement('div'), { textContent: 'Empty: add a shape to start.' }));
  row('cut', `${cut} to cut`);
  row('engrave', `${eng} to engrave`);
  if (out) el.append(Object.assign(document.createElement('div'), { className: 'warn', textContent: `${out} object${out > 1 ? 's are' : ' is'} off the bed and won't be fully lasered.` }));
}

const expanded = new Set(); // uids of groups opened in the layers list

function renderLayers() {
  const ul = $('#layers'), sel = new Set(selected());
  ul.innerHTML = '';
  const objs = canvas.getObjects().slice().reverse();
  const objsSel = selected();
  $('#layers-group').disabled = objsSel.length < 2;
  $('#layers-ungroup').disabled = !(objsSel.length === 1 && objsSel[0].type === 'group');
  if (!objs.length) {
    ul.innerHTML = '<li class="empty">Nothing here yet</li>';
    return;
  }
  const row = (o, top, depth) => {
    const li = document.createElement('li');
    const m = modeOf(o), isGroup = o.type === 'group';
    li.className = (sel.has(top) ? 'sel' : '') + (depth ? ' child' : '');
    li.style.paddingLeft = `${4 + depth * 18}px`;
    li.innerHTML = `<span class="caret"></span><span class="swatch ${m}"></span><span class="name"></span><button class="tag ${m}"></button>`;
    const caret = li.querySelector('.caret'), name = li.querySelector('.name'), tag = li.querySelector('.tag');
    if (isGroup) {
      caret.textContent = expanded.has(o.uid) ? '▾' : '▸';
      caret.title = expanded.has(o.uid) ? 'Hide contents' : 'Show contents';
      caret.onclick = e => {
        e.stopPropagation();
        expanded.has(o.uid) ? expanded.delete(o.uid) : expanded.add(o.uid);
        renderLayers();
      };
    }
    name.textContent = nameOf(o);
    name.title = 'Double-click to rename';
    if (!depth && outsideBed(o)) name.insertAdjacentHTML('afterbegin', '<span class="warn-dot" title="Off the bed">! </span>');
    tag.textContent = { cut: 'Cut', engrave: 'Engrave', mixed: 'Mixed', image: 'Engrave' }[m];
    if (m === 'image') tag.disabled = true;
    else {
      tag.title = 'Switch between Cut and Engrave';
      tag.onclick = e => {
        e.stopPropagation();
        const next = m === 'cut' ? 'engrave' : 'cut';
        eachLeaf(o, l => { if (l.type !== 'image') l.lmode = next; });
        o.lmode = next;
        if (top !== o) top.lmode = modeOf(top);
        restyleAll();
        commit();
      };
    }
    li.onclick = e => {
      // things inside a group are selected through their group
      if ((e.shiftKey || e.metaKey || e.ctrlKey) && active()) {
        const cur = selected();
        reselect(cur.includes(top) ? cur.filter(x => x !== top) : [...cur, top]);
      } else reselect([top]);
      refreshUI();
    };
    name.ondblclick = e => {
      e.stopPropagation();
      const input = document.createElement('input');
      input.className = 'rename';
      input.value = nameOf(o);
      name.replaceWith(input);
      input.focus();
      input.select();
      let done = false;
      const finish = save => {
        if (done) return;
        done = true;
        if (save) o.cname = input.value.trim() || undefined;
        commit();
        renderLayers();
        updateProps();
      };
      input.onkeydown = ev => { ev.stopPropagation(); if (ev.key === 'Enter') finish(true); if (ev.key === 'Escape') finish(false); };
      input.onblur = () => finish(true);
      input.onclick = ev => ev.stopPropagation();
    };
    ul.append(li);
    if (isGroup && expanded.has(o.uid)) o.getObjects().slice().reverse().forEach(c => row(c, top, depth + 1));
  };
  objs.forEach(o => row(o, o, 0));
}

// ---------------------------------------------------------------- property edits

function setMode(m) {
  const a = active();
  if (!a) return;
  selected().forEach(o => { eachLeaf(o, l => { if (l.type !== 'image') l.lmode = m; }); o.lmode = m; });
  restyleAll();
  commit();
}

function setEngStyle(style) {
  selected().forEach(o => eachLeaf(o, l => (l.engStyle = style)));
  restyleAll();
  commit();
}

function setEngWidth(v) {
  const w = parseU(v);
  if (!(w > 0)) return updateProps();
  // the Epilog driver cuts any line as thin as the cut line, so engraved lines must be thicker
  if (w <= settings.cutWidth) {
    status(`Engrave lines must be thicker than ${settings.cutWidth} in, or the laser cuts them`, true);
    return updateProps();
  }
  selected().forEach(o => eachLeaf(o, l => (l.engWidth = w)));
  restyleAll();
  commit();
}

function setGeom(field, value) {
  const a = active();
  if (!a) return;
  const v = field === 'rot' ? parseFloat(value) : parseU(value);
  if (!Number.isFinite(v)) return updateGeom();
  const b = geomBBox(a);
  if (field === 'x') a.left += v * PX - b.left;
  if (field === 'y') a.top += v * PX - b.top;
  if (field === 'rot') a.rotate(v);
  if (field === 'w' || field === 'h') {
    const curW = Math.abs(a.width * a.scaleX), curH = Math.abs(a.height * a.scaleY);
    const cur = field === 'w' ? curW : curH;
    if (!(v > 0) || !cur) return updateGeom();
    const k = (v * PX) / cur;
    if (field === 'w' || lockAspect) a.scaleX *= k;
    if (field === 'h' || lockAspect) a.scaleY *= k;
    a.setCoords();
    const nb = geomBBox(a);
    a.left += b.left - nb.left;
    a.top += b.top - nb.top;
  }
  a.setCoords();
  bake(a);
  canvas.requestRenderAll();
  updateGeom();
  commit();
}

function setShapeParam(key, raw) {
  const o = active();
  if (!o || o.type !== 'path' || !PATH_KINDS.has(o.kind)) return;
  let v = parseFloat(raw);
  if (!Number.isFinite(v)) return updateProps();
  if (key === 'inner' || key === 'thickness') v /= 100;
  if (key === 'radius' || key === 'hole') v = Math.max(0, parseU(raw));
  if (key === 'sides' || key === 'points' || key === 'petals') v = Math.max(3, Math.min(24, Math.round(v)));
  if (key === 'teeth') v = Math.max(6, Math.min(60, Math.round(v)));
  bake(o);
  o.params = { ...o.params, [key]: v };
  setPath(o, shapePath(o.kind, o.width, o.height, o.params));
  canvas.requestRenderAll();
  commit();
}

async function setTextParam(key, value) {
  const o = active();
  if (!o || o.kind !== 'text') return;
  o.params = { ...o.params, [key]: value };
  if (key === 'font') o.params.weight = nearestWeight(value, o.params.weight);
  const seq = (o._seq = (o._seq || 0) + 1);
  try {
    const d = await buildTextPath(o.params);
    if (seq !== o._seq) return;
    setPath(o, d, key === 'arc' ? 'center' : 'topleft'); // curving keeps the text centred where it was
    canvas.requestRenderAll();
    updateProps();
    renderLayers();
    commitSoon();
  } catch (e) {
    status('Could not load the font (are you online?)', true);
    console.error(e);
  }
}

// ---------------------------------------------------------------- arrange

let clipboard = null;

function copy() {
  const a = active();
  if (a) a.clone(c => (clipboard = c), PROPS);
}

function paste() {
  if (!clipboard) return;
  clipboard.clone(c => {
    canvas.discardActiveObject();
    c.set({ left: c.left + 0.25 * PX, top: c.top + 0.25 * PX });
    if (c.type === 'activeSelection') {
      c.canvas = canvas;
      c.forEachObject(o => { prepare(o); canvas.add(o); });
      c.setCoords();
    } else {
      prepare(c);
      canvas.add(c);
    }
    clipboard.set({ left: clipboard.left + 0.25 * PX, top: clipboard.top + 0.25 * PX });
    canvas.setActiveObject(c);
    restyleAll();
    commit();
  }, PROPS);
}

function removeSelected() {
  const objs = selected();
  if (!objs.length) return;
  canvas.discardActiveObject();
  objs.forEach(o => canvas.remove(o));
  canvas.requestRenderAll();
  commit();
}

function align(how) {
  const objs = selected();
  if (!objs.length) return;
  const multi = objs.length > 1;
  canvas.discardActiveObject();
  const boxes = objs.map(geomBBox);
  const { w, h } = bedPx();
  const ref = multi
    ? { left: Math.min(...boxes.map(b => b.left)), top: Math.min(...boxes.map(b => b.top)), right: Math.max(...boxes.map(b => b.right)), bottom: Math.max(...boxes.map(b => b.bottom)) }
    : { left: 0, top: 0, right: w, bottom: h };
  objs.forEach((o, i) => {
    const b = boxes[i];
    let dx = 0, dy = 0;
    if (how === 'left') dx = ref.left - b.left;
    if (how === 'right') dx = ref.right - b.right;
    if (how === 'hcenter' || how === 'center') dx = (ref.left + ref.right) / 2 - (b.left + b.right) / 2;
    if (how === 'top') dy = ref.top - b.top;
    if (how === 'bottom') dy = ref.bottom - b.bottom;
    if (how === 'vcenter' || how === 'center') dy = (ref.top + ref.bottom) / 2 - (b.top + b.bottom) / 2;
    o.left += dx;
    o.top += dy;
    o.setCoords();
  });
  reselect(objs);
  commit();
}

function centerOnBed() {
  const a = active();
  if (!a) return;
  const b = geomBBox(a), { w, h } = bedPx();
  a.left += w / 2 - (b.left + b.right) / 2;
  a.top += h / 2 - (b.top + b.bottom) / 2;
  a.setCoords();
  canvas.requestRenderAll();
  commit();
}

// ---------------------------------------------------------------- weld and subtract

const byStack = objs => objs.slice().sort((a, b) => canvas.getObjects().indexOf(a) - canvas.getObjects().indexOf(b));

// A new plain path from combined geometry, keeping the laser settings of `like`.
function combinedPath(d, like, name) {
  const ls = leaves(like).filter(l => l.type !== 'image');
  const first = ls[0] || like;
  const o = new fabric.Path(d, { originX: 'center', originY: 'center' });
  o.set({
    kind: 'combined', lname: name, lmode: ls.some(l => l.lmode === 'cut') ? 'cut' : 'engrave',
    engStyle: first.engStyle || 'outline', engWidth: first.engWidth ?? settings.engWidth, fillRule: 'nonzero',
  });
  prepare(o);
  styleLeaf(o);
  o.setCoords();
  return o;
}

function weldSelected() {
  const objs = byStack(selected());
  if (!objs.length) return;
  canvas.discardActiveObject(); // so each object's SVG is in canvas coordinates
  const d = weld(objs);
  if (!d) { reselect(objs); return status('Nothing to weld', true); }
  const index = canvas.getObjects().indexOf(objs[0]);
  const o = combinedPath(d, objs[0], objs.length > 1 ? 'Welded shape' : `${nameOf(objs[0])} welded`);
  objs.forEach(x => canvas.remove(x));
  canvas.insertAt(o, index);
  canvas.setActiveObject(o);
  canvas.requestRenderAll();
  status(objs.length > 1 ? `Welded ${objs.length} objects into one outline` : 'Welded');
  commit();
}

function subtractSelected() {
  const objs = byStack(selected());
  if (objs.length < 2) return;
  const cutter = objs.pop();
  canvas.discardActiveObject();
  const ds = subtract(objs, cutter);
  const results = [];
  objs.forEach((x, i) => {
    const index = canvas.getObjects().indexOf(x);
    canvas.remove(x);
    if (ds[i]) {
      const o = combinedPath(ds[i], x, `${nameOf(x)} (cut out)`);
      canvas.insertAt(o, index);
      results.push(o);
    }
  });
  canvas.remove(cutter);
  reselect(results);
  status(results.length ? `Cut ${nameOf(cutter)} out of ${results.length === 1 ? nameOf(results[0]).replace(' (cut out)', '') : results.length + ' objects'}` : 'Nothing was left after subtracting', !results.length);
  commit();
}

// ---------------------------------------------------------------- offset

let offsetOpts = { dist: 0.0625, dir: 'out', corner: 'round' };
const offsetKey = objs => objs.map(o => o.uid).sort().join(',');
// What the offset tool works on: the selected shapes, or, when an offset outline is selected on
// its own, the shapes it was made from (so changing the distance updates it).
function offsetTarget() {
  const objs = selected(), single = objs.length === 1 ? objs[0] : null;
  if (single?.kind === 'offset') {
    const ids = single.params?.offsetOf?.split(',') || [];
    const srcs = canvas.getObjects().filter(o => ids.includes(o.uid));
    return { srcs: srcs.length === ids.length ? srcs : [], outline: single };
  }
  const key = offsetKey(objs);
  return { srcs: objs, outline: canvas.getObjects().find(o => o.kind === 'offset' && o.params?.offsetOf === key) || null };
}

function offsetSelected() {
  const { srcs, outline } = offsetTarget();
  if (!srcs.length) return;
  const opt = { dist: Math.max(0, parseU($('#o-dist').value) || 0), dir: $('#o-dir .active')?.dataset.dir || 'out', corner: $('#o-corner .active')?.dataset.corner || 'round' };
  if (!opt.dist) return status('Set a distance bigger than 0', true);
  offsetOpts = opt;
  const objs = byStack(srcs);
  canvas.discardActiveObject(); // so each object's SVG is in canvas coordinates
  const d = offsetOutline(objs, (opt.dir === 'in' ? -1 : 1) * opt.dist * PX, opt.corner === 'round');
  if (!d) { reselect(outline ? [outline] : objs); return status('Nothing is left: the inside offset is wider than the shape', true); }
  const o = combinedPath(d, objs[0], `Offset ${fmt(opt.dist)} ${unit().name} ${opt.dir === 'in' ? 'inside' : 'outside'}`);
  o.set({ kind: 'offset', lmode: 'cut', fillRule: 'evenodd', params: { offsetOf: offsetKey(objs), offset: opt } });
  styleLeaf(o);
  const stack = canvas.getObjects();
  let index;
  if (outline) { index = stack.indexOf(outline); canvas.remove(outline); }
  else index = opt.dir === 'out' ? stack.indexOf(objs[0]) : stack.indexOf(objs[objs.length - 1]) + 1; // behind / on top
  canvas.insertAt(o, index);
  canvas.setActiveObject(o); // stays selected so the distance can be changed and updated
  canvas.requestRenderAll();
  status(`Offset outline ${outline ? 'updated' : 'made'}`);
  commit();
}

const ACTIONS = {
  weld: weldSelected,
  subtract: subtractSelected,
  duplicate() { copy(); setTimeout(paste, 0); },
  delete: removeSelected,
  front() { selected().forEach(o => canvas.bringToFront(o)); canvas.requestRenderAll(); commit(); },
  back() { selected().slice().reverse().forEach(o => canvas.sendToBack(o)); canvas.requestRenderAll(); commit(); },
  flipx() { const a = active(); if (a) { a.set('flipX', !a.flipX); canvas.requestRenderAll(); commit(); } },
  flipy() { const a = active(); if (a) { a.set('flipY', !a.flipY); canvas.requestRenderAll(); commit(); } },
  group() {
    const a = active();
    if (a?.type !== 'activeSelection') return;
    const g = a.toGroup();
    g.set({ kind: 'group', lmode: modeOf(g) });
    prepare(g);
    expanded.add(g.uid);
    canvas.requestRenderAll();
    commit();
  },
  ungroup() {
    const a = active();
    if (a?.type !== 'group') return;
    a.toActiveSelection();
    canvas.requestRenderAll();
    commit();
  },
  center: centerOnBed,
};

// ---------------------------------------------------------------- view: zoom, pan, rulers

function onView() {
  const z = canvas.getZoom();
  allLeaves().forEach(l => { if (l.lmode === 'cut' && l.type !== 'image') l.set('strokeWidth', CUT_SCREEN_PX / z); });
  $('#zoom-label').textContent = Math.round(z * 100) + '%';
  canvas.requestRenderAll();
}

function setZoom(z, point = new fabric.Point(canvas.width / 2, canvas.height / 2)) {
  canvas.zoomToPoint(point, Math.min(40, Math.max(0.03, z)));
  onView();
}

function fit() {
  const { w, h } = bedPx(), cw = canvas.getWidth(), ch = canvas.getHeight();
  if (!cw || !ch) return;
  const z = Math.min((cw - 48) / w, (ch - 48) / h);
  canvas.setViewportTransform([z, 0, 0, z, (cw - w * z) / 2, (ch - h * z) / 2]);
  onView();
}

let spaceDown = false, panning = false, last = null;

canvas.on('mouse:wheel', ({ e }) => {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) setZoom(canvas.getZoom() * Math.pow(0.998, e.deltaY), new fabric.Point(e.offsetX, e.offsetY));
  else { canvas.relativePan(new fabric.Point(-e.deltaX, -e.deltaY)); onView(); }
});
canvas.on('mouse:down', ({ e }) => {
  if (spaceDown || e.button === 1) {
    panning = true;
    last = { x: e.clientX, y: e.clientY };
    canvas.setCursor('grabbing');
  }
});
canvas.on('mouse:move', ({ e }) => {
  if (panning) {
    canvas.relativePan(new fabric.Point(e.clientX - last.x, e.clientY - last.y));
    last = { x: e.clientX, y: e.clientY };
    onView();
  }
  const p = canvas.getPointer(e);
  $('#status-pos').textContent = `${fmt(p.x / PX)}, ${fmt(p.y / PX)} ${unit().name}`;
});
canvas.on('mouse:up', () => { panning = false; });

function setPanMode(on) {
  spaceDown = on;
  canvas.skipTargetFind = on;
  canvas.selection = !on;
  canvas.defaultCursor = on ? 'grab' : 'default';
  canvas.setCursor(canvas.defaultCursor);
}

const rx = $('#ruler-x'), ry = $('#ruler-y');
function sizeRulers() {
  const dpr = window.devicePixelRatio || 1;
  for (const el of [rx, ry]) {
    el.width = el.clientWidth * dpr;
    el.height = el.clientHeight * dpr;
  }
}

function drawRulers() {
  const dpr = window.devicePixelRatio || 1, v = canvas.viewportTransform, z = v[0], u = unit();
  const perUnit = (PX / u.k) * z; // screen px per inch or mm
  const majors = u.name === 'in' ? [0.125, 0.25, 0.5, 1, 2, 3, 6, 12, 24] : [1, 2, 5, 10, 20, 50, 100, 200, 500];
  const major = majors.find(s => s * perUnit >= 56) || majors.at(-1);
  let minor = major / (u.name === 'in' ? (major >= 1 ? 8 : 4) : (major % 5 === 0 ? 5 : 2));
  while (minor * perUnit < 5) minor *= 2;
  for (const [el, horiz] of [[rx, true], [ry, false]]) {
    const ctx = el.getContext('2d'), len = horiz ? el.clientWidth : el.clientHeight, off = horiz ? v[4] : v[5];
    const bedEnd = (horiz ? settings.bedW : settings.bedH) * PX * z + off;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, el.clientWidth, el.clientHeight);
    ctx.fillStyle = '#eef0f4';
    horiz ? ctx.fillRect(Math.max(0, off), 0, bedEnd - Math.max(0, off), 24) : ctx.fillRect(0, Math.max(0, off), 24, bedEnd - Math.max(0, off));
    ctx.strokeStyle = '#9aa3b0';
    ctx.fillStyle = '#5b6472';
    ctx.font = '10px -apple-system, Segoe UI, sans-serif';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const i0 = Math.floor(-off / (minor * perUnit)), i1 = Math.ceil((len - off) / (minor * perUnit));
    for (let i = i0; i <= i1; i++) {
      const val = i * minor, pos = Math.round(off + val * perUnit) + 0.5;
      const isMajor = Math.abs(val / major - Math.round(val / major)) < 1e-6;
      const half = !isMajor && Math.abs((2 * val) / major - Math.round((2 * val) / major)) < 1e-6;
      const t = isMajor ? 24 : half ? 9 : 5;
      if (horiz) { ctx.moveTo(pos, 24); ctx.lineTo(pos, 24 - t); } else { ctx.moveTo(24, pos); ctx.lineTo(24 - t, pos); }
      if (isMajor) {
        const label = String(+val.toFixed(3));
        if (horiz) ctx.fillText(label, pos + 3, 10);
        else { ctx.save(); ctx.translate(10, pos + 3); ctx.rotate(-Math.PI / 2); ctx.textAlign = 'right'; ctx.fillText(label, 0, 0); ctx.restore(); }
      }
    }
    ctx.stroke();
  }
}

// ---------------------------------------------------------------- output

// The design as the laser should see it: bed-sized SVG in inches, laser colors, hairline cuts.
function buildSVG() {
  const sel = selected();
  canvas.discardActiveObject();
  allLeaves().forEach(exportStyleLeaf);
  const { w, h } = bedPx();
  const svg = canvas.toSVG({
    width: `${settings.bedW}in`, height: `${settings.bedH}in`,
    viewBox: { x: 0, y: 0, width: w, height: h },
  });
  restyleAll();
  reselect(sel);
  return svg;
}

const fileBase = () => ($('#doc-name').value.trim() || 'design').replace(/[\\/:*?"<>|]+/g, '-');

function exportSVG() {
  download(`${fileBase()}.svg`, buildSVG(), 'image/svg+xml');
}

async function exportPDF() {
  status('Making PDF…');
  try {
    const doc = await svgToPDF(buildSVG(), settings.bedW, settings.bedH);
    doc.save(`${fileBase()}.pdf`);
    status('');
  } catch (e) {
    status('PDF failed: ' + e.message, true);
    console.error(e);
  }
}

function jobInfo() {
  const ls = allLeaves();
  const cut = ls.filter(l => l.type !== 'image' && l.lmode === 'cut').length;
  const eng = ls.length - cut;
  const off = canvas.getObjects().filter(outsideBed).map(nameOf);
  const type = cut && eng ? 'Combined' : cut ? 'Vector' : 'Raster';
  return { cut, eng, off, type, empty: !ls.length };
}

function openSend() {
  const j = jobInfo(), u = unit().name;
  const box = $('#send-summary');
  box.innerHTML = '';
  const job = document.createElement('div');
  job.className = 'job';
  const add = (k, v) => job.insertAdjacentHTML('beforeend', `<span class="k">${k}</span><span>${v}</span>`);
  add('Page size', `${fmt(settings.bedW)} × ${fmt(settings.bedH)} ${u} (the whole bed)`);
  add('Cut', `${j.cut} item${j.cut === 1 ? '' : 's'} <span style="color:var(--cut)">(red, ${settings.cutWidth} in lines)</span>`);
  add('Engrave', `${j.eng} item${j.eng === 1 ? '' : 's'}`);
  add('Epilog job type', `<b>${j.type}</b>`);
  if (j.empty) job.insertAdjacentHTML('beforeend', '<span class="warn">The design is empty.</span>');
  if (j.off.length) {
    const s = document.createElement('span');
    s.className = 'warn';
    s.textContent = `Off the bed (only partly lasered): ${j.off.join(', ')}`;
    job.append(s);
  }
  box.append(job);
  $('#send-steps').innerHTML = `
    <li>Click <b>Print…</b> and choose your <b>Epilog</b> printer. Keep scale at 100% and margins at None (Chrome: <i>More settings</i>).</li>
    <li>In the Epilog settings, set the piece size to <b>${fmt(settings.bedW)} × ${fmt(settings.bedH)} ${u}</b> and the job type to <b>${j.type}</b>, then speed, power and frequency for your material.</li>
    <li>Engraving runs first, then the red lines are cut.</li>
    <li>If the print dialog gives you trouble, use <b>Download PDF</b> and print that from Acrobat or Preview instead.</li>`;
  ['#send-print', '#send-pdf', '#send-svg'].forEach(s => ($(s).disabled = j.empty));
  $('#dlg-send').showModal();
}

// ---------------------------------------------------------------- settings dialog

function openSettings() {
  const u = unit();
  $('#s-bedw').value = fmt(settings.bedW);
  $('#s-bedh').value = fmt(settings.bedH);
  $('#s-units').value = settings.units;
  $('#s-grid').value = fmt(settings.grid);
  $('#s-showgrid').checked = settings.showGrid;
  $('#s-snap').checked = settings.snap;
  $('#s-cutcolor').value = settings.cutColor;
  $('#s-cutwidth').value = settings.cutWidth;
  $('#s-engcolor').value = settings.engraveColor;
  $('#s-engwidth').value = settings.engWidth;
  $$('#dlg-settings .u').forEach(e => (e.textContent = u.name));
  $('#dlg-settings').showModal();
}

// Inputs are shown in the units chosen when the dialog opened; switching units converts them.
let dialogUnits = null;
$('#s-units').addEventListener('focus', () => (dialogUnits = $('#s-units').value));
$('#s-units').addEventListener('change', () => {
  const from = dialogUnits === 'mm' ? 25.4 : 1, to = $('#s-units').value === 'mm' ? 25.4 : 1;
  for (const id of ['#s-bedw', '#s-bedh', '#s-grid']) {
    const el = $(id);
    el.value = +((parseFloat(el.value) / from) * to).toFixed(to === 1 ? 3 : 2);
  }
  $$('#dlg-settings .u').forEach(e => (e.textContent = $('#s-units').value));
  dialogUnits = $('#s-units').value;
});

$('#dlg-settings').addEventListener('close', () => {
  const r = $('#dlg-settings').returnValue;
  if (r === 'reset') {
    settings = { ...DEFAULTS };
  } else if (r === 'ok') {
    const k = $('#s-units').value === 'mm' ? 25.4 : 1;
    const num = (id, min) => { const v = parseFloat($(id).value); return Number.isFinite(v) && v >= min ? v : null; };
    settings.units = $('#s-units').value;
    settings.bedW = (num('#s-bedw', 0.1) ?? settings.bedW * k) / k;
    settings.bedH = (num('#s-bedh', 0.1) ?? settings.bedH * k) / k;
    settings.grid = (num('#s-grid', 0.001) ?? settings.grid * k) / k;
    settings.showGrid = $('#s-showgrid').checked;
    settings.snap = $('#s-snap').checked;
    settings.cutColor = $('#s-cutcolor').value;
    settings.cutWidth = num('#s-cutwidth', 0.00001) ?? settings.cutWidth;
    settings.engraveColor = $('#s-engcolor').value;
    settings.engWidth = num('#s-engwidth', 0.0001) ?? settings.engWidth;
  } else return;
  saveSettings();
  restyleAll();
  fit();
  updateStatusBed();
  commit();
});

function updateStatusBed() {
  $('#status-bed').textContent = `Bed ${fmt(settings.bedW)} × ${fmt(settings.bedH)} ${unit().name}`;
  $('#ruler-unit').textContent = unit().name;
}

// ---------------------------------------------------------------- status line

let statusTimer;
function status(msg, warn = false) {
  const el = $('#status-msg');
  el.textContent = msg;
  el.style.color = warn ? 'var(--danger)' : '';
  clearTimeout(statusTimer);
  if (msg) statusTimer = setTimeout(() => (el.textContent = ''), 6000);
}

// ---------------------------------------------------------------- wiring

$('#shape-cats').innerHTML = CATEGORIES.map(c => `
  <details class="acc cat" id="cat-${c.id}"${c.id === 'basic' ? ' open' : ''}>
    <summary><span class="acc-title">${c.label}</span></summary>
    <div class="shape-grid">${SHAPES.map((s, i) => (s.cat === c.id ? `<button data-shape="${i}" title="${s.label}">${shapeIcon(s)}</button>` : '')).join('')}</div>
  </details>`).join('');
$('#shape-cats').addEventListener('click', e => {
  const b = e.target.closest('[data-shape]');
  if (b) addShape(SHAPES[+b.dataset.shape]);
});
$('#tool-text').onclick = addText;
$('#tool-image').onclick = () => $('#file-image').click();
$('#btn-import').onclick = () => $('#file-import').click();
for (const id of ['#file-import', '#file-image']) {
  $(id).addEventListener('change', e => { importFile(e.target.files[0]); e.target.value = ''; });
}

$('#btn-new').onclick = () => {
  if (canvas.getObjects().length && !confirm('Start a new design? Anything not saved will be lost.')) return;
  canvas.discardActiveObject();
  canvas.clear();
  $('#doc-name').value = 'Untitled design';
  commit();
};
$('#btn-save').onclick = () => download(`${fileBase()}.laser.json`, snapshot(), 'application/json');
$('#btn-open').onclick = () => $('#file-open').click();
$('#file-open').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await readFile(file, 'text'));
    if (data.bed?.w && data.bed?.h && (data.bed.w !== settings.bedW || data.bed.h !== settings.bedH)) {
      settings.bedW = data.bed.w;
      settings.bedH = data.bed.h;
      saveSettings();
      updateStatusBed();
      status(`Bed set to ${fmt(data.bed.w)} × ${fmt(data.bed.h)} ${unit().name} from the file`);
    }
    await loadState(data, { resetHistory: true, refit: true });
  } catch (err) {
    status('That file could not be opened: ' + err.message, true);
  }
});
$('#btn-export-svg').onclick = exportSVG;
$('#btn-export-pdf').onclick = exportPDF;
$('#btn-undo').onclick = undo;
$('#btn-redo').onclick = redo;
$('#btn-settings').onclick = openSettings;
$('#btn-about').onclick = () => $('#dlg-about').showModal();
// change log in the About box, and a one-time What's new note for each new version
$('#changelog').innerHTML = CHANGES.map(c => `<h5>Version ${c.version} <span>${c.date}</span></h5><ul>${c.items.map(i => `<li>${i}</li>`).join('')}</ul>`).join('');
$('#changes-sub').textContent = `Version ${CHANGES[0].version}, ${CHANGES[0].date}`;
$('#new-version').textContent = CHANGES[0].version;
$('#new-items').innerHTML = CHANGES[0].items.map(i => `<li>${i}</li>`).join('');
$('#dlg-new').addEventListener('close', () => {
  try { localStorage.setItem('ld.seenVersion', CHANGES[0].version); } catch { /* ok */ }
  if ($('#dlg-new').returnValue === 'all') { $('#acc-changes').open = true; $('#dlg-about').showModal(); }
});
{
  let seen = null;
  try { seen = localStorage.getItem('ld.seenVersion'); } catch { /* private mode: show it */ }
  if (seen !== CHANGES[0].version && window.parent === window) $('#dlg-new').showModal(); // not inside the test page
}
$('#btn-send').onclick = openSend;
$('#send-print').onclick = () => { printSVG(buildSVG(), settings.bedW, settings.bedH); $('#dlg-send').close(); };
$('#send-pdf').onclick = exportPDF;
$('#send-svg').onclick = exportSVG;
$('#doc-name').addEventListener('change', commit);

$('#zoom-in').onclick = () => setZoom(canvas.getZoom() * 1.25);
$('#zoom-out').onclick = () => setZoom(canvas.getZoom() / 1.25);
$('#zoom-fit').onclick = fit;
$('#zoom-label').onclick = () => setZoom(1);

$$('#p-mode button').forEach(b => (b.onclick = () => setMode(b.dataset.mode)));
$$('#p-engstyle button').forEach(b => (b.onclick = () => setEngStyle(b.dataset.style)));
$('#p-engwidth').addEventListener('change', e => setEngWidth(e.target.value));
for (const f of ['x', 'y', 'w', 'h', 'rot']) $(`#p-${f}`).addEventListener('change', e => setGeom(f, e.target.value));
$('#p-lock').onclick = () => { lockAspect = !lockAspect; $('#p-lock').classList.toggle('on', lockAspect); };
$('#p-sides').addEventListener('change', e => setShapeParam('sides', e.target.value));
$('#p-points').addEventListener('change', e => setShapeParam('points', e.target.value));
$('#p-inner').addEventListener('change', e => setShapeParam('inner', e.target.value));
$('#p-radius').addEventListener('change', e => setShapeParam('radius', e.target.value));
$('#p-thick').addEventListener('change', e => setShapeParam('thickness', e.target.value));
$('#p-petals').addEventListener('change', e => setShapeParam('petals', e.target.value));
$('#p-teeth').addEventListener('change', e => setShapeParam('teeth', e.target.value));
$('#p-hole').addEventListener('change', e => setShapeParam('hole', e.target.value));

$('#c-tol').addEventListener('input', e => ($('#c-tol-v').textContent = e.target.value));
$('#c-run').onclick = cleanSelected;
$('#c-reset').onclick = restoreOriginal;
$('#t-mode').addEventListener('change', e => ($('#row-sens').hidden = e.target.value === 'alpha'));
$('#t-run').onclick = traceSelected;
$('#o-run').onclick = offsetSelected;
for (const id of ['#o-dir', '#o-corner']) $$(id + ' button').forEach(b => (b.onclick = () => $$(id + ' button').forEach(x => x.classList.toggle('active', x === b))));
// accordions remember whether they were left open
for (const d of $$('details.acc')) {
  try { const v = localStorage.getItem('ld.' + d.id); if (v !== null) d.open = v === '1'; } catch { /* default */ }
  d.addEventListener('toggle', () => { try { localStorage.setItem('ld.' + d.id, d.open ? '1' : '0'); } catch { /* ok */ } });
}
$('#layers-group').onclick = () => ACTIONS.group();
$('#layers-ungroup').onclick = () => ACTIONS.ungroup();

$('#p-font').innerHTML = FONTS.map(f => `<option>${f.name}</option>`).join('');
let textTimer;
$('#p-text').addEventListener('input', e => { clearTimeout(textTimer); textTimer = setTimeout(() => setTextParam('text', e.target.value), 120); });
$('#p-font').addEventListener('change', e => setTextParam('font', e.target.value));
$('#p-weight').addEventListener('change', e => setTextParam('weight', +e.target.value));
$('#p-size').addEventListener('change', e => { const v = parseFloat(e.target.value); if (v > 0) setTextParam('size', v); });
$('#p-lineh').addEventListener('change', e => { const v = parseFloat(e.target.value); if (v > 0) setTextParam('lineHeight', v); });
$('#p-spacing').addEventListener('change', e => { const v = parseFloat(e.target.value); if (Number.isFinite(v)) setTextParam('spacing', v); });
$$('#p-align button').forEach(b => (b.onclick = () => setTextParam('align', b.dataset.align)));
const setArc = v => { v = Math.max(-360, Math.min(360, Math.round(+v) || 0)); $('#p-arc').value = v; $('#p-arc-range').value = v; setTextParam('arc', v); };
$('#p-arc-range').addEventListener('input', e => setArc(e.target.value));
$('#p-arc').addEventListener('change', e => setArc(e.target.value));
$('#p-arc-reset').onclick = () => setArc(0);
$$('[data-act]').forEach(b => (b.onclick = () => ACTIONS[b.dataset.act]()));
$$('[data-align-to]').forEach(b => (b.onclick = () => align(b.dataset.alignTo)));

canvas.on('selection:created', refreshUI);
canvas.on('selection:updated', refreshUI);
canvas.on('selection:cleared', refreshUI);
canvas.on('object:moving', ({ target }) => {
  if (settings.snap) {
    const g = settings.grid * PX, b = geomBBox(target);
    target.left += Math.round(b.left / g) * g - b.left;
    target.top += Math.round(b.top / g) * g - b.top;
  }
  updateGeom();
});
canvas.on('object:scaling', updateGeom);
canvas.on('object:rotating', updateGeom);
canvas.on('object:modified', ({ target }) => {
  if (target) bake(target);
  canvas.requestRenderAll();
  commit();
});

const typing = e => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;

document.addEventListener('keydown', e => {
  const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  if (mod && k === 's') { e.preventDefault(); $('#btn-save').click(); return; }
  if (typing(e) || document.querySelector('dialog[open]')) return;
  if (e.code === 'Space') { e.preventDefault(); if (!spaceDown) setPanMode(true); return; }
  const a = active();
  if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if (mod && k === 'y') { e.preventDefault(); redo(); }
  else if (mod && k === 'c') copy();
  else if (mod && k === 'x') { copy(); removeSelected(); }
  else if (mod && k === 'v') { e.preventDefault(); paste(); }
  else if (mod && k === 'd') { e.preventDefault(); ACTIONS.duplicate(); }
  else if (mod && k === 'a') { e.preventDefault(); reselect(canvas.getObjects()); refreshUI(); }
  else if (mod && k === 'g') { e.preventDefault(); e.shiftKey ? ACTIONS.ungroup() : ACTIONS.group(); }
  else if (mod && k === '0') { e.preventDefault(); fit(); }
  else if (mod && (k === '=' || k === '+')) { e.preventDefault(); setZoom(canvas.getZoom() * 1.25); }
  else if (mod && k === '-') { e.preventDefault(); setZoom(canvas.getZoom() / 1.25); }
  else if (k === 'delete' || k === 'backspace') { if (a) { e.preventDefault(); removeSelected(); } }
  else if (k === 'escape') { canvas.discardActiveObject(); canvas.requestRenderAll(); }
  else if (k === 't' && !mod) addText();
  else if (a && k.startsWith('arrow')) {
    e.preventDefault();
    const step = (e.shiftKey ? 0.5 : 0.05) * PX;
    a.left += k === 'arrowleft' ? -step : k === 'arrowright' ? step : 0;
    a.top += k === 'arrowup' ? -step : k === 'arrowdown' ? step : 0;
    a.setCoords();
    canvas.requestRenderAll();
    updateGeom();
    commitSoon();
  }
});
document.addEventListener('keyup', e => { if (e.code === 'Space' && spaceDown) setPanMode(false); });
window.addEventListener('blur', () => spaceDown && setPanMode(false));

// ---------------------------------------------------------------- start

updateStatusBed();
const saved = (() => { try { return localStorage.getItem('ld.autosave'); } catch { return null; } })();
if (saved) {
  loadState(saved, { resetHistory: true }).catch(() => commit());
} else {
  commit();
}

window.LD_READY = true; // the start-up error message in index.html stands down

Object.assign(window.LD, {
  addImage, cleanSelected, traceSelected, outlineOf,
  addShape: kindOrLabel => addShape(SHAPES.find(s => s.label === kindOrLabel || s.kind === kindOrLabel)),
  addText, setMode, setEngWidth, setGeom, setTextParam, setShapeParam, buildSVG, exportPDF, svgToPDF, settings: () => settings,
  geomBBox, align, undo, redo, active, reselect, ACTIONS, jobInfo,
});
