// Trace and cut: turns a picture into a cut outline.
// The picture becomes a yes/no mask (its shape), the mask is grown by the offset, holes are
// filled unless wanted, and the mask's edges are traced, simplified and smoothed into a path.
// The path is in the picture's own pixel coordinates (0,0 = its top-left corner).

const WORK = 900; // long side of the working mask, in pixels

// opts: mode ('auto' | 'alpha' | 'background'), sensitivity (1-100), offset (picture pixels),
//       holes (bool), smooth (0-3)
export function traceImage(img, opts) {
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const ws = Math.min(4, Math.max(0.25, WORK / Math.max(iw, ih)));
  const r = Math.max(0, opts.offset * ws);
  const pad = Math.ceil(r) + 2;
  const w = Math.round(iw * ws), h = Math.round(ih * ws), W = w + pad * 2, H = h + pad * 2;

  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;

  let mask = foreground(px, w, h, opts);
  mask = padMask(mask, w, h, pad);
  if (r > 0) mask = grow(mask, W, H, r);
  if (!opts.holes) mask = fillHoles(mask, W, H);

  const minArea = Math.max(4, (0.02 * Math.max(W, H)) ** 2 * 0.25);
  const tol = [0.6, 1, 1.8, 3][opts.smooth ?? 2];
  const loops = contours(mask, W, H)
    .filter(l => Math.abs(area(l)) >= minArea)
    .map(l => chaikin(simplify(l, tol), opts.smooth ? 2 : 0));
  if (!loops.length) return null;

  const f = n => +n.toFixed(2);
  const toImg = ([x, y]) => `${f((x - pad) / ws)} ${f((y - pad) / ws)}`;
  return {
    d: loops.map(l => 'M' + l.map(toImg).join(' L') + ' Z').join(' '),
    loops: loops.length,
    usedMode: mask.usedMode,
  };
}

function foreground(px, w, h, opts) {
  const n = w * h, m = new Uint8Array(n);
  let transparent = 0;
  for (let i = 0; i < n; i++) if (px[i * 4 + 3] < 128) transparent++;
  const mode = opts.mode === 'auto' ? (transparent > n * 0.01 ? 'alpha' : 'background') : opts.mode;
  if (mode === 'alpha') {
    for (let i = 0; i < n; i++) m[i] = px[i * 4 + 3] >= 128 ? 1 : 0;
  } else {
    // background colour = median of the border pixels; anything far enough from it is the shape
    const border = [];
    for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x);
    for (let y = 0; y < h; y++) border.push(y * w, y * w + w - 1);
    const med = c => { const v = border.map(i => px[i * 4 + c]).sort((a, b) => a - b); return v[v.length >> 1]; };
    const bg = [med(0), med(1), med(2)];
    const limit = (101 - (opts.sensitivity ?? 50)) * 2.2; // higher sensitivity = smaller difference counts
    for (let i = 0; i < n; i++) {
      const a = px[i * 4 + 3];
      const d = Math.hypot(px[i * 4] - bg[0], px[i * 4 + 1] - bg[1], px[i * 4 + 2] - bg[2]);
      m[i] = a >= 128 && d > limit ? 1 : 0;
    }
  }
  m.usedMode = mode;
  return m;
}

function padMask(m, w, h, pad) {
  const W = w + pad * 2, out = new Uint8Array(W * (h + pad * 2));
  for (let y = 0; y < h; y++) out.set(m.subarray(y * w, y * w + w), (y + pad) * W + pad);
  out.usedMode = m.usedMode;
  return out;
}

// Grow the shape by r pixels: exact Euclidean distance transform (Felzenszwalb & Huttenlocher).
function grow(m, W, H, r) {
  const INF = 1e20, d = new Float64Array(W * H);
  for (let i = 0; i < d.length; i++) d[i] = m[i] ? 0 : INF;
  const f = new Float64Array(Math.max(W, H)), out = new Float64Array(Math.max(W, H));
  const v = new Int32Array(Math.max(W, H)), z = new Float64Array(Math.max(W, H) + 1);
  const pass = n => {
    let k = 0;
    v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < n; q++) {
      let s;
      do { const p = v[k]; s = (f[q] + q * q - (f[p] + p * p)) / (2 * q - 2 * p); } while (s <= z[k] && --k >= 0);
      k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; out[q] = (q - v[k]) ** 2 + f[v[k]]; }
  };
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) f[y] = d[y * W + x];
    pass(H);
    for (let y = 0; y < H; y++) d[y * W + x] = out[y];
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) f[x] = d[y * W + x];
    pass(W);
    for (let x = 0; x < W; x++) d[y * W + x] = out[x];
  }
  const res = new Uint8Array(W * H), r2 = r * r;
  for (let i = 0; i < res.length; i++) res[i] = d[i] <= r2 ? 1 : 0;
  return res;
}

// Everything the outside can't reach becomes part of the shape.
function fillHoles(m, W, H) {
  const out = new Uint8Array(W * H).fill(1), stack = [];
  const push = i => { if (!m[i] && out[i]) { out[i] = 0; stack.push(i); } };
  for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
  while (stack.length) {
    const i = stack.pop(), x = i % W;
    if (x > 0) push(i - 1);
    if (x < W - 1) push(i + 1);
    if (i >= W) push(i - W);
    if (i < W * (H - 1)) push(i + W);
  }
  return out;
}

