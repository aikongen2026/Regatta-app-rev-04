// Leser PDF på telefonen/PC-en med pdf.js (Apache 2.0, ligger i vendor/). Ingenting sendes noe sted.
let library;
async function pdfjs() {
  library ??= await import('../vendor/pdf.min.mjs');
  library.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;
  return library;
}

export async function openPdf(file) {
  const lib = await pdfjs();
  return lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
}

/** Tekstbiter med posisjon → linjer i leserekkefølge, slik at tabellrader blir én linje. */
export function toLines(items) {
  const rows = [];
  for (const it of [...items].filter(i => i.str?.trim()).sort((a, b) => b.transform[5] - a.transform[5])) {
    const y = it.transform[5];
    const row = rows.find(r => Math.abs(r.y - y) < 3);
    if (row) row.items.push(it); else rows.push({ y, items: [it] });
  }
  return rows.map(r => {
    let end = null, line = '';
    for (const it of r.items.sort((a, b) => a.transform[4] - b.transform[4])) {
      line += (end != null && it.transform[4] - end > 1 ? ' ' : '') + it.str;
      end = it.transform[4] + (it.width || 0);
    }
    return line.replace(/\s+/g, ' ').trim();
  }).join('\n');
}

export async function pdfText(doc) {
  const pages = [];
  for (let n = 1; n <= Math.min(doc.numPages, 40); n++) {
    pages.push(toLines((await (await doc.getPage(n)).getTextContent()).items));
  }
  return pages.join('\n');
}

/** Én side som bilde, lengste side 1568 piksler. */
export async function pdfPage(doc, n) {
  const page = await doc.getPage(n);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: 1568 / Math.max(base.width, base.height) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport }).promise;
  return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
}
