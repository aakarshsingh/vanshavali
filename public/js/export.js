// Export the tree to PNG / PDF / Review A4 PDF.
// Uses canvg to rasterize the live SVG with already-loaded Noto Sans Devanagari.
// jsPDF and canvg are self-hosted under /vendor so export never depends on a CDN.

const PARCHMENT = '#FDFBF7';
const MAX_CANVAS_DIM = 12000;
const EXPORT_DPR = 3;
const PAPER_LONG_MM = { a1: 841, a2: 594, a3: 420 };

function _buildExportClone() {
  const svg = document.getElementById('tree-svg');
  if (!svg) return null;
  const clone = svg.cloneNode(true);

  clone.style.transform = '';
  clone.style.transformOrigin = '';
  clone.style.width = '';
  clone.style.height = '';

  const hint = clone.querySelector('#empty-hint');
  if (hint) hint.remove();
  clone.querySelectorAll('.affordance, .collapse-toggle, .pending-badge').forEach((el) => el.remove());

  return clone;
}

function _rotateCanvas(src) {
  const rc = document.createElement('canvas');
  rc.width = src.height;
  rc.height = src.width;
  const ctx = rc.getContext('2d');
  ctx.translate(rc.width / 2, rc.height / 2);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return rc;
}

async function _rasterize(clone) {
  const w = parseInt(clone.getAttribute('width'), 10) || 800;
  const h = parseInt(clone.getAttribute('height'), 10) || 600;

  let dpr = EXPORT_DPR;
  while (dpr > 1 && (w * dpr > MAX_CANVAS_DIM || h * dpr > MAX_CANVAS_DIM)) dpr -= 0.25;

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);

  const ctx = canvas.getContext('2d');

  if (document.fonts && document.fonts.ready) {
    try { await document.fonts.ready; } catch { /* non-fatal */ }
  }

  if (!window.canvg || !window.canvg.Canvg) {
    throw new Error('Renderer (canvg) not loaded');
  }

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = PARCHMENT;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const svgStr = new XMLSerializer().serializeToString(clone);
  const v = await window.canvg.Canvg.fromString(ctx, svgStr, {
    ignoreDimensions: true,
    ignoreClear: true,
  });
  v.resize(canvas.width, canvas.height, 'xMidYMid meet');
  await v.render();

  return { canvas, w, h };
}

async function _withExportLang(lang, fn) {
  const state = window.__state;
  const needSwap = state && lang !== state.lang && typeof renderTree === 'function';
  if (needSwap) renderTree({ ...state, lang });
  try {
    return await fn();
  } finally {
    if (needSwap) renderTree(state);
  }
}

function _appendTreeOverview(doc, canvas, w, h) {
  const M = 10;
  const A4W = 297;
  const A4H = 210;
  const usableW = A4W - M * 2;
  const usableH = A4H - M * 2;

  const ratio = Math.min(usableW / w, usableH / h);
  const imgW = w * ratio;
  const imgH = h * ratio;
  const imgX = (A4W - imgW) / 2;
  const imgY = M + (usableH - imgH) / 2;

  doc.addImage(canvas.toDataURL('image/png'), 'PNG', imgX, imgY, imgW, imgH, undefined, 'FAST');
}

async function _exportReview(canvas, w, h, tree) {
  const jsPDF = window.jspdf && window.jspdf.jsPDF;
  if (!jsPDF) throw new Error('PDF library not loaded');
  if (!window.ReviewSections) throw new Error('Review sections not loaded');

  const state = window.__state || {};
  const persons = state.persons || [];
  const relationships = state.relationships || [];
  const titleEn = tree.title_en || tree.title_hi || 'Vanshavali';

  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  _appendTreeOverview(doc, canvas, w, h);

  const lang = state.lang || 'en';
  await window.ReviewSections.appendFlattenedCards(doc, persons, relationships, lang, `${titleEn} — Flattened`);

  doc.save('vanshavali-review.pdf');
}

async function doExport(opts) {
  const format = (opts && opts.format) || 'png';
  const stateLang = (window.__state && window.__state.lang) || 'en';
  const lang = format === 'review' ? stateLang : ((opts && opts.lang) || 'en');
  const tree = (window.__state && window.__state.tree) || {};

  try {
    const capture = async () => {
      const clone = _buildExportClone();
      if (!clone) throw new Error('Nothing to export');
      return _rasterize(clone);
    };

    const { canvas, w, h } = format === 'review'
      ? await capture()
      : await _withExportLang(lang, capture);

    if (format === 'review') {
      await _exportReview(canvas, w, h, tree);
      return;
    }

    if (format === 'pdf') {
      const jsPDF = window.jspdf && window.jspdf.jsPDF;
      if (!jsPDF) throw new Error('PDF library not loaded');

      const longMM = PAPER_LONG_MM[(opts && opts.paper)] || PAPER_LONG_MM.a2;
      const margin = 8;
      const footerH = 8;

      const rotate = (opts && opts.orient) === 'portrait';
      const drawCanvas = rotate ? _rotateCanvas(canvas) : canvas;
      const ew = rotate ? h : w;
      const eh = rotate ? w : h;

      const effLandscape = ew >= eh;
      let pageW;
      let pageH;
      if (effLandscape) {
        pageW = longMM;
        pageH = (pageW - margin * 2) * (eh / ew) + margin + footerH;
      } else {
        pageH = longMM;
        pageW = (pageH - margin - footerH) * (ew / eh) + margin * 2;
      }

      const doc = new jsPDF({
        orientation: effLandscape ? 'landscape' : 'portrait',
        unit: 'mm',
        format: [pageW, pageH],
      });
      pageW = doc.internal.pageSize.getWidth();
      pageH = doc.internal.pageSize.getHeight();
      const ratio = Math.min((pageW - margin * 2) / ew, (pageH - margin - footerH) / eh);
      const imgW = ew * ratio;
      const imgH = eh * ratio;
      const imgX = (pageW - imgW) / 2;
      const imgY = margin;

      doc.addImage(drawCanvas.toDataURL('image/png'), 'PNG', imgX, imgY, imgW, imgH, undefined, 'FAST');
      doc.save('vanshavali.pdf');
    } else {
      await new Promise((resolve) => {
        canvas.toBlob((blob) => {
          if (!blob) { resolve(); return; }
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = 'vanshavali.png';
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          setTimeout(() => { URL.revokeObjectURL(a.href); resolve(); }, 1000);
        }, 'image/png');
      });
    }
  } catch (err) {
    console.error('Export failed:', err);
    alert('Export failed: ' + (err && err.message ? err.message : 'Unknown error'));
  }
}

window.doExport = doExport;
