/* Tajé Thomas AI Portfolio: the owner key for owner-only views (owner panel, lead board).
   When ADMIN_KEY is set on the server, those API calls need the key in an X-Owner-Key header.
   The owner types it once into a small form on the page; it is kept in sessionStorage for this
   tab only (gone when the tab closes) and never put in the address bar, so it stays out of
   browser history, server logs and Referer headers.
   An old bookmarked link with ?key=... still lets the owner in: the key is saved for this tab and
   taken out of the address bar straight away.
   Load it before the page's own script:  <script src="owner-key.js"></script>
   Then:  fetch('/api/owner', { headers: ownerKey.headers() })
          ownerKey.showForm(element, wasWrong, reload)   // after a 401 */
(function () {
  'use strict';
  var STORE = 'aip-owner-key';

  function get() {
    try {
      return sessionStorage.getItem(STORE) || '';
    } catch (e) {
      return '';
    }
  }

  /** @param {string} key */
  function set(key) {
    try {
      if (key) sessionStorage.setItem(STORE, key);
      else sessionStorage.removeItem(STORE);
    } catch (e) {
      /* storage blocked: the key just isn't remembered */
    }
  }

  var params = new URLSearchParams(location.search);
  if (params.has('key')) {
    set(params.get('key') || '');
    params.delete('key');
    var rest = params.toString();
    history.replaceState(history.state, '', location.pathname + (rest ? '?' + rest : '') + location.hash);
  }

  /**
   * Request headers with the owner key added (when one is saved).
   * @param {Record<string, string>} [extra]
   * @returns {Record<string, string>}
   */
  function headers(extra) {
    var out = Object.assign({}, extra || {});
    var key = get();
    if (key) out['X-Owner-Key'] = key;
    return out;
  }

  /**
   * Shows the "enter the owner key" form inside `el` (once; a form already there is left alone so
   * a refresh doesn't wipe what the owner is typing). Calls onUnlock() after the key is saved.
   * @param {HTMLElement} el
   * @param {boolean} wrong  true when a saved key was just refused
   * @param {() => void} onUnlock
   */
  function showForm(el, wrong, onUnlock) {
    if (!el || el.querySelector('.owner-key-form')) return;
    if (wrong) set('');
    var form = document.createElement('form');
    form.className = 'owner-key-form';
    var note = document.createElement('p');
    note.className = 'muted';
    note.textContent = wrong
      ? 'That owner key did not work. Try again.'
      : 'This view is locked. Enter the owner key (ADMIN_KEY) to see it.';
    var field = document.createElement('div');
    field.className = 'field';
    var label = document.createElement('label');
    label.textContent = 'Owner key';
    var input = document.createElement('input');
    input.type = 'password';
    input.required = true;
    input.autocomplete = 'current-password';
    input.id = 'owner-key-' + Math.random().toString(36).slice(2, 8);
    label.htmlFor = input.id;
    field.appendChild(label);
    field.appendChild(input);
    var button = document.createElement('button');
    button.className = 'btn small';
    button.type = 'submit';
    button.textContent = 'Unlock';
    form.appendChild(note);
    form.appendChild(field);
    form.appendChild(button);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var key = input.value.trim();
      if (!key) return;
      set(key);
      form.remove();
      onUnlock();
    });
    el.innerHTML = '';
    el.appendChild(form);
  }

  window.ownerKey = { get: get, set: set, headers: headers, showForm: showForm };
})();
