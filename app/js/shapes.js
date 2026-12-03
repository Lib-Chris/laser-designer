// Shape library. Every shape is generated as SVG path data whose outline fills a w x h box
// exactly, so a shape can be rebuilt at a new size without drifting. Curved shapes are either
// built from Bezier/arc commands whose extremes are end points, or sampled and fitted to the box.
// Holes (ring, tags, ornament, gear) are extra sub-paths sized in real inches, so they stay
// round and the same size when the shape is stretched; shapes use the even-odd fill rule.

const K = 0.5522847498; // cubic Bezier circle constant
const TAU = Math.PI * 2;
const f = n => +n.toFixed(3);

export const CATEGORIES = [
  { id: 'basic', label: 'Basic shapes' },
  { id: 'deco', label: 'Decorative' },
  { id: 'laser', label: 'Laser projects' },
];

export const SHAPES = [
  // basic
  { cat: 'basic', kind: 'rect', label: 'Square', w: 2, h: 2, params: { radius: 0 } },
  { cat: 'basic', kind: 'rect', label: 'Rectangle', w: 3, h: 2, params: { radius: 0 } },
  { cat: 'basic', kind: 'rect', label: 'Rounded square', w: 2, h: 2, params: { radius: 0.25 } },
  { cat: 'basic', kind: 'rect', label: 'Rounded rectangle', w: 3, h: 2, params: { radius: 0.25 } },
  { cat: 'basic', kind: 'ellipse', label: 'Circle', w: 2, h: 2 },
  { cat: 'basic', kind: 'ellipse', label: 'Oval', w: 3, h: 2 },
  { cat: 'basic', kind: 'triangle', label: 'Triangle', w: 2, h: 1.75 },
  { cat: 'basic', kind: 'polygon', label: 'Diamond', w: 1.5, h: 2, params: { sides: 4 } },
  { cat: 'basic', kind: 'polygon', label: 'Pentagon', w: 2, h: 2, params: { sides: 5 } },
  { cat: 'basic', kind: 'polygon', label: 'Hexagon', w: 2, h: 2, params: { sides: 6 } },
  { cat: 'basic', kind: 'polygon', label: 'Octagon', w: 2, h: 2, params: { sides: 8 } },
  { cat: 'basic', kind: 'half', label: 'Half circle', w: 2, h: 1 },
  { cat: 'basic', kind: 'quarter', label: 'Quarter circle', w: 2, h: 2 },
  { cat: 'basic', kind: 'parallelogram', label: 'Parallelogram', w: 3, h: 1.5 },
  { cat: 'basic', kind: 'trapezoid', label: 'Trapezoid', w: 3, h: 1.75 },
  { cat: 'basic', kind: 'ring', label: 'Ring', w: 2, h: 2, params: { thickness: 0.3 } },
  { cat: 'basic', kind: 'arrow', label: 'Arrow', w: 2.5, h: 1.5 },
  { cat: 'basic', kind: 'plus', label: 'Plus', w: 2, h: 2, params: { thickness: 0.34 } },
  { cat: 'basic', kind: 'line', label: 'Line', w: 3, h: 0 },
  // decorative
  { cat: 'deco', kind: 'star', label: 'Star', w: 2, h: 2, params: { points: 5, inner: 0.45 } },
  { cat: 'deco', kind: 'star', label: 'Starburst', w: 2.5, h: 2.5, params: { points: 16, inner: 0.8 } },
  { cat: 'deco', kind: 'heart', label: 'Heart', w: 2, h: 1.8 },
  { cat: 'deco', kind: 'moon', label: 'Moon', w: 1.6, h: 2 },
  { cat: 'deco', kind: 'cloud', label: 'Cloud', w: 3, h: 1.8 },
  { cat: 'deco', kind: 'flower', label: 'Flower', w: 2, h: 2, params: { petals: 6 } },
  { cat: 'deco', kind: 'gear', label: 'Gear', w: 2, h: 2, params: { teeth: 12, hole: 0.25 } },
  { cat: 'deco', kind: 'shield', label: 'Shield', w: 1.8, h: 2.2 },
  { cat: 'deco', kind: 'banner', label: 'Banner', w: 3.5, h: 1 },
  { cat: 'deco', kind: 'bubble', label: 'Speech bubble', w: 2.5, h: 2 },
  { cat: 'deco', kind: 'bolt', label: 'Lightning bolt', w: 1.4, h: 2.4 },
  { cat: 'deco', kind: 'drop', label: 'Drop', w: 1.4, h: 2 },
  { cat: 'deco', kind: 'leaf', label: 'Leaf', w: 2.2, h: 1.6 },
  // laser projects
  { cat: 'laser', kind: 'pricetag', label: 'Price tag', w: 3, h: 1.6, params: { hole: 0.1875 } },
  { cat: 'laser', kind: 'keychain', label: 'Keychain tag', w: 2.5, h: 1, params: { hole: 0.1875 } },
  { cat: 'laser', kind: 'ornament', label: 'Ornament', w: 3, h: 3.6, params: { hole: 0.15 } },
  { cat: 'laser', kind: 'ellipse', label: '1/8 in hole', w: 0.125, h: 0.125, icon: '⅛' },
  { cat: 'laser', kind: 'ellipse', label: '3/16 in hole', w: 0.1875, h: 0.1875, icon: '3⁄16' },
  { cat: 'laser', kind: 'ellipse', label: '1/4 in hole', w: 0.25, h: 0.25, icon: '¼' },
  { cat: 'laser', kind: 'slot', label: 'Slot', w: 1, h: 0.25 },
];

