// English -> Hindi transliteration suggestion chips.
// In demo mode (/mock and /mock/admin), shows a clear message without making
// any network requests. Uses DOM builders (never innerHTML) for messages.

export const DEMO_UNAVAILABLE_MSG = 'Hindi suggestions unavailable in demo mode';
const _transCache = new Map();

function _getChipContainer(inputEl) {
  return inputEl ? inputEl.nextElementSibling : null;
}

function _clearChips(container) {
  if (container) container.textContent = '';
}

function _showMessage(container, msg) {
  if (!container) return;
  container.textContent = '';
  const span = document.createElement('span');
  span.className = 'chip-msg';
  span.textContent = msg;
  container.appendChild(span);
}

function _showSpinner(container) {
  if (!container) return;
  container.textContent = '';
  const span = document.createElement('span');
  span.className = 'chip-spinner';
  span.setAttribute('aria-label', 'Loading…');
  span.textContent = '⋯';
  container.appendChild(span);
}

function _setValue(outputEl, val) {
  outputEl.value = val;
  outputEl.dispatchEvent(new Event('input', { bubbles: true }));
}

function _renderChips(container, options, outputEl) {
  if (!container) return;
  container.textContent = '';
  options.forEach((opt) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip';
    btn.textContent = opt;
    btn.addEventListener('click', () => {
      _setValue(outputEl, opt);
    });
    container.appendChild(btn);
  });
}

function _applySuggestions(container, options, outputEl) {
  const current = (outputEl.value || '').trim();
  if (!current && options.length) _setValue(outputEl, options[0]);
  const after = (outputEl.value || '').trim();
  const chips = after ? options.filter((o) => o !== after) : options;
  _renderChips(container, chips, outputEl);
}

function _resolveMockMode(opts) {
  if (opts && opts.isMock === true) return true;
  if (opts && opts.client && opts.client.isMock === true) return true;
  if (typeof window !== 'undefined') {
    if (window.api && window.api.isMock === true) return true;
    if (window.adminApi && window.adminApi.isMock === true) return true;
  }
  return false;
}

export function attachTransliterate(inputEl, outputEl, opts = {}) {
  if (!inputEl || !outputEl) return;
  const container = opts.container || _getChipContainer(inputEl);
  const isMock = _resolveMockMode(opts);
  const translit = opts.translit
    || (opts.client && ((t) => opts.client.transliterate(t)))
    || (typeof window !== 'undefined' && window.api && ((t) => window.api.transliterate(t)))
    || null;
  let debounceTimer = null;

  if (isMock) {
    _showMessage(container, DEMO_UNAVAILABLE_MSG);
  }

  inputEl.addEventListener('keyup', () => {
    const text = inputEl.value.trim();
    clearTimeout(debounceTimer);

    if (isMock) {
      _showMessage(container, DEMO_UNAVAILABLE_MSG);
      return;
    }

    _clearChips(container);
    if (!text) return;
    if (!translit) {
      _showMessage(container, 'Suggestions unavailable — type Hindi directly');
      return;
    }

    debounceTimer = setTimeout(() => {
      if (_transCache.has(text)) {
        _applySuggestions(container, _transCache.get(text), outputEl);
        return;
      }

      _showSpinner(container);
      translit(text).then((data) => {
        if (data && data.demoUnavailable) {
          _showMessage(container, DEMO_UNAVAILABLE_MSG);
          return;
        }
        const options = (data && data.options) ? data.options : [];
        if (options.length === 0) {
          _showMessage(container, 'No suggestions — type Hindi directly');
        } else {
          _transCache.set(text, options);
          _applySuggestions(container, options, outputEl);
        }
      }).catch(() => {
        _showMessage(container, 'Suggestions unavailable — type Hindi directly');
      });
    }, 600);
  });

  inputEl.addEventListener('blur', () => {
    if (isMock) {
      _showMessage(container, DEMO_UNAVAILABLE_MSG);
    } else if (!inputEl.value.trim()) {
      _clearChips(container);
    }
  });
}

if (typeof window !== 'undefined') {
  window.attachTransliterate = attachTransliterate;
}
