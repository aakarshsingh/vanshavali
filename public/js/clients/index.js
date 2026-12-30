// Village client factory: selects LocalMockClient on /mock & /mock/admin and
// HttpVillageClient(slug) on all real village routes.

import { HttpVillageClient, generateClientToken } from './http-village-client.js';
import { LocalMockClient, MOCK_STATE_KEY } from './local-mock-client.js';

export function detectVillageSlug(pathname) {
  const raw = pathname !== undefined
    ? pathname
    : (typeof window !== 'undefined' ? window.location.pathname : '/mock');
  const segments = String(raw || '').split('/').filter(Boolean);
  if (segments.length === 0) return 'mock';
  const first = segments[0].toLowerCase();
  if (first === 'mock') return 'mock';
  return first;
}

export function isMockSlug(slug) {
  return String(slug || '').toLowerCase() === 'mock';
}

export function getStorageKeys(slug) {
  const clean = String(slug || 'mock').toLowerCase();
  return {
    tokenKey: `vanshavali:${clean}:client_token`,
    overlayKey: `vanshavali:${clean}:overlay`,
    mockStateKey: MOCK_STATE_KEY,
  };
}

export function createVillageClient(options = {}) {
  const slug = (options.slug || detectVillageSlug(options.pathname)).toLowerCase();
  if (isMockSlug(slug)) {
    return new LocalMockClient(options);
  }
  return new HttpVillageClient(slug, options);
}

export { HttpVillageClient, LocalMockClient, generateClientToken, MOCK_STATE_KEY };