// Kinds whose geometry comes from shapePath(); they are rebuilt (not stretched) when resized.
export const PATH_KINDS = new Set(SHAPES.map(s => s.kind));

const poly = pts => 'M' + pts.map(([x, y]) => `${f(x)} ${f(y)}`).join(' L') + ' Z';
const loops = ls => ls.map(poly).join(' ');

// Scale point loops together so their combined bounding box is exactly w x h.
function fitLoops(ls, w, h) {
  const all = ls.flat(), xs = all.map(p => p[0]), ys = all.map(p => p[1]);
  const x0 = Math.min(...xs), y0 = Math.min(...ys);
  const sx = w / (Math.max(...xs) - x0 || 1), sy = h / (Math.max(...ys) - y0 || 1);
  return ls.map(l => l.map(([x, y]) => [(x - x0) * sx, (y - y0) * sy]));
}
const fit = (pts, w, h) => fitLoops([pts], w, h)[0];

function radial(count, radiusAt) {
  const pts = [];
  for (let i = 0; i < count; i++) {
    const a = -Math.PI / 2 + (i * TAU) / count, r = radiusAt(i);
    pts.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  return pts;
}

// Points along a circular arc from angle a0 to a1 (radians, y down), end points included.
function arc(cx, cy, r, a0, a1, step = Math.PI / 90) {
  const n = Math.max(2, Math.ceil(Math.abs(a1 - a0) / step)), pts = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

function quad(p0, c, p1, n = 40) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    pts.push([u * u * p0[0] + 2 * u * t * c[0] + t * t * p1[0], u * u * p0[1] + 2 * u * t * c[1] + t * t * p1[1]]);
  }
  return pts;
}

function ellipsePath(cx, cy, rx, ry) {
  const kx = rx * K, ky = ry * K;
  return `M${f(cx)} ${f(cy - ry)} C${f(cx + kx)} ${f(cy - ry)} ${f(cx + rx)} ${f(cy - ky)} ${f(cx + rx)} ${f(cy)} ` +
    `C${f(cx + rx)} ${f(cy + ky)} ${f(cx + kx)} ${f(cy + ry)} ${f(cx)} ${f(cy + ry)} ` +
    `C${f(cx - kx)} ${f(cy + ry)} ${f(cx - rx)} ${f(cy + ky)} ${f(cx - rx)} ${f(cy)} ` +
    `C${f(cx - rx)} ${f(cy - ky)} ${f(cx - kx)} ${f(cy - ry)} ${f(cx)} ${f(cy - ry)} Z`;
}

