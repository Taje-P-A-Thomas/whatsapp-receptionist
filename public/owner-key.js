/* Tajé Thomas AI Portfolio: getting into owner-only views (owner panel, lead board, call notes).
   The main way in is signing in (public/account.js): the owner's account, a member's own workspace,
   or the shared demo account (look only). When the server answers 401, showForm() puts a small
   sign-in card in the view, with the older owner key (ADMIN_KEY) still offered underneath.
   The owner key, when used, goes in an X-Owner-Key header. It is kept in sessionStorage for this
   tab only (gone when the tab closes) and never put in the address bar, so it stays out of
   browser history, server logs and Referer headers.
   An old bookmarked link with ?key=... still lets the owner in: the key is saved for this tab and
   taken out of the address bar straight away.
   Load it before the page's own script:  <script src="owner-key.js"></script>
   Then:  fetch('/api/owner', { headers: ownerKey.headers() })
          ownerKey.showForm(element, wasWrong, reload)   // after a 401
          ownerKey.note(element, data.access)            // "look only" note for the demo account */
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
   * The owner key form (for an ADMIN_KEY set on the server). Calls onUnlock() after the key is saved.
   * @param {boolean} wrong  true when a saved key was just refused
   * @param {() => void} onUnlock
   */
  function keyForm(wrong, onUnlock) {
    var form = document.createElement('form');
    form.className = 'owner-key-form';
    var note = document.createElement('p');
    note.className = 'muted';
    note.textContent = wrong ? 'That owner key did not work. Try again.' : 'Enter the owner key (ADMIN_KEY).';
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
    button.className = 'btn small secondary';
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
      onUnlock();
    });
    return form;
  }

  /**
   * Shows the sign-in card inside `el` (once; a card already there is left alone so a refresh
   * doesn't wipe what the owner is typing). Calls onUnlock() after an owner key is saved.
   * @param {HTMLElement} el
   * @param {boolean} wrong  true when a saved key was just refused
   * @param {() => void} onUnlock
   */
  function showForm(el, wrong, onUnlock) {
    if (!el || el.querySelector('.owner-gate')) return;
    if (wrong) set('');
    var acct = window.aipAccount;
    var gate = document.createElement('div');
    gate.className = 'owner-gate';
    gate.innerHTML =
      '<p><strong>The owner view needs a sign-in.</strong> Try the demo account to look around in one tap, or sign in to see the owner view of your own workspace.</p>' +
      '<div class="owner-gate-actions"><button class="btn small" type="button" data-demo>Try the demo account</button>' +
      '<button class="btn small secondary" type="button" data-signin>Sign in or create an account</button></div>' +
      '<p class="acct-error" role="alert" hidden></p>' +
      '<details><summary>Have an owner key?</summary></details>';
    var details = /** @type {HTMLElement} */ (gate.querySelector('details'));
    details.appendChild(keyForm(wrong, onUnlock));
    if (wrong) details.setAttribute('open', '');
    var demoBtn = /** @type {HTMLButtonElement} */ (gate.querySelector('[data-demo]'));
    var signBtn = /** @type {HTMLButtonElement} */ (gate.querySelector('[data-signin]'));
    if (!acct) {
      demoBtn.hidden = true;
      signBtn.hidden = true;
      details.setAttribute('open', '');
    }
    demoBtn.addEventListener('click', function () {
      if (!acct) return;
      demoBtn.disabled = true;
      demoBtn.textContent = 'Opening the demo account…';
      acct.demo().catch(function (/** @type {Error} */ e) {
        demoBtn.disabled = false;
        demoBtn.textContent = 'Try the demo account';
        var err = /** @type {HTMLElement} */ (gate.querySelector('.acct-error'));
        err.textContent = e.message;
        err.hidden = false;
      });
    });
    signBtn.addEventListener('click', function () {
      if (acct) acct.open('Sign in to see the owner view.');
    });
    el.innerHTML = '';
    el.appendChild(gate);
  }

  /**
   * A one-line note above an owner view saying whose data it shows (from the API's "access" field).
   * @param {HTMLElement | null} el  where to put it (the note goes first inside it)
   * @param {string | undefined} access  "owner", "member" or "demo"
   */
  function note(el, access) {
    if (!el) return;
    var old = el.querySelector(':scope > .owner-note');
    if (old) old.remove();
    if (!access) return;
    var text =
      access === 'demo'
        ? 'Demo account: you can look around the owner view of the live demo, but not change it.'
        : access === 'member'
          ? 'Your workspace: this owner view shows only what you created while signed in.'
          : 'Owner: you see and manage the live demo data.';
    var p = document.createElement('p');
    p.className = 'owner-note ' + access;
    p.setAttribute('role', 'note');
    p.textContent = text;
    el.insertBefore(p, el.firstChild);
  }

  window.ownerKey = { get: get, set: set, headers: headers, showForm: showForm, note: note };
})();
