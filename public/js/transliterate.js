// English -> Hindi transliteration suggestion chips.
// Uses the `input` event (respecting IME composition), debounces only when the
// trimmed value changes, preserves chips on Tab/arrow navigation, and guards
// against out-of-order async responses with a monotonic sequence ID.
// In demo mode (/mock and /mock/admin), shows a clear message without network calls.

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
  const debounceMs = typeof opts.debounceMs === 'number' ? opts.debounceMs : 600;
  const translit = opts.translit
    || (opts.client && ((t) => opts.client.transliterate(t)))
    || (typeof window !== 'undefined' && window.api && ((t) => window.api.transliterate(t)))
    || null;

  let debounceTimer = null;
  let lastText = (inputEl.value || '').trim();
  let reqSeq = 0;
  let composing = false;

  if (isMock) {
    _showMessage(container, DEMO_UNAVAILABLE_MSG);
  }

  function handleChange() {
    const text = (inputEl.value || '').trim();
    if (isMock) {
      _showMessage(container, DEMO_UNAVAILABLE_MSG);
      return;
    }

    if (text === lastText) return;
    lastText = text;
    clearTimeout(debounceTimer);
    const seq = ++reqSeq;

    if (!text) {
      _clearChips(container);
      return;
    }
    if (!translit) {
      _showMessage(container, 'Suggestions unavailable — type Hindi directly');
      return;
    }

    debounceTimer = setTimeout(() => {
      if (seq !== reqSeq || (inputEl.value || '').trim() !== text) return;
      if (_transCache.has(text)) {
        _applySuggestions(container, _transCache.get(text), outputEl);
        return;
      }

      _showSpinner(container);
      Promise.resolve(translit(text)).then((data) => {
        if (seq !== reqSeq || (inputEl.value || '').trim() !== text) return;
        if (data && data.demoUnavailable) {
          _showMessage(container, DEMO_UNAVAILABLE_MSG);
          return;
        }
        const options = (data && Array.isArray(data.options)) ? data.options : [];
        if (options.length === 0) {
          _showMessage(container, 'No suggestions — type Hindi directly');
        } else {
          _transCache.set(text, options);
          _applySuggestions(container, options, outputEl);
        }
      }).catch(() => {
        if (seq !== reqSeq || (inputEl.value || '').trim() !== text) return;
        _showMessage(container, 'Suggestions unavailable — type Hindi directly');
      });
    }, debounceMs);
  }

  inputEl.addEventListener('compositionstart', () => { composing = true; });
  inputEl.addEventListener('compositionend', () => {
    composing = false;
    handleChange();
  });
  inputEl.addEventListener('input', (e) => {
    if (composing || (e && e.isComposing)) return;
    handleChange();
  });

  inputEl.addEventListener('blur', () => {
    if (isMock) {
      _showMessage(container, DEMO_UNAVAILABLE_MSG);
    } else if (!(inputEl.value || '').trim()) {
      clearTimeout(debounceTimer);
      lastText = '';
      reqSeq += 1;
      _clearChips(container);
    }
  });
}

if (typeof window !== 'undefined') {
  window.attachTransliterate = attachTransliterate;
}
