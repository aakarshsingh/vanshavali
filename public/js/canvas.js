const SCALE_MIN = 0.3;
const SCALE_MAX = 2.0;
const SCALE_STEP = 0.15;
const DESKTOP_DEFAULT_ZOOM = 1.4;
const MOBILE_BREAKPOINT = 768;
const DRAG_THRESHOLD = 6;

let scale = 1.0;

function clampScale(value) {
  return Math.min(SCALE_MAX, Math.max(SCALE_MIN, value));
}

function applyScale(viewport, svg) {
  // Size the SVG element itself (its viewBox scales to fit) rather than using a
  // CSS transform — a transform does NOT grow the scroll area, which clipped the
  // content when zoomed in. Sizing the element keeps the scroll area correct.
  const naturalW = parseFloat(svg.getAttribute('width')) || 2000;
  const naturalH = parseFloat(svg.getAttribute('height')) || 1500;
  svg.style.transform = '';
  svg.style.transformOrigin = '0 0';
  svg.style.width = (naturalW * scale) + 'px';
  svg.style.height = (naturalH * scale) + 'px';
  viewport.style.overflow = 'auto';
  window.__canvasScale = scale;
  if (typeof window.updateMinimapRect === 'function') window.updateMinimapRect();
}

function zoomBy(delta, viewport, svg) {
  scale = clampScale(scale + delta);
  applyScale(viewport, svg);
}

function fitToViewport(viewport, svg) {
  const naturalW = parseFloat(svg.getAttribute('width')) || 2000;
  const naturalH = parseFloat(svg.getAttribute('height')) || 1500;
  const vpW = viewport.clientWidth;
  const vpH = viewport.clientHeight;
  if (naturalW === 0 || naturalH === 0) return;
  scale = clampScale(Math.min(vpW / naturalW, vpH / naturalH));
  applyScale(viewport, svg);
  viewport.scrollLeft = 0;
  viewport.scrollTop = 0;
}

function getNodeBounds(node) {
  if (!node) return null;
  const coupleBg = node.querySelector && node.querySelector('rect.couple-bg');
  if (coupleBg) {
    return {
      x: parseFloat(coupleBg.getAttribute('x')) || 0,
      y: parseFloat(coupleBg.getAttribute('y')) || 0,
      width: parseFloat(coupleBg.getAttribute('width')) || 0,
      height: parseFloat(coupleBg.getAttribute('height')) || 0,
    };
  }
  const rects = node.querySelectorAll ? node.querySelectorAll('rect') : [];
  if (!rects.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    const x = parseFloat(r.getAttribute('x')) || 0;
    const y = parseFloat(r.getAttribute('y')) || 0;
    const w = parseFloat(r.getAttribute('width')) || 0;
    const h = parseFloat(r.getAttribute('height')) || 0;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x + w > maxX) maxX = x + w;
    if (y + h > maxY) maxY = y + h;
  }
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

function fitInitialView(focalNode) {
  const viewport = document.getElementById('tree-viewport');
  const svg = document.getElementById('tree-svg');
  if (!viewport || !svg) return;

  const vpW = viewport.clientWidth || window.innerWidth || 1024;
  const vpH = viewport.clientHeight || window.innerHeight || 768;
  const bounds = getNodeBounds(focalNode);
  const isMobile = vpW < MOBILE_BREAKPOINT;

  if (!bounds) {
    scale = isMobile ? 0.85 : DESKTOP_DEFAULT_ZOOM;
    applyScale(viewport, svg);
    viewport.scrollLeft = Math.max(0, (viewport.scrollWidth - vpW) / 2);
    viewport.scrollTop = 0;
    return;
  }

  if (isMobile) {
    // Fit the focal couple cleanly within narrow viewports with horizontal margin.
    const margin = 28;
    const target = (vpW - margin) / Math.max(1, bounds.width);
    scale = clampScale(Math.min(1.05, Math.max(0.5, target)));
    applyScale(viewport, svg);
    viewport.scrollLeft = Math.max(0, (bounds.x + bounds.width / 2) * scale - vpW / 2);
    viewport.scrollTop = Math.max(0, bounds.y * scale - Math.min(120, vpH * 0.22));
    return;
  }

  scale = DESKTOP_DEFAULT_ZOOM;
  applyScale(viewport, svg);
  viewport.scrollLeft = Math.max(0, (bounds.x + bounds.width / 2) * scale - vpW / 2);
  viewport.scrollTop = Math.max(0, (bounds.y + bounds.height / 2) * scale - vpH / 2);
}

function isNodeTarget(el) {
  return Boolean(el && el.closest && el.closest('.node') !== null);
}

function isControlTarget(el) {
  return Boolean(el && el.closest && el.closest('.collapse-toggle, .affordance') !== null);
}

function setScale(value) {
  scale = clampScale(value);
  const viewport = document.getElementById('tree-viewport');
  const svg = document.getElementById('tree-svg');
  if (viewport && svg) applyScale(viewport, svg);
}

function reapplyScale() {
  const viewport = document.getElementById('tree-viewport');
  const svg = document.getElementById('tree-svg');
  if (viewport && svg) applyScale(viewport, svg);
}

