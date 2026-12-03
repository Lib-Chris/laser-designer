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
