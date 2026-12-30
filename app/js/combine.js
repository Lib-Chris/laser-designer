// Weld and Subtract, using Paper.js boolean operations (curves stay curves).
// Fabric objects go to Paper through their own SVG (so any transform, group or imported SVG
// shape works), and the result comes back as one SVG path in canvas coordinates.

let ready = false;
function setup() {
  if (!ready) {
    paper.setup(new paper.Size(1, 1)); // an off-screen project; nothing is drawn
    ready = true;
  }
}

// One Paper path item (possibly compound) for a Fabric object, in canvas coordinates.
function toPaper(obj) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg">${obj.toSVG()}</svg>`;
  const item = paper.project.importSVG(svg, { insert: false, expandShapes: true });
  const parts = item.getItems({ class: paper.PathItem }).filter(p => !(p.parent instanceof paper.CompoundPath));
  if (!parts.length) return null;
  // resolve each part's own overlaps (e.g. touching letters) and merge the parts
  let out = null;
  for (const p of parts) {
    // uniting a shape with a copy of itself merges its overlapping parts into one clean outline
    // (resolveCrossings alone leaves pieces sharing edges, which the laser would cut twice)
    const clean = p.unite(p.clone({ insert: false }), { insert: false });
    out = out ? out.unite(clean, { insert: false }) : clean;
  }
  return out;
}

const pathData = item => (item && !item.isEmpty() ? item.pathData : '');

// All objects merged into one outline. Returns SVG path data ('' if nothing).
export function weld(objs) {
  setup();
  let out = null;
  for (const o of objs) {
    const p = toPaper(o);
    if (p) out = out ? out.unite(p, { insert: false }) : p;
  }
  return pathData(out);
}

// The cutter (top object) removed from each of the others. Returns path data per object ('' if
// nothing is left of it).
export function subtract(objs, cutter) {
  setup();
  const knife = toPaper(cutter);
  return objs.map(o => {
    const p = toPaper(o);
    if (!p) return '';
    return pathData(knife ? p.subtract(knife, { insert: false }) : p);
  });
}

// Offset: one outline at a set distance outside (dist > 0) or inside (dist < 0) everything in
// `objs`, merged. Curves are flattened finely, then grown or shrunk with Clipper.
// Returns SVG path data in canvas coordinates ('' if nothing is left, e.g. an inside offset
// larger than the shape).
export function offsetOutline(objs, dist, round) {
  setup();
  let u = null;
  for (const o of objs) {
    const p = toPaper(o);
    if (p) u = u ? u.unite(p, { insert: false }) : p;
  }
  if (!u || u.isEmpty()) return '';
  const S = 100; // Clipper works in integers: hundredths of a canvas unit
  const C = ClipperLib;
  let paths = (u.children || [u]).map(c => {
    const f = c.clone({ insert: false });
    f.flatten(0.05);
    return f.segments.map(sg => ({ X: Math.round(sg.point.x * S), Y: Math.round(sg.point.y * S) }));
  }).filter(p => p.length > 2);
  paths = C.Clipper.SimplifyPolygons(paths, C.PolyFillType.pftEvenOdd); // consistent outer/hole direction
  const co = new C.ClipperOffset(2, 0.05 * S);
  co.AddPaths(paths, round ? C.JoinType.jtRound : C.JoinType.jtMiter, C.EndType.etClosedPolygon);
  let out = new C.Paths();
  co.Execute(out, dist * S);
  out = C.Clipper.CleanPolygons(out, 0.02 * S).filter(p => p.length > 2);
  const f = n => +(n / S).toFixed(2);
  return out.map(p => 'M' + p.map(q => `${f(q.X)} ${f(q.Y)}`).join(' L') + ' Z').join(' ');
}
