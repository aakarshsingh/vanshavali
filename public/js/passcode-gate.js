// View & Edit passcode unlock UI.
// Uses DOM builders (createElement + textContent) exclusively — zero innerHTML.

function buildErrorEl() {
  const el = document.createElement('div');
  el.className = 'form-error passcode-error';
  el.hidden = true;
  return el;
}

// Full-page view gate shown when a village requires a passcode to view.
// Displays only the generic label ("Protected Vanshavali") without leaking
// village title or tree data.
export function showViewGate({ label = 'Protected Vanshavali', onUnlock, rootEl } = {}) {
  const host = rootEl || (typeof document !== 'undefined' ? document.getElementById('passcode-gate') : null);
  if (!host) return;
  host.textContent = '';

  const card = document.createElement('div');
  card.className = 'passcode-card';

  const heading = document.createElement('h1');
  heading.textContent = label;

  const copy = document.createElement('p');
  copy.className = 'passcode-copy';
  copy.textContent = 'Enter the village passcode to view this Vanshavali.';

  const form = document.createElement('form');
  form.className = 'passcode-form';
  form.noValidate = true;

  const input = document.createElement('input');
  input.type = 'password';
  input.className = 'passcode-input';
  input.placeholder = 'Passcode';
  input.autocomplete = 'off';
  input.setAttribute('aria-label', 'Village passcode');

  const btn = document.createElement('button');
  btn.type = 'submit';
  btn.className = 'btn-primary';
  btn.textContent = 'Unlock';

  const errEl = buildErrorEl();

  form.append(input, btn, errEl);
  card.append(heading, copy, form);
  host.appendChild(card);
  host.hidden = false;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.hidden = true;
    const code = input.value;
    if (!code) {
      errEl.textContent = 'Please enter the passcode.';
      errEl.hidden = false;
      return;
    }
    btn.disabled = true;
    try {
      await onUnlock(code);
      hideViewGate(host);
    } catch (err) {
      errEl.textContent = (err && err.message) || 'Invalid passcode';
      errEl.hidden = false;
      input.select();
    } finally {
      btn.disabled = false;
    }
  });

  input.focus();
}

export function hideViewGate(rootEl) {
  const host = rootEl || (typeof document !== 'undefined' ? document.getElementById('passcode-gate') : null);
  if (!host) return;
  host.hidden = true;
  host.textContent = '';
}

// Modal dialog prompting for the village passcode before unlocking edit mode.
// Resolves true when unlocked, false if dismissed.
export function promptEditUnlock({ onUnlock, dialogEl } = {}) {
  const dialog = dialogEl || (typeof document !== 'undefined' ? document.getElementById('edit-unlock-dialog') : null);
  if (!dialog) return Promise.resolve(false);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      if (dialog.open) dialog.close();
      dialog.textContent = '';
      resolve(ok);
    };

    dialog.textContent = '';
    const form = document.createElement('form');
    form.className = 'passcode-form';
    form.noValidate = true;

    const heading = document.createElement('h3');
    heading.textContent = 'Unlock Editing';

    const copy = document.createElement('p');
    copy.className = 'passcode-copy';
    copy.textContent = 'Enter the village passcode to edit this family tree.';

    const input = document.createElement('input');
    input.type = 'password';
    input.className = 'passcode-input';
    input.placeholder = 'Passcode';
    input.autocomplete = 'off';
    input.setAttribute('aria-label', 'Village passcode');

    const errEl = buildErrorEl();

    const actions = document.createElement('div');
    actions.className = 'dialog-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn-secondary';
    cancelBtn.textContent = 'Cancel';

    const submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = 'btn-primary';
    submitBtn.textContent = 'Unlock';

    actions.append(cancelBtn, submitBtn);
    form.append(heading, copy, input, errEl, actions);
    dialog.appendChild(form);

    cancelBtn.addEventListener('click', () => finish(false));
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      finish(false);
    }, { once: true });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errEl.hidden = true;
      const code = input.value;
      if (!code) {
        errEl.textContent = 'Please enter the passcode.';
        errEl.hidden = false;
        return;
      }
      submitBtn.disabled = true;
      try {
        await onUnlock(code);
        finish(true);
      } catch (err) {
        errEl.textContent = (err && err.message) || 'Invalid passcode';
        errEl.hidden = false;
        input.select();
      } finally {
        submitBtn.disabled = false;
      }
    });

    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    input.focus();
  });
}