function scrollNodeIntoView(node, smooth) {
  const viewport = document.getElementById('tree-viewport');
  if (!viewport || !node) return;
  const bounds = getNodeBounds(node);
  if (!bounds) return;
  const left = Math.max(0, (bounds.x + bounds.width / 2) * scale - viewport.clientWidth / 2);
  const top = Math.max(0, (bounds.y + bounds.height / 2) * scale - viewport.clientHeight / 2);
  if (smooth && typeof viewport.scrollTo === 'function') viewport.scrollTo({ left, top, behavior: 'smooth' });
  else { viewport.scrollLeft = left; viewport.scrollTop = top; }
}

window.__setScale = setScale;
window.__reapplyScale = reapplyScale;
window.__fitInitialView = fitInitialView;
window.__getNodeBounds = getNodeBounds;
window.__scrollNodeIntoView = scrollNodeIntoView;

function initCanvas() {
  const viewport = document.getElementById('tree-viewport');
  const svg = document.getElementById('tree-svg');
  if (!viewport || !svg) return;

  applyScale(viewport, svg);

  const btnIn = document.getElementById('btn-zoom-in');
  const btnOut = document.getElementById('btn-zoom-out');
  const btnFit = document.getElementById('btn-fit');

  btnIn && btnIn.addEventListener('click', () => zoomBy(SCALE_STEP, viewport, svg));
  btnOut && btnOut.addEventListener('click', () => zoomBy(-SCALE_STEP, viewport, svg));
  btnFit && btnFit.addEventListener('click', () => fitToViewport(viewport, svg));

  // Ctrl+wheel zooms; plain wheel scrolls natively
  viewport.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? SCALE_STEP : -SCALE_STEP;
    zoomBy(delta, viewport, svg);
  }, { passive: false });

  // Pointer Events: single-pointer pan + two-finger pinch-to-zoom
  const activePointers = new Map();
  let drag = null;
  let pinch = null;
  let suppressNextClick = false;

  const startPinch = () => {
    const pts = Array.from(activePointers.values());
    if (pts.length < 2) return;
    const [p1, p2] = pts;
    const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const vpRect = typeof viewport.getBoundingClientRect === 'function'
      ? viewport.getBoundingClientRect()
      : { left: 0, top: 0 };
    const midX = (p1.x + p2.x) / 2 - vpRect.left;
    const midY = (p1.y + p2.y) / 2 - vpRect.top;
    pinch = {
      dist: Math.max(1, dist),
      scale,
      contentX: (viewport.scrollLeft + midX) / scale,
      contentY: (viewport.scrollTop + midY) / scale,
    };
    drag = null;
    viewport.classList.remove('panning');
  };

  svg.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (isControlTarget(e.target)) return;

    const onNode = isNodeTarget(e.target);
    if (e.pointerType === 'mouse' && onNode) return;

    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size === 2) {
      startPinch();
      return;
    }

    if (activePointers.size === 1) {
      drag = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        scrollLeft: viewport.scrollLeft,
        scrollTop: viewport.scrollTop,
        moved: false,
        onNode,
      };
      if (!onNode) {
        viewport.classList.add('panning');
        e.preventDefault();
      }
    }
  });

  window.addEventListener('pointermove', (e) => {
    if (!activePointers.has(e.pointerId)) return;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size >= 2 && pinch) {
      const [p1, p2] = Array.from(activePointers.values());
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      if (dist > 4) {
        scale = clampScale(pinch.scale * (dist / pinch.dist));
        applyScale(viewport, svg);
        const vpRect = typeof viewport.getBoundingClientRect === 'function'
          ? viewport.getBoundingClientRect()
          : { left: 0, top: 0 };
        const midX = (p1.x + p2.x) / 2 - vpRect.left;
        const midY = (p1.y + p2.y) / 2 - vpRect.top;
        viewport.scrollLeft = Math.max(0, pinch.contentX * scale - midX);
        viewport.scrollTop = Math.max(0, pinch.contentY * scale - midY);
        suppressNextClick = true;
      }
      return;
    }

    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) >= DRAG_THRESHOLD) {
      drag.moved = true;
      viewport.classList.add('panning');
      if (drag.onNode) suppressNextClick = true;
    }
    if (drag.moved || !drag.onNode) {
      viewport.scrollLeft = drag.scrollLeft - dx;
      viewport.scrollTop = drag.scrollTop - dy;
    }
  });

  const endPointer = (e) => {
    if (!activePointers.has(e.pointerId)) return;
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) pinch = null;
    if (drag && drag.pointerId === e.pointerId) {
      drag = null;
      viewport.classList.remove('panning');
    }
    if (activePointers.size === 0 && suppressNextClick) {
      setTimeout(() => { suppressNextClick = false; }, 0);
    }
  };

  window.addEventListener('pointerup', endPointer);
  window.addEventListener('pointercancel', endPointer);

  svg.addEventListener('click', (e) => {
    if (!suppressNextClick) return;
    suppressNextClick = false;
    e.stopPropagation();
    e.preventDefault();
  }, true);
}

window.initCanvas = initCanvas;
document.addEventListener('DOMContentLoaded', initCanvas);
