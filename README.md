# Laser Designer

A simple Cricut-style design tool for an Epilog laser: add shapes and text, choose **Cut** or
**Engrave** for each, and print the job to the Epilog driver at exact size.

**Feature overview (PDF, 4 pages):** [brochure/Laser-Designer.pdf](brochure/Laser-Designer.pdf)

Web app now; a Mac and Windows desktop app later (see Roadmap).

## Use

Open it at **<https://lib-chris.github.io/laser-designer/>**. The public site counts visits with Cloudflare Web Analytics (no cookies, no personal data). It runs entirely in your browser; nothing
is uploaded anywhere. Designs autosave in your browser, and **Save** writes a `.laser.json` file you
can open again later. It needs an internet connection (libraries and fonts load from public CDNs).

To run it from your own computer, serve the `app` folder with any static web server, for example
`python3 -m http.server -d app 8000`, then open <http://localhost:8000/>.

- **Shapes** (39, in three collapsible categories; `app/js/shapes.js`):
  - *Basic*: square, rectangle, rounded square/rectangle, circle, oval, triangle, diamond, pentagon,
    hexagon, octagon, half and quarter circle, parallelogram, trapezoid, ring, arrow, plus, line.
  - *Decorative*: star, starburst, heart, moon, cloud, flower, gear, shield, banner, speech bubble,
    lightning bolt, drop, leaf.
  - *Laser projects*: price tag, keychain tag, ornament (with holes), 1/8, 3/16 and 1/4 in holes, slot.
  - Resizing rebuilds a shape at the new size (corners stay round, no drift). Editable: sides, star
    points and inner size, corner radius, thickness (plus, ring), petals, gear teeth, hole size.
    Holes are sized in real inches, so they stay round and the same size when a shape is stretched.
    Shapes use the even-odd fill rule, so holes stay open when engraved filled.
- **Text**: 16 fonts. Text is turned into outlines (opentype.js), so it can be cut or engraved
  and prints exactly as it looks.
  **Curve text** (a collapsed section) bends it through up to ±360°: arch, smile or a full circle;
  letters stay rigid and are spaced at their middle height so both directions look even.
- **Offset** (select cut shapes or text; `offsetOutline` in `app/js/combine.js`, using Clipper 6.4.2):
  adds a cut line a set distance outside or inside, with round or sharp corners. Several selected
  objects share one merged outline. The outline remembers what it was made from: select it (or the
  shapes again) and the button becomes *Update offset outline*.
- **What's new**: `app/js/changelog.js` lists changes, newest first. Anyone who hasn't seen the
  newest version gets a one-time pop-up (stored as `ld.seenVersion`); the full list is under
  *Change log* in the About box. Add an entry there with every user-facing change.
- **Import**: SVG (unfilled strokes become cuts, everything else engraves) and pictures (engrave).
- **Pictures** (select one; `app/js/trace.js`):
  - *Clean up background*: a background that only looks white (AI images, JPEG noise) would be
    dithered and etched. This takes the background colour from the picture's edges and makes every
    pixel within the tolerance and connected to the edge fully transparent (optionally enclosed
    areas too). It always works from the original, which is kept, so "Restore original" undoes it.
  - *Trace and cut*: makes a red cut outline around the picture: finds the shape (transparent
    background, or difference from the background colour), grows it by the offset (exact distance
    transform), fills holes unless "inner holes" is ticked, traces and smooths the edge. The outline
    is grouped with its picture (one "tracegroup", so they move and resize together); tracing again
    replaces the outline inside the group. Clean first, then trace, for the best edge.
  - Both tools are collapsed sections (accordions) so the panel stays simple; they remember
    whether they were left open.
- **Cut** = red hairline, 0.001 in (vector). **Engrave** = a black line along the outline, with a
  line width you set per object (default 0.1 in; it must be thicker than the cut line, or the
  driver would cut it), raster engraved. "Filled" engraves the whole shape instead; new text starts
  filled, shapes start as outlines. Colors and default widths are in Settings.
- **Bed**: 24 × 24 in by default, changeable in Settings (inches or millimetres). Positions are
  measured from the bed's top-left corner, which is where the laser puts them.
