// ES-module village admin client adapter.
// Auto-selects LocalMockClient on /mock/admin (100% browser-only, zero /api/ calls)
// and HttpVillageClient(slug) on /:slug/admin.

import { createVillageClient, detectVillageSlug } from '../clients/index.js';
import { attachTransliterate } from '../transliterate.js';

const slug = detectVillageSlug();
const client = createVillageClient({ slug, mode: 'admin' });

// Expose synchronously for admin-app.js (loaded via <script defer>) until Phase D2.
if (typeof window !== 'undefined') {
  window.adminApi = client;
  window.attachTransliterate = (inputEl, outputEl, opts = {}) =>
    attachTransliterate(inputEl, outputEl, { ...opts, isMock: client.isMock, client });
}

function mountDemoAdminBanner() {
  if (!client.isMock || typeof document === 'undefined') return;
  const banner = document.getElementById('demo-banner');
  if (!banner) return;

  banner.textContent = '';
  const text = document.createElement('span');
  text.className = 'demo-banner-text';
  text.textContent = 'Demo mode · changes stay in your browser';

  const actions = document.createElement('div');
  actions.className = 'demo-banner-actions';

  const treeLink = document.createElement('a');
  treeLink.href = '/mock';
  treeLink.className = 'demo-banner-link';
  treeLink.textContent = '← Back to Demo Tree';

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.id = 'btn-reset-demo';
  resetBtn.className = 'demo-banner-btn';
  resetBtn.textContent = 'Reset Demo';
  resetBtn.addEventListener('click', async () => {
    resetBtn.disabled = true;
    try {
      await client.resetDemo();
      window.location.reload();
    } finally {
      resetBtn.disabled = false;
    }
  });

  actions.append(treeLink, resetBtn);
  banner.append(text, actions);
  banner.hidden = false;
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountDemoAdminBanner);
  } else {
    mountDemoAdminBanner();
  }
}

export { client as adminClient, slug };