function roundRectPath(w, h, radiusPx) {
  const r = Math.max(0, Math.min(radiusPx, w / 2, h / 2));
  if (!r) return poly([[0, 0], [w, 0], [w, h], [0, h]]);
  const c = r * (1 - K);
  return `M${f(r)} 0 H${f(w - r)} C${f(w - c)} 0 ${f(w)} ${f(c)} ${f(w)} ${f(r)} V${f(h - r)} ` +
    `C${f(w)} ${f(h - c)} ${f(w - c)} ${f(h)} ${f(w - r)} ${f(h)} H${f(r)} C${f(c)} ${f(h)} 0 ${f(h - c)} 0 ${f(h - r)} ` +
    `V${f(r)} C0 ${f(c)} ${f(c)} 0 ${f(r)} 0 Z`;
}

// A hanging hole: diameter from params (inches), limited so it always fits inside.
const holeR = (p, max) => Math.max(0, Math.min(((p.hole ?? 0.1875) * 96) / 2, max));

// Cloud: a flat bottom with a chain of overlapping circles along the top.
function cloudLoop() {
  const C = [[0.22, 0.6, 0.22], [0.45, 0.4, 0.3], [0.72, 0.45, 0.25], [0.86, 0.62, 0.18]], B = 0.76; // every end circle must reach B
  const upper = (a, b) => { // the higher of the two crossing points of circles a and b
    const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy);
    const l = (a[2] ** 2 - b[2] ** 2 + d * d) / (2 * d), hh = Math.sqrt(a[2] ** 2 - l * l);
    const mx = a[0] + (dx * l) / d, my = a[1] + (dy * l) / d;
    const p1 = [mx + (hh * dy) / d, my - (hh * dx) / d], p2 = [mx - (hh * dy) / d, my + (hh * dx) / d];
    return p1[1] < p2[1] ? p1 : p2;
  };
  const ang = (c, p) => Math.atan2(p[1] - c[1], p[0] - c[0]);
  const first = C[0], last = C[C.length - 1];
  const start = [first[0] - Math.sqrt(first[2] ** 2 - (B - first[1]) ** 2), B];
  const end = [last[0] + Math.sqrt(last[2] ** 2 - (B - last[1]) ** 2), B];
  const pts = [];
  let from = start;
  C.forEach((c, i) => {
    const to = i < C.length - 1 ? upper(c, C[i + 1]) : end;
    let a0 = ang(c, from), a1 = ang(c, to);
    while (a1 <= a0) a1 += TAU; // clockwise on screen, over the top
    pts.push(...arc(c[0], c[1], c[2], a0, a1).slice(i ? 1 : 0));
    from = to;
  });
  return pts;
}

