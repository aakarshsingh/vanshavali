// Self-hosted SVG icon registry (Lucide geometry, ISC license).
// Replaces the external CDN script with local static SVG definitions built
// via createElementNS so no external script or inline HTML is required.
(function (global) {
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const ICONS = {
    languages: [
      ['path', { d: 'm5 8 6 6' }],
      ['path', { d: 'm4 14 6-6 2-3' }],
      ['path', { d: 'M2 5h12' }],
      ['path', { d: 'M7 2h1' }],
      ['path', { d: 'm22 22-5-10-5 10' }],
      ['path', { d: 'M14 18h6' }],
    ],
    'help-circle': [
      ['circle', { cx: '12', cy: '12', r: '10' }],
      ['path', { d: 'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3' }],
      ['path', { d: 'M12 17h.01' }],
    ],
    history: [
      ['path', { d: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8' }],
      ['path', { d: 'M3 3v5h5' }],
      ['path', { d: 'M12 7v5l4 2' }],
    ],
    lock: [
      ['rect', { width: '18', height: '11', x: '3', y: '11', rx: '2', ry: '2' }],
      ['path', { d: 'M7 11V7a5 5 0 0 1 10 0v4' }],
    ],
    'lock-open': [
      ['rect', { width: '18', height: '11', x: '3', y: '11', rx: '2', ry: '2' }],
      ['path', { d: 'M7 11V7a5 5 0 0 1 9.9-1' }],
    ],
    search: [
      ['circle', { cx: '11', cy: '11', r: '8' }],
      ['path', { d: 'm21 21-4.3-4.3' }],
    ],
    'zoom-in': [
      ['circle', { cx: '11', cy: '11', r: '8' }],
      ['line', { x1: '21', x2: '16.65', y1: '21', y2: '16.65' }],
      ['line', { x1: '11', x2: '11', y1: '8', y2: '14' }],
      ['line', { x1: '8', x2: '14', y1: '11', y2: '11' }],
    ],
    'zoom-out': [
      ['circle', { cx: '11', cy: '11', r: '8' }],
      ['line', { x1: '21', x2: '16.65', y1: '21', y2: '16.65' }],
      ['line', { x1: '8', x2: '14', y1: '11', y2: '11' }],
    ],
    'maximize-2': [
      ['polyline', { points: '15 3 21 3 21 9' }],
      ['polyline', { points: '9 21 3 21 3 15' }],
      ['line', { x1: '21', x2: '14', y1: '3', y2: '10' }],
      ['line', { x1: '3', x2: '10', y1: '21', y2: '14' }],
    ],
    map: [
      ['polygon', { points: '3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21' }],
      ['line', { x1: '9', x2: '9', y1: '3', y2: '18' }],
      ['line', { x1: '15', x2: '15', y1: '6', y2: '21' }],
    ],
    'user-plus': [
      ['path', { d: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' }],
      ['circle', { cx: '9', cy: '7', r: '4' }],
      ['line', { x1: '19', x2: '19', y1: '8', y2: '14' }],
      ['line', { x1: '22', x2: '16', y1: '11', y2: '11' }],
    ],
    download: [
      ['path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }],
      ['polyline', { points: '7 10 12 15 17 10' }],
      ['line', { x1: '12', x2: '12', y1: '15', y2: '3' }],
    ],
    x: [
      ['path', { d: 'M18 6 6 18' }],
      ['path', { d: 'm6 6 12 12' }],
    ],
    check: [
      ['path', { d: 'M20 6 9 17l-5-5' }],
    ],
    'git-branch': [
      ['line', { x1: '6', x2: '6', y1: '3', y2: '15' }],
      ['circle', { cx: '18', cy: '6', r: '3' }],
      ['circle', { cx: '6', cy: '18', r: '3' }],
      ['path', { d: 'M18 9a9 9 0 0 1-9 9' }],
    ],
    'trash-2': [
      ['path', { d: 'M3 6h18' }],
      ['path', { d: 'M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6' }],
      ['path', { d: 'M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2' }],
      ['line', { x1: '10', x2: '10', y1: '11', y2: '17' }],
      ['line', { x1: '14', x2: '14', y1: '11', y2: '17' }],
    ],
    pencil: [
      ['path', { d: 'M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z' }],
      ['path', { d: 'm15 5 4 4' }],
    ],
    'more-vertical': [
      ['circle', { cx: '12', cy: '5', r: '1' }],
      ['circle', { cx: '12', cy: '12', r: '1' }],
      ['circle', { cx: '12', cy: '19', r: '1' }],
    ],
  };

  function buildIconSvg(name, extraClass) {
    const shapes = ICONS[name];
    if (!shapes) return null;
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('xmlns', SVG_NS);
    svg.setAttribute('width', '24');
    svg.setAttribute('height', '24');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    if (extraClass) svg.setAttribute('class', extraClass);
    for (const [tag, attrs] of shapes) {
      const child = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) child.setAttribute(k, v);
      svg.appendChild(child);
    }
    return svg;
  }

  function createIcons(root) {
    if (typeof document === 'undefined') return;
    const scope = root && root.querySelectorAll ? root : document;
    scope.querySelectorAll('i[data-lucide]').forEach((placeholder) => {
      const name = placeholder.getAttribute('data-lucide');
      const cls = placeholder.getAttribute('class') || '';
      const svg = buildIconSvg(name, cls);
      if (svg && placeholder.parentNode) {
        placeholder.parentNode.replaceChild(svg, placeholder);
      }
    });
  }

  global.lucide = { createIcons, buildIconSvg };
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => createIcons());
    } else {
      createIcons();
    }
  }
})(typeof window !== 'undefined' ? window : this);
