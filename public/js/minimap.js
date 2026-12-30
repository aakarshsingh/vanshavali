// minimap.js — toggleable overview of the whole tree with a draggable viewport
// rectangle. Uses scroll fractions (scrollLeft/scrollWidth) so it stays correct
// regardless of the canvas zoom transform. Defaults OFF on mobile (< 768px).

const MM_MAX_W = 220;
const MM_MAX_H = 170;
const MM_MOBILE_BREAKPOINT = 768;

let _mmVisible = false;

function _els() {
  return {
    wrap: document.getElementById('minimap'),
    holder: document.getElementById('minimap-holder'),
    rect: document.getElementById('minimap-rect'),
    viewport: document.getElementById('tree-viewport'),
    svg: document.getElementById('tree-svg'),
    toggle: document.getElementById('btn-minimap'),
    moreToggle: document.getElementById('more-minimap'),
  };
}

// Rebuild the thumbnail from the current tree SVG. Cheap enough at this app's scale.
function updateMinimap() {
  const e = _els();
  if (!e.wrap || e.wrap.hidden || !e.svg || !e.holder) return;

  const naturalW = parseFloat(e.svg.getAttribute('width')) || 1;
  const naturalH = parseFloat(e.svg.getAttribute('height')) || 1;
  const ratio = Math.min(MM_MAX_W / naturalW, MM_MAX_H / naturalH);
  const w = Math.max(40, Math.round(naturalW * ratio));
  const h = Math.max(30, Math.round(naturalH * ratio));

  e.holder.style.width = w + 'px';
  e.holder.style.height = h + 'px';

  const clone = e.svg.cloneNode(true);
  clone.style.transform = '';
  clone.style.width = '100%';
  clone.style.height = '100%';
  clone.removeAttribute('width');
  clone.removeAttribute('height');
  clone.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  const hint = clone.querySelector('#empty-hint');
  if (hint) hint.remove();
  clone.querySelectorAll('.affordance, .collapse-toggle').forEach((el) => el.remove());

  e.holder.textContent = '';
  e.holder.appendChild(clone);

  updateMinimapRect();
}

// Position the viewport rectangle from scroll fractions.
function updateMinimapRect() {
  const e = _els();
  if (!e.wrap || e.wrap.hidden || !e.rect || !e.viewport || !e.holder) return;

  const sw = e.viewport.scrollWidth || 1;
  const sh = e.viewport.scrollHeight || 1;
  const mw = e.holder.clientWidth;
  const mh = e.holder.clientHeight;

  const left = (e.viewport.scrollLeft / sw) * mw;
  const top = (e.viewport.scrollTop / sh) * mh;
  const width = Math.min(mw, (e.viewport.clientWidth / sw) * mw);
  const height = Math.min(mh, (e.viewport.clientHeight / sh) * mh);

  e.rect.style.left = left + 'px';
  e.rect.style.top = top + 'px';
  e.rect.style.width = width + 'px';
  e.rect.style.height = height + 'px';
}

// Center the main viewport on a clicked/dragged point in the minimap.
function _panToMinimapPoint(clientX, clientY) {
  const e = _els();
  if (!e.holder || !e.viewport) return;
  const box = e.holder.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const fx = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
  const fy = Math.min(1, Math.max(0, (clientY - box.top) / box.height));
  e.viewport.scrollLeft = fx * e.viewport.scrollWidth - e.viewport.clientWidth / 2;
  e.viewport.scrollTop = fy * e.viewport.scrollHeight - e.viewport.clientHeight / 2;
}

function _setMinimapVisible(visible) {
  const e = _els();
  if (!e.wrap) return;
  _mmVisible = Boolean(visible);
  e.wrap.hidden = !_mmVisible;
  if (e.toggle) e.toggle.setAttribute('aria-pressed', String(_mmVisible));
  if (e.moreToggle) e.moreToggle.setAttribute('aria-pressed', String(_mmVisible));
  if (_mmVisible) updateMinimap();
}

function initMinimap() {
  const e = _els();
  if (!e.wrap) return;

  e.toggle && e.toggle.addEventListener('click', () => _setMinimapVisible(!_mmVisible));

  // Default OFF on mobile (< 768px) to preserve canvas space; ON on desktop.
  const vw = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 1024;
  _setMinimapVisible(vw >= MM_MOBILE_BREAKPOINT);

  // Keep the rectangle synced with scrolling/zooming.
  e.viewport && e.viewport.addEventListener('scroll', updateMinimapRect, { passive: true });
  window.addEventListener('resize', () => { if (_mmVisible) updateMinimap(); });

  // Pointer Events click / drag on the minimap to pan (works on touch + mouse).
  let activePointerId = null;
  const down = (ev) => {
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    activePointerId = ev.pointerId != null ? ev.pointerId : 'mouse';
    _panToMinimapPoint(ev.clientX, ev.clientY);
    ev.preventDefault();
  };
  const move = (ev) => {
    const pid = ev.pointerId != null ? ev.pointerId : 'mouse';
    if (activePointerId === null || activePointerId !== pid) return;
    _panToMinimapPoint(ev.clientX, ev.clientY);
  };
  const up = (ev) => {
    const pid = ev.pointerId != null ? ev.pointerId : 'mouse';
    if (activePointerId === pid) activePointerId = null;
  };

  e.holder && e.holder.addEventListener('pointerdown', down);
  e.rect && e.rect.addEventListener('pointerdown', down);
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}

window.updateMinimap = updateMinimap;
window.updateMinimapRect = updateMinimapRect;
document.addEventListener('DOMContentLoaded', initMinimap);
