// Fonts for the text tool. Text is turned into outlines with opentype.js, so it can be cut as well
// as engraved and looks the same in every export. Font files come from Fontsource on jsDelivr.

export const FONTS = [
  { name: 'Montserrat', pkg: 'montserrat', weights: [400, 700, 900] },
  { name: 'Roboto', pkg: 'roboto', weights: [300, 400, 700, 900] },
  { name: 'Oswald', pkg: 'oswald', weights: [300, 400, 700] },
  { name: 'Bebas Neue', pkg: 'bebas-neue', weights: [400] },
  { name: 'Playfair Display', pkg: 'playfair-display', weights: [400, 700, 900] },
  { name: 'Righteous', pkg: 'righteous', weights: [400] },
  { name: 'Bungee', pkg: 'bungee', weights: [400] },
  { name: 'Black Ops One', pkg: 'black-ops-one', weights: [400] },
  { name: 'Comic Neue', pkg: 'comic-neue', weights: [300, 400, 700] },
  { name: 'Permanent Marker', pkg: 'permanent-marker', weights: [400] },
  { name: 'Lobster', pkg: 'lobster', weights: [400] },
  { name: 'Pacifico', pkg: 'pacifico', weights: [400] },
  { name: 'Dancing Script', pkg: 'dancing-script', weights: [400, 700] },
  { name: 'Great Vibes', pkg: 'great-vibes', weights: [400] },
  { name: 'Stardos Stencil', pkg: 'stardos-stencil', weights: [400, 700] },
  { name: 'Allerta Stencil', pkg: 'allerta-stencil', weights: [400] },
];

export const WEIGHT_NAMES = { 300: 'Light', 400: 'Regular', 500: 'Medium', 700: 'Bold', 900: 'Black' };

const cache = new Map();

export function fontInfo(name) {
  return FONTS.find(f => f.name === name) || FONTS[0];
}

export function nearestWeight(name, weight) {
  const ws = fontInfo(name).weights;
  return ws.reduce((a, b) => (Math.abs(b - weight) < Math.abs(a - weight) ? b : a), ws[0]);
}

export function loadFont(name, weight) {
  const info = fontInfo(name), w = nearestWeight(info.name, weight);
  const key = `${info.name}|${w}`;
  if (!cache.has(key)) {
    const url = `https://cdn.jsdelivr.net/npm/@fontsource/${info.pkg}@5.3.0/files/${info.pkg}-latin-${w}-normal.woff`;
    cache.set(key, fetch(url)
      .then(r => { if (!r.ok) throw new Error(`font ${key}: HTTP ${r.status}`); return r.arrayBuffer(); })
      .then(buf => {
        // also register it with the page so the font list can show a preview
        try { document.fonts.add(new FontFace(`LD ${info.name}`, buf.slice(0), { weight: String(w) })); } catch { /* preview only */ }
        return opentype.parse(buf);
      })
      .catch(e => { cache.delete(key); throw e; }));
  }
  return cache.get(key);
}

// params: text, size (points), align (left|center|right), lineHeight (x size), spacing (points)
export function textPathData(font, params) {
  const sizePx = (params.size / 72) * 96;
  const scale = sizePx / font.unitsPerEm;
  const spacing = ((params.spacing || 0) / 72) * 96;
  const lines = String(params.text ?? '').split('\n');
  const laid = lines.map(line => {
    const glyphs = font.stringToGlyphs(line);
    const xs = [];
    let x = 0;
    glyphs.forEach((g, i) => {
      xs.push(x);
      x += (g.advanceWidth || 0) * scale + spacing;
      if (i < glyphs.length - 1) x += font.getKerningValue(g, glyphs[i + 1]) * scale;
    });
    return { glyphs, xs, width: glyphs.length ? x - spacing : 0 };
  });
  const maxW = Math.max(0, ...laid.map(l => l.width));
  const path = new opentype.Path();
  const ascent = font.ascender * scale;
  laid.forEach((l, li) => {
    const off = params.align === 'center' ? (maxW - l.width) / 2 : params.align === 'right' ? maxW - l.width : 0;
    const baseline = ascent + li * (params.lineHeight || 1.15) * sizePx;
    l.glyphs.forEach((g, i) => path.extend(g.getPath(off + l.xs[i], baseline, sizePx)));
  });
  return path.commands.length ? path.toPathData(3) : '';
}
