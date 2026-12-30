let ctxNodeId = null;

function _isCtxPendingId(id) {
  return typeof id === 'string' && id.startsWith('pending-');
}

function _ctxToast(msg) {
  if (window.overlay && typeof window.overlay.toast === 'function') {
    window.overlay.toast(msg);
  }
}

function showCtxMenu(e, nodeId) {
  const menu = document.getElementById('ctx-menu');
  if (!menu) return;
  ctxNodeId = nodeId;
  menu.hidden = false;
  menu.removeAttribute('hidden');
  menu.style.display = 'block';

  const pad = 8;
  const vw = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 1024;
  const vh = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 768;
  const rect = typeof menu.getBoundingClientRect === 'function' ? menu.getBoundingClientRect() : {};
  const w = menu.offsetWidth || rect.width || 160;
  const h = menu.offsetHeight || rect.height || 120;
  const left = Math.max(pad, Math.min(e.clientX, vw - w - pad));
  const top = Math.max(pad, Math.min(e.clientY, vh - h - pad));

  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

function hideCtxMenu() {
  const menu = document.getElementById('ctx-menu');
  if (!menu) return;
  menu.style.display = 'none';
  ctxNodeId = null;
}

async function ctxDeletePerson(nodeId) {
  if (!nodeId) return;
  if (_isCtxPendingId(nodeId)) {
    _ctxToast('This person is waiting for admin approval and cannot be deleted yet.');
    return;
  }
  const mod = window.__moderation || {};
  const msg = (mod.enabled && !mod.admin)
    ? 'Submit a request to delete this person for admin approval?'
    : 'Delete this person? This cannot be undone.';
  if (!confirm(msg)) return;
  try {
    const result = await mutate.deletePerson(nodeId);
    if (!result.pending && !result.noop) {
      setState({ persons: result.persons, relationships: result.relationships });
    }
  } catch (err) {
    alert('Delete failed: ' + (err.message || 'Unknown error'));
  }
}

function initCtxMenu() {
  const menu = document.getElementById('ctx-menu');
  if (!menu) return;

  const btnAddChild = document.getElementById('ctx-add-child');
  const btnEdit = document.getElementById('ctx-edit');
  const btnDelete = document.getElementById('ctx-delete');

  btnAddChild && btnAddChild.addEventListener('click', () => {
    const id = ctxNodeId;
    hideCtxMenu();
    if (_isCtxPendingId(id)) {
      _ctxToast('Wait for admin approval before adding children to this pending person.');
      return;
    }
    if (typeof openNew === 'function') openNew(id);
  });

  btnEdit && btnEdit.addEventListener('click', () => {
    const id = ctxNodeId;
    hideCtxMenu();
    if (typeof openEdit === 'function') openEdit(id);
  });

  btnDelete && btnDelete.addEventListener('click', () => {
    const id = ctxNodeId;
    hideCtxMenu();
    ctxDeletePerson(id);
  });

  document.addEventListener('click', (e) => {
    if (menu.style.display === 'block' && !menu.contains(e.target)) {
      hideCtxMenu();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideCtxMenu();
  });
}

window.showCtxMenu = showCtxMenu;
window.hideCtxMenu = hideCtxMenu;
document.addEventListener('DOMContentLoaded', initCtxMenu);
