/* Tajé Thomas AI Portfolio: the account dialogs for public/account.js. The sign-in dialog (sign in,
   create an account, or try the shared demo account in one tap) and the signed-in account's panel
   (what is saved where, sign out, delete the account, and the owner's count of accounts).
   Load it right after account.js:  <script src="account-dialogs.js"></script> */
(function () {
  'use strict';
  var A = window.aipAccount;
  if (!A) return;
  var acct = A;

  /**
   * Opens a dialog with the given inner HTML. Returns the dialog element and a close function.
   * @param {string} html
   * @param {string} labelId
   */
  function modal(html, labelId) {
    var opener = /** @type {HTMLElement | null} */ (document.activeElement);
    var back = document.createElement('div');
    back.className = 'ui-modal-back';
    back.innerHTML =
      '<div class="ui-modal acct-modal" role="dialog" aria-modal="true" aria-labelledby="' +
      labelId +
      '">' +
      '<button type="button" class="acct-x" aria-label="Close" data-close>×</button>' +
      html +
      '</div>';
    function close() {
      back.classList.add('out');
      document.removeEventListener('keydown', onKey);
      setTimeout(function () {
        back.remove();
        if (opener && opener.focus) opener.focus();
      }, 180);
    }
    /** @param {KeyboardEvent} e */
    function onKey(e) {
      if (e.key === 'Escape') close();
      if (e.key !== 'Tab') return;
      var items = /** @type {HTMLElement[]} */ (
        Array.prototype.slice
          .call(back.querySelectorAll('button, input, a[href], summary'))
          .filter(function (/** @type {HTMLElement} */ el) {
            return el.offsetParent !== null;
          })
      );
      if (!items.length) return;
      var first = items[0];
      var last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
    back.addEventListener('mousedown', function (e) {
      if (e.target === back) close();
    });
    back.addEventListener('click', function (e) {
      var t = /** @type {Element} */ (e.target);
      if (t.closest && t.closest('[data-close]')) close();
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(back);
    return { el: /** @type {HTMLElement} */ (back.querySelector('.ui-modal')), close: close };
  }

  /**
   * The sign-in dialog.
   * @param {string} [reason]  a line shown at the top, e.g. why the page asked
   * @param {'signin' | 'signup'} [startOn]
   */
  function openDialog(reason, startOn) {
    if (document.querySelector('.acct-modal')) return;
    var m = modal(
      '<h2 id="acctTitle">Sign in</h2>' +
        '<p class="acct-reason"></p>' +
        '<div class="acct-tabs" role="tablist">' +
        '<button type="button" role="tab" id="acctTabIn" aria-selected="true" data-tab="signin">Sign in</button>' +
        '<button type="button" role="tab" id="acctTabUp" aria-selected="false" data-tab="signup">Create account</button>' +
        '</div>' +
        '<form class="acct-form" novalidate>' +
        '<div class="field acct-name" hidden><label for="acctName">Your name <span class="muted">(optional)</span></label>' +
        '<input id="acctName" name="name" autocomplete="name" maxlength="60" /></div>' +
        '<div class="field"><label for="acctEmail">Email</label>' +
        '<input id="acctEmail" name="email" type="email" autocomplete="email" required maxlength="254" /></div>' +
        '<div class="field"><label for="acctPass">Password</label>' +
        '<input id="acctPass" name="password" type="password" autocomplete="current-password" required maxlength="200" aria-describedby="acctPassHint" />' +
        '<small id="acctPassHint" class="muted acct-hint" hidden>At least 8 characters.</small></div>' +
        '<p class="acct-error" role="alert" hidden></p>' +
        '<button class="btn acct-submit" type="submit">Sign in</button>' +
        '</form>' +
        '<div class="acct-or"><span>or</span></div>' +
        '<button class="btn secondary acct-demo" type="button">Try the demo account</button>' +
        '<p class="acct-small muted">One tap, no email needed. The demo account is shared with other visitors, resets at midnight and can look at the owner view without changing it.</p>' +
        '<p class="acct-small muted acct-saved">Signed out, your work here is kept with today’s shared demo and clears at midnight. With your own account it’s saved for you, and only you can see it.</p>',
      'acctTitle',
    );
    var el = m.el;
    /** @param {string} sel @returns {any} */
    var q = function (sel) {
      return el.querySelector(sel);
    };
    /** @type {'signin' | 'signup'} */
    var mode = startOn === 'signup' ? 'signup' : 'signin';
    var reasonEl = /** @type {HTMLElement} */ (q('.acct-reason'));
    if (reason) reasonEl.textContent = reason;
    else reasonEl.hidden = true;
    var form = /** @type {HTMLFormElement} */ (q('.acct-form'));
    var err = /** @type {HTMLElement} */ (q('.acct-error'));
    var submit = /** @type {HTMLButtonElement} */ (q('.acct-submit'));
    var demoBtn = /** @type {HTMLButtonElement} */ (q('.acct-demo'));
    var pass = /** @type {HTMLInputElement} */ (q('#acctPass'));

    /** @param {'signin' | 'signup'} next */
    function setMode(next) {
      mode = next;
      var up = mode === 'signup';
      /** @type {HTMLElement} */ (q('#acctTitle')).textContent = up ? 'Create your account' : 'Sign in';
      /** @type {HTMLElement} */ (q('.acct-name')).hidden = !up;
      /** @type {HTMLElement} */ (q('.acct-hint')).hidden = !up;
      pass.autocomplete = up ? 'new-password' : 'current-password';
      submit.textContent = up ? 'Create account' : 'Sign in';
      q('#acctTabIn').setAttribute('aria-selected', String(!up));
      q('#acctTabUp').setAttribute('aria-selected', String(up));
      err.hidden = true;
    }
    el.querySelectorAll('[data-tab]').forEach(function (b) {
      b.addEventListener('click', function () {
        setMode(/** @type {'signin' | 'signup'} */ (/** @type {HTMLElement} */ (b).dataset.tab));
      });
    });
    setMode(mode);

    /** @param {boolean} on @param {HTMLButtonElement} which @param {string} label */
    function busy(on, which, label) {
      submit.disabled = on;
      demoBtn.disabled = on;
      if (on) {
        which.dataset.text = which.textContent || '';
        which.textContent = label;
      } else if (which.dataset.text) which.textContent = which.dataset.text;
    }
    /** @param {Error} e @param {HTMLButtonElement} which */
    function failed(e, which) {
      busy(false, which, '');
      err.textContent = e.message;
      err.hidden = false;
    }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var email = /** @type {HTMLInputElement} */ (q('#acctEmail')).value.trim();
      var password = pass.value;
      err.hidden = true;
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        return failed(new Error('Enter a valid email address.'), submit);
      if (!password) return failed(new Error('Enter your password.'), submit);
      if (mode === 'signup' && password.length < 8)
        return failed(new Error('Use at least 8 characters for your password.'), submit);
      busy(true, submit, mode === 'signup' ? 'Creating your account…' : 'Signing in…');
      var body = { email: email, password: password, name: /** @type {HTMLInputElement} */ (q('#acctName')).value };
      acct
        .call(mode === 'signup' ? '/signup' : '/signin', 'POST', body)
        .then(acct.signedIn)
        .catch(function (/** @type {Error} */ x) {
          failed(x, submit);
        });
    });
    demoBtn.addEventListener('click', function () {
      err.hidden = true;
      busy(true, demoBtn, 'Opening the demo account…');
      acct.demo().catch(function (/** @type {Error} */ x) {
        failed(x, demoBtn);
      });
    });
    setTimeout(function () {
      /** @type {HTMLInputElement} */ (q(mode === 'signup' ? '#acctName' : '#acctEmail')).focus();
    }, 30);
  }

  /** The signed-in account's panel: who, what is saved where, sign out, delete. */
  /** @param {AipAccountInfo} a */
  function openPanel(a) {
    if (document.querySelector('.acct-modal')) return;
    var where =
      a.role === 'owner'
        ? 'You’re signed in as the owner: you see and manage the live demo data, including the owner view.'
        : a.role === 'demo'
          ? 'This is the shared demo account. Your work here is shared with other visitors and resets at midnight. The owner view is look-only.'
          : 'Your work in this app is saved to your account, and only you can see it.';
    var m = modal(
      '<div class="acct-head"><span class="acct-ava big" aria-hidden="true"></span><div><h2 id="acctPanelTitle"></h2><p class="muted acct-email"></p></div></div>' +
        '<span class="acct-role"></span>' +
        '<p class="acct-where"></p>' +
        '<div class="acct-members" hidden></div>' +
        '<div class="acct-actions"><button class="btn secondary" type="button" data-signout>Sign out</button></div>' +
        (a.role === 'member'
          ? '<details class="acct-delete"><summary>Delete my account</summary>' +
            '<form class="acct-del-form"><p class="muted">This deletes your account and everything you saved in this app. It can’t be undone.</p>' +
            '<div class="field"><label for="acctDelPass">Current password</label><input id="acctDelPass" type="password" autocomplete="current-password" required /></div>' +
            '<p class="acct-error" role="alert" hidden></p>' +
            '<button class="btn danger" type="submit">Delete account and data</button></form></details>'
          : ''),
      'acctPanelTitle',
    );
    var el = m.el;
    /** @param {string} sel @returns {any} */
    var q = function (sel) {
      return el.querySelector(sel);
    };
    q('.acct-ava').textContent = (a.name || a.email).charAt(0).toUpperCase();
    q('#acctPanelTitle').textContent = a.name || 'Your account';
    q('.acct-email').textContent = a.email;
    q('.acct-role').textContent = acct.roleLabel(a);
    q('.acct-role').className = 'acct-role ' + a.role;
    q('.acct-where').textContent = where;
    q('[data-signout]').addEventListener('click', function (/** @type {Event} */ e) {
      var b = /** @type {HTMLButtonElement} */ (e.currentTarget);
      b.disabled = true;
      b.textContent = 'Signing out…';
      acct.signOut();
    });
    if (a.role === 'owner' || a.role === 'demo') showMembers(/** @type {HTMLElement} */ (q('.acct-members')));
    var del = /** @type {HTMLFormElement | null} */ (q('.acct-del-form'));
    if (del) {
      del.addEventListener('submit', function (e) {
        e.preventDefault();
        var form = /** @type {HTMLFormElement} */ (del);
        var errEl = /** @type {HTMLElement} */ (form.querySelector('.acct-error'));
        var btn = /** @type {HTMLButtonElement} */ (form.querySelector('button'));
        btn.disabled = true;
        btn.textContent = 'Deleting…';
        acct
          .call('', 'DELETE', { password: /** @type {HTMLInputElement} */ (form.querySelector('input')).value })
          .then(function () {
            acct.forget('Your account and its data were deleted.');
          })
          .catch(function (/** @type {Error} */ x) {
            btn.disabled = false;
            btn.textContent = 'Delete account and data';
            errEl.textContent = x.message;
            errEl.hidden = false;
          });
      });
    }
  }

  /** The owner's (or the demo's look-only) count of accounts. @param {HTMLElement} box */
  function showMembers(box) {
    box.hidden = false;
    box.innerHTML = '<p class="muted">Loading accounts…</p>';
    acct
      .call('/members', 'GET')
      .then(function (d) {
        var recent = /** @type {{ email: string, createdAt: string }[]} */ (d.recent || []);
        box.innerHTML =
          '<p>Accounts: <b></b> · signed in this week: <b></b></p>' +
          (recent.length ? '<ul class="acct-list"></ul>' : '');
        var bs = box.querySelectorAll('b');
        bs[0].textContent = String(d.members || 0);
        bs[1].textContent = String(d.activeThisWeek || 0);
        var ul = box.querySelector('ul');
        recent.slice(0, 8).forEach(function (r) {
          var li = document.createElement('li');
          li.textContent = r.email + ' · ' + new Date(r.createdAt).toLocaleDateString();
          if (ul) ul.appendChild(li);
        });
      })
      .catch(function (/** @type {Error} */ e) {
        box.innerHTML = '<p class="muted"></p>';
        /** @type {HTMLElement} */ (box.firstChild).textContent = e.message;
      });
  }

  A.dialogs = { signIn: openDialog, panel: openPanel };
})();
