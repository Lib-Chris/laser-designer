// Output: files and printing. The SVG coming in is already in laser colors and line widths,
// sized in inches with 96 user units per inch.

export function download(name, data, type) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

export async function svgToPDF(svg, wIn, hIn) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'in', format: [wIn, hIn], orientation: wIn > hIn ? 'landscape' : 'portrait', compress: true });
  const holder = document.createElement('div');
  holder.style.cssText = 'position:fixed;left:-99999px;top:0;width:0;height:0;overflow:hidden';
  holder.innerHTML = svg;
  document.body.appendChild(holder);
  try {
    await doc.svg(holder.querySelector('svg'), { x: 0, y: 0, width: wIn, height: hIn });
  } finally {
    holder.remove();
  }
  return doc;
}

// Prints through the browser's print dialog at exact size: page = laser bed, no margins.
export function printSVG(svg, wIn, hIn) {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  frame.srcdoc = `<!doctype html><html><head><title>Laser job</title><style>
    @page { size: ${wIn}in ${hIn}in; margin: 0 }
    html, body { margin: 0; padding: 0; background: #fff }
    svg { display: block; width: ${wIn}in; height: ${hIn}in }
  </style></head><body>${svg}</body></html>`;
  frame.onload = () => {
    frame.contentWindow.focus();
    frame.contentWindow.print();
    setTimeout(() => frame.remove(), 60000);
  };
  document.body.appendChild(frame);
}
