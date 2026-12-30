/* Tajé Thomas AI Portfolio: accounts on every app page.
   Adds a "Sign in" button to the header with a small dialog: sign in, create an account, or try the
   shared demo account in one tap. A signed-in member's work in the app is saved to their account.
   The session token is kept in this browser (localStorage) and sent as "Authorization: Bearer ..."
   on the page's own API calls only (never to another site), so the app's scripts need no changes.
   The dialogs themselves are in public/account-dialogs.js. Load both after ui.js and before the
   page's own script:
     <script src="account.js"></script>
     <script src="account-dialogs.js"></script>
   data-mode="minimal" (the lead chatbot's fictional company site) sends the token but shows no button.
   Other scripts can use window.aipAccount: .account, .open(reason), .demo(), .signOut(). */
(function () {
  'use strict';
  var script = document.currentScript;
  var MINIMAL = script && script.dataset.mode === 'minimal';
  var STORE = 'aip-account';
  var NOTE = 'aip-account-note';

  /** @returns {string} */
  function readToken() {
    try {
      return localStorage.getItem(STORE) || '';
    } catch (e) {
      return '';
    }
  }
  /** @param {string} t */
  function writeToken(t) {
    try {
      if (t) localStorage.setItem(STORE, t);
      else localStorage.removeItem(STORE);
    } catch (e) {
      /* storage blocked: signed in for this page only */
    }
  }
  var token = readToken();
  /** @type {AipAccountInfo | null} */
  var account = null;

  /** @param {string} msg @param {string} [kind] */
  function toast(msg, kind) {
    if (window.uiToast) window.uiToast(msg, kind);
  }

  /** @param {RequestInfo | URL} input */
  function sameOrigin(input) {
    try {
      var u = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
      return new URL(u, location.href).origin === location.origin;
    } catch (e) {
      return false;
    }
  }

  // Add the session token to the page's own API calls.
  var baseFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var opts = init;
    if (token && sameOrigin(input)) {
      var headers = new Headers((init && init.headers) || (input instanceof Request ? input.headers : undefined));
      if (!headers.has('authorization')) headers.set('Authorization', 'Bearer ' + token);
      opts = Object.assign({}, init, { headers: headers });
    }
    return baseFetch(input, opts).then(function (res) {
      if (token && res.headers.get('x-account') === 'signed-out') {
        writeToken('');
        token = '';
        account = null;
        render();
        toast('Your sign-in has ended. Sign in again to see your saved work.');
      }
      return res;
    });
  };

  /**
   * POST (or other) to /api/account and return the JSON, or throw an Error with the server's message.
   * @param {string} path
   * @param {string} method
   * @param {unknown} [body]
   * @returns {Promise<{ token?: string, account?: AipAccountInfo | null, [k: string]: unknown }>}
   */
  function call(path, method, body) {
    /** @type {RequestInit} */
    var opts = { method: method, headers: { 'content-type': 'application/json' } };
    if (body !== undefined) opts.body = JSON.stringify(body);
    if ('AbortSignal' in window && AbortSignal.timeout) opts.signal = AbortSignal.timeout(15000);
    return window
      .fetch('/api/account' + path, opts)
      .catch(function () {
        throw new Error('Could not reach the server. Check your connection and try again.');
      })
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return {};
          })
          .then(function (/** @type {{ error?: string }} */ data) {
            if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
            return data;
          });
      });
  }

  /** @param {{ token?: string, account?: AipAccountInfo | null }} data */
  function signedIn(data) {
    if (!data.token || !data.account) throw new Error('Something went wrong. Please try again.');
    writeToken(data.token);
    try {
      sessionStorage.setItem(NOTE, 'Signed in as ' + (data.account.name || data.account.email) + '.');
    } catch (e) {
      /* no note after reload */
    }
    location.reload();
  }

  function demo() {
    return call('/demo', 'POST', {}).then(signedIn);
  }

  function signOut() {
    var done = function () {
      forget('Signed out.');
    };
    return call('/signout', 'POST', {}).then(done, done);
  }

  /* ---------- Header button ---------- */
  /** @type {HTMLButtonElement | null} */
  var button = null;

  /** @param {AipAccountInfo} a */
  function roleLabel(a) {
    return a.role === 'owner' ? 'Owner' : a.role === 'demo' ? 'Demo account' : 'Signed in';
  }

  function render() {
    if (MINIMAL) return;
    if (!button) {
      var right = document.querySelector('.nav-right');
      if (!right) return;
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'acct-btn';
      button.addEventListener('click', function () {
        if (account) openPanel();
        else open();
      });
      right.insertBefore(button, right.firstChild);
    }
    if (account) {
      var initial = (account.name || account.email).charAt(0).toUpperCase();
      button.classList.add('signed');
      button.classList.toggle('demo', account.role === 'demo');
      button.innerHTML = '<span class="acct-ava" aria-hidden="true"></span><span class="acct-label"></span>';
      /** @type {HTMLElement} */ (button.querySelector('.acct-ava')).textContent = initial;
      /** @type {HTMLElement} */ (button.querySelector('.acct-label')).textContent = roleLabel(account);
      button.setAttribute('aria-label', 'Your account: ' + (account.name || account.email) + ', ' + roleLabel(account));
    } else {
      button.classList.remove('signed', 'demo');
      button.textContent = 'Sign in';
      button.removeAttribute('aria-label');
    }
  }

  /* ---------- Start ---------- */
  function showNote() {
    try {
      var note = sessionStorage.getItem(NOTE);
      if (note) {
        sessionStorage.removeItem(NOTE);
        setTimeout(function () {
          toast(note || '', 'ok');
        }, 400);
      }
    } catch (e) {
      /* ignore */
    }
  }

  /** @type {Promise<AipAccountInfo | null>} */
  var ready = token
    ? call('/me', 'GET')
        .then(function (d) {
          account = d.account || null;
          if (!account) writeToken('');
          return account;
        })
        .catch(function () {
          return null;
        })
    : Promise.resolve(null);

  function init() {
    render();
    ready.then(render);
    showNote();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  /**
   * Opens the sign-in dialog (public/account-dialogs.js).
   * @param {string} [reason]
   * @param {'signin' | 'signup'} [startOn]
   */
  function open(reason, startOn) {
    if (api.dialogs) api.dialogs.signIn(reason, startOn);
  }
  /** Opens the signed-in account's panel (public/account-dialogs.js). */
  function openPanel() {
    if (api.dialogs && account) api.dialogs.panel(account);
  }
  /** Forgets this browser's session and reloads with a short note. @param {string} note */
  function forget(note) {
    writeToken('');
    try {
      sessionStorage.setItem(NOTE, note);
    } catch (e) {
      /* no note after reload */
    }
    location.reload();
  }

  /** @type {AipAccountApi} */
  var api = {
    get account() {
      return account;
    },
    ready: ready,
    open: open,
    demo: demo,
    signOut: signOut,
    call: call,
    signedIn: signedIn,
    forget: forget,
    roleLabel: roleLabel,
    dialogs: null,
  };
  window.aipAccount = api;
})();