- **Send to laser**: prints the whole bed as one page (no margins, 100%) through the browser's print
  dialog; also PDF and SVG downloads of the same job. It suggests the Epilog job type
  (Vector, Raster or Combined).
- **Selecting**: shapes are picked by their lines, so clicking an open area inside one selects
  whatever is behind it (text and pictures are picked anywhere in their box). A selected shape can
  still be dragged from inside.
- **Combine** (`app/js/combine.js`, Paper.js 0.12.18 booleans; curves stay curves): **Weld** joins
  the selected shapes (or the touching letters of one text) into one outline, so overlaps aren't cut
  twice; **Subtract** cuts the top selected shape out of the ones under it. The result is a plain
  outline that keeps the Cut/Engrave setting; Undo brings the originals back.
- **Layers**: Group / Ungroup buttons in the header; ▸ opens a group to show what's in it; click an
  item's Cut/Engrave tag to switch it (also inside groups); double-click a name to rename it.
- Undo/redo, copy/paste, duplicate, group, align, flip, layers list, snap to grid, rulers,
  save/open `.laser.json` files, and autosave in the browser (large pictures can be too big for
  the browser's autosave space; Save to a file to be safe).

Keys: Ctrl/⌘+Z, Ctrl/⌘+Shift+Z, C, V, X, D, A, G (Shift+G ungroups), S; Delete; arrows nudge
0.05 in (Shift: 0.5 in); T adds text; Space+drag or middle-drag pans; Ctrl/⌘+scroll zooms;
Ctrl/⌘+0 fits the bed. Zoom buttons float at the bottom-right of the canvas.

If the app can't start (for example a privacy setting or ad blocker blocks the libraries'
CDN), it shows a message listing what failed instead of a blank canvas.

## How it works

- `app/js/app.js`: editor (Fabric.js 5.3.0 canvas). Canvas units are 96 per inch, bed origin top-left.
  Every object stores `lmode` (cut/engrave), `engStyle`, `engWidth`, `kind`, `params`; the
  on-screen look and the export look are both derived from those.
- `app/js/shapes.js`: shape generators (path data that fills a w × h box exactly).
- `app/js/fonts.js`: font list and text-to-outline (fonts from Fontsource on jsDelivr, so text needs internet).
- `app/js/export.js`: downloads, PDF (jsPDF 2.5.1 + svg2pdf.js 2.2.3) and printing.
- Export sets each cut line to 0.001 in **after** all scaling (stroke width divided by the
  object's scale), and SVG numbers are written with 4 decimals (Fabric's default of 2 would turn
  0.096 into 0.1, i.e. 0.00104 in).

## Tests

`tests/test.html` drives the app in an iframe and checks shapes, resizing, text, undo, grouping,
alignment, pictures (clean-up and trace), the SVG (size, colors, every cut line 0.001 in after
transforms) and the PDF. Copy it into the served `app` folder and open it, or run it headless:

    chromium --headless=new --user-data-dir=$(mktemp -d) --virtual-time-budget=60000 \
      --dump-dom http://localhost:8000/test.html | grep -oE '(PASS|FAIL) [^<]*'

`tests/gallery.html` lays every shape out on the bed for a visual check.

Every push to `main` republishes the site (`.github/workflows/pages.yml`).

## Not yet checked

- Printing to the real Epilog driver. The page, sizes and line widths are right in the SVG and PDF;
  whether the browser's print path hands the driver true vectors (not an image) needs a test print.
  If it doesn't, print the PDF from Acrobat or Preview, and the desktop app (below) fixes it properly.

## Roadmap

1. Test print on the Epilog (Windows driver and, if your model has one, the Mac driver).
2. Desktop app with Electron: the same code, plus fonts and libraries bundled (works offline) and
   printing straight to the Epilog printer by name with the exact page size and no dialog
   (`webContents.print({ deviceName, pageSize, margins: { marginType: 'none' } })`).
3. Intersect and Exclude (same library, if wanted).
4. Finger-joint box maker (outer size, material thickness, finger width; open or closed top).
5. Offset/outline, more shapes,
   material presets (speed/power notes), a cut-order preview.