export function shapePath(kind, w, h, p = {}) {
  const u = (x, y) => `${f(x * w)} ${f(y * h)}`;
  const scaled = pts => pts.map(([x, y]) => [x * w, y * h]);
  switch (kind) {
    case 'rect':
      return roundRectPath(w, h, (p.radius || 0) * 96);
    case 'slot':
      return roundRectPath(w, h, Math.min(w, h) / 2);
    case 'ellipse':
      return ellipsePath(w / 2, h / 2, w / 2, h / 2);
    case 'ring': {
      const t = Math.min(0.9, Math.max(0.05, p.thickness ?? 0.3)) * Math.min(w, h) / 2;
      return ellipsePath(w / 2, h / 2, w / 2, h / 2) + ' ' + ellipsePath(w / 2, h / 2, w / 2 - t, h / 2 - t);
    }
    case 'triangle':
      return poly([[w / 2, 0], [w, h], [0, h]]);
    case 'polygon': {
      const n = Math.max(3, Math.round(p.sides || 6));
      return poly(fit(radial(n, () => 1), w, h));
    }
    case 'star': {
      const n = Math.max(3, Math.round(p.points || 5)), inner = Math.min(0.95, Math.max(0.05, p.inner ?? 0.45));
      return poly(fit(radial(n * 2, i => (i % 2 ? inner : 1)), w, h));
    }
    case 'half':
      return `M0 ${f(h)} A${f(w / 2)} ${f(h)} 0 0 1 ${f(w)} ${f(h)} Z`;
    case 'quarter':
      return `M0 ${f(h)} V0 A${f(w)} ${f(h)} 0 0 1 ${f(w)} ${f(h)} Z`;
    case 'parallelogram':
      return poly(scaled([[0.25, 0], [1, 0], [0.75, 1], [0, 1]]));
    case 'trapezoid':
      return poly(scaled([[0.22, 0], [0.78, 0], [1, 1], [0, 1]]));
    case 'heart':
      return `M${u(.5, .22)} C${u(.5, .08)} ${u(.38, 0)} ${u(.25, 0)} C${u(.1, 0)} ${u(0, .12)} ${u(0, .3)} ` +
        `C${u(0, .55)} ${u(.25, .75)} ${u(.5, 1)} C${u(.75, .75)} ${u(1, .55)} ${u(1, .3)} ` +
        `C${u(1, .12)} ${u(.9, 0)} ${u(.75, 0)} C${u(.62, 0)} ${u(.5, .08)} ${u(.5, .22)} Z`;
    case 'arrow':
      return poly(scaled([[0, .3], [.6, .3], [.6, 0], [1, .5], [.6, 1], [.6, .7], [0, .7]]));
    case 'plus': {
      const t = Math.min(0.9, Math.max(0.05, p.thickness ?? 0.34)), a = (1 - t) / 2, b = a + t;
      return poly(scaled([[a, 0], [b, 0], [b, a], [1, a], [1, b], [b, b], [b, 1], [a, 1], [a, b], [0, b], [0, a], [a, a]]));
    }
    case 'bubble': {
      const hb = h * 0.78, r = Math.min(w * 0.2, hb * 0.3);
      return `M${f(r)} 0 H${f(w - r)} Q${f(w)} 0 ${f(w)} ${f(r)} V${f(hb - r)} Q${f(w)} ${f(hb)} ${f(w - r)} ${f(hb)} ` +
        `H${f(w * .4)} L${f(w * .15)} ${f(h)} L${f(Math.max(w * .24, r))} ${f(hb)} H${f(r)} Q0 ${f(hb)} 0 ${f(hb - r)} V${f(r)} Q0 0 ${f(r)} 0 Z`;
    }
    case 'moon': { // crescent: circle minus an overlapping circle shifted right
      const d = 0.55, t = Math.acos(d / 2);
      const outer = arc(0, 0, 1, t, TAU - t);
      const inner = arc(d, 0, 1, Math.PI + t, Math.PI - t).slice(1, -1);
      return poly(fit([...outer, ...inner], w, h));
    }
    case 'cloud':
      return poly(fit(cloudLoop(), w, h));
    case 'flower': {
      const n = Math.max(3, Math.min(24, Math.round(p.petals || 6))), pts = [];
      for (let i = 0; i < 720; i++) {
        const a = (i / 720) * TAU, r = 0.55 + 0.45 * Math.abs(Math.cos((n * (a + Math.PI / 2)) / 2));
        pts.push([r * Math.cos(a), r * Math.sin(a)]);
      }
      return poly(fit(pts, w, h));
    }
    case 'gear': {
      const n = Math.max(6, Math.min(60, Math.round(p.teeth || 12))), per = TAU / n, off = -Math.PI / 2 - per / 2;
      const pts = [];
      for (let i = 0; i < n; i++) {
        const a = off + i * per;
        pts.push(...arc(0, 0, 0.8, a, a + 0.2 * per, per / 8), ...arc(0, 0, 1, a + 0.32 * per, a + 0.68 * per, per / 8),
          ...arc(0, 0, 0.8, a + 0.8 * per, a + per, per / 8).slice(0, -1));
      }
      const r = holeR(p, Math.min(w, h) * 0.3);
      return poly(fit(pts, w, h)) + (r ? ' ' + ellipsePath(w / 2, h / 2, r, r) : '');
    }
    case 'shield':
      return poly(fit([[0, 0], [1, 0], ...quad([1, 0.42], [1, 0.82], [0.5, 1]), ...quad([0.5, 1], [0, 0.82], [0, 0.42]).slice(1)], w, h));
    case 'banner':
      return poly(scaled([[0, 0], [1, 0], [0.88, 0.5], [1, 1], [0, 1], [0.12, 0.5]]));
    case 'bolt':
      return poly(fit([[0.55, 0], [0.08, 0.56], [0.45, 0.56], [0.28, 1], [0.92, 0.38], [0.55, 0.38], [0.78, 0]], w, h));
    case 'drop': { // a point on top, round at the bottom
      const d = 1.9, t = Math.acos(1 / d);
      return poly(fit([[0, -d], ...arc(0, 0, 1, -Math.PI / 2 + t, (3 * Math.PI) / 2 - t)], w, h));
    }
    case 'leaf': { // two arcs meeting in points, tilted
      const top = arc(0, 0.6, 1, Math.atan2(-0.6, -0.8), Math.atan2(-0.6, 0.8));
      const bottom = arc(0, -0.6, 1, Math.atan2(0.6, 0.8), Math.atan2(0.6, -0.8)).slice(1, -1);
      const tilt = -0.5, c = Math.cos(tilt), s = Math.sin(tilt);
      return poly(fit([...top, ...bottom].map(([x, y]) => [x * c - y * s, x * s + y * c]), w, h));
    }
    case 'pricetag': {
      const r = holeR(p, Math.min(h * 0.25, w * 0.08));
      return poly(scaled([[0.28, 0], [1, 0], [1, 1], [0.28, 1], [0, 0.5]])) + (r ? ' ' + ellipsePath(w * 0.24, h / 2, r, r) : '');
    }
    case 'keychain': {
      const r = holeR(p, Math.min(h * 0.3, w * 0.2)), corner = Math.min(0.25 * 96, h / 2);
      const cx = Math.min(w / 2, 0.12 * 96 + r + corner * 0.3);
      return roundRectPath(w, h, corner) + (r ? ' ' + ellipsePath(cx, h / 2, r, r) : '');
    }
    case 'ornament': { // a round (or oval, when stretched) body with a rounded hanging tab on top
      const tw = Math.min(0.6 * 96, w * 0.3, h * 0.3), tr = tw / 2, cx = w / 2;
      const rx = w / 2, ry = (h - tw) / 2, cy = h - ry; // the tab sticks up one tab-width above the body
      const yi = cy - ry * Math.sqrt(1 - (tr / rx) ** 2), r = holeR(p, tr * 0.7);
      return `M${f(cx + tr)} ${f(tr)} L${f(cx + tr)} ${f(yi)} A${f(rx)} ${f(ry)} 0 1 1 ${f(cx - tr)} ${f(yi)} ` +
        `L${f(cx - tr)} ${f(tr)} A${f(tr)} ${f(tr)} 0 0 1 ${f(cx + tr)} ${f(tr)} Z` + (r ? ' ' + ellipsePath(cx, tr, r, r) : '');
    }
    case 'line':
      return `M0 0 L${f(w)} 0`;
  }
  throw new Error('unknown shape ' + kind);
}

// Preview for the shape library buttons: the shape at its real proportions, holes included.
export function shapeIcon(def) {
  const W = def.w * 96, H = (def.h || 0) * 96, k = Math.max(W, H), pad = k * 0.08;
  const d = shapePath(def.kind, W, H, def.params || {});
  const box = `${-pad - (k - W) / 2} ${-pad - (k - H) / 2} ${k + pad * 2} ${k + pad * 2}`;
  return `<svg viewBox="${box}" width="32" height="32" aria-hidden="true">` +
    `<path d="${d}" fill="none" stroke="currentColor" stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>` +
    (def.icon ? `<span class="icon-label">${def.icon}</span>` : '');
}