// Closed loops along the pixel edges between shape and background.
function contours(m, W, H) {
  const V = W + 1, starts = new Map(), edges = [];
  const add = (x1, y1, x2, y2) => {
    const k = y1 * V + x1;
    edges.push({ k, x1, y1, x2, y2, used: false });
    if (!starts.has(k)) starts.set(k, []);
    starts.get(k).push(edges.length - 1);
  };
  const inside = (x, y) => x >= 0 && y >= 0 && x < W && y < H && m[y * W + x];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!m[y * W + x]) continue;
    if (!inside(x, y - 1)) add(x, y, x + 1, y);
    if (!inside(x + 1, y)) add(x + 1, y, x + 1, y + 1);
    if (!inside(x, y + 1)) add(x + 1, y + 1, x, y + 1);
    if (!inside(x - 1, y)) add(x, y + 1, x, y);
  }
  const loops = [];
  for (const e0 of edges) {
    if (e0.used) continue;
    const loop = [];
    let e = e0;
    while (e && !e.used) {
      e.used = true;
      loop.push([e.x1, e.y1]);
      const next = (starts.get(e.y2 * V + e.x2) || []).map(i => edges[i]).filter(n => !n.used);
      e = next[0];
    }
    if (loop.length > 2) loops.push(loop);
  }
  return loops;
}

function area(l) {
  let a = 0;
  for (let i = 0, j = l.length - 1; i < l.length; j = i++) a += (l[j][0] + l[i][0]) * (l[j][1] - l[i][1]);
  return a / 2;
}

// Douglas-Peucker on a closed loop.
function simplify(l, tol) {
  if (l.length < 8) return l;
  let far = 0, best = -1;
  for (let i = 1; i < l.length; i++) {
    const d = (l[i][0] - l[0][0]) ** 2 + (l[i][1] - l[0][1]) ** 2;
    if (d > best) { best = d; far = i; }
  }
  const dp = pts => {
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      const [ax, ay] = pts[a], [bx, by] = pts[b];
      const len = Math.hypot(bx - ax, by - ay) || 1;
      let idx = -1, max = tol;
      for (let i = a + 1; i < b; i++) {
        const d = Math.abs((bx - ax) * (ay - pts[i][1]) - (ax - pts[i][0]) * (by - ay)) / len;
        if (d > max) { max = d; idx = i; }
      }
      if (idx > 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
    }
    return pts.filter((_, i) => keep[i]);
  };
  const first = dp(l.slice(0, far + 1)), second = dp([...l.slice(far), l[0]]);
  return [...first, ...second.slice(1, -1)];
}

// Corner cutting: rounds off the steps without moving the outline much.
function chaikin(l, iterations) {
  for (let it = 0; it < iterations; it++) {
    const out = [];
    for (let i = 0; i < l.length; i++) {
      const [x0, y0] = l[i], [x1, y1] = l[(i + 1) % l.length];
      out.push([0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1], [0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1]);
    }
    l = out;
  }
  return l;
}

// Background clean-up for engraving: a background that looks white but isn't exactly white
// (common in AI images and JPEGs) gets dithered and etched by the laser. This makes every pixel
// close to the background colour fully transparent, which prints as blank.
// opts: tolerance (colour distance, 0-255), everywhere (also enclosed areas, not just the
// background connected to the picture's edges). Returns { url, cleared } or null.
export function cleanBackground(img, opts) {
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, w, h), px = data.data, n = w * h;

  const border = [];
  for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) border.push(y * w, y * w + w - 1);
  const opaque = border.filter(i => px[i * 4 + 3] >= 128);
  if (!opaque.length) return null; // edges already transparent
  const med = c => { const v = opaque.map(i => px[i * 4 + c]).sort((a, b) => a - b); return v[v.length >> 1]; };
  const bg = [med(0), med(1), med(2)];

  const near = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    near[i] = px[i * 4 + 3] < 128 ||
      Math.hypot(px[i * 4] - bg[0], px[i * 4 + 1] - bg[1], px[i * 4 + 2] - bg[2]) <= opts.tolerance ? 1 : 0;
  }
  let clear = near;
  if (!opts.everywhere) {
    clear = new Uint8Array(n);
    const stack = [];
    const push = i => { if (near[i] && !clear[i]) { clear[i] = 1; stack.push(i); } };
    border.forEach(push);
    while (stack.length) {
      const i = stack.pop(), x = i % w;
      if (x > 0) push(i - 1);
      if (x < w - 1) push(i + 1);
      if (i >= w) push(i - w);
      if (i < n - w) push(i + w);
    }
  }
  let cleared = 0;
  for (let i = 0; i < n; i++) if (clear[i]) { px[i * 4 + 3] = 0; cleared++; }
  ctx.putImageData(data, 0, 0);
  return { url: cv.toDataURL('image/png'), cleared: cleared / n, bg };
}
