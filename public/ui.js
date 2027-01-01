/* Tajé Thomas AI Portfolio: shared interface layer for every app.
   Adds the app switcher, the "AI paused" state, gentle entrance motion, card spotlight,
   toasts and the portfolio footer. Load it with:
     <script src="ui.js" data-app="docs-chat" defer></script>
   data-mode="minimal" (used on the lead chatbot's fictional company site) keeps only the
   AI-paused handling, so the demo site still looks like someone else's website. */
(function () {
  'use strict';
  var script = document.currentScript;
  var CURRENT = (script && script.dataset.app) || '';
  var MINIMAL = script && script.dataset.mode === 'minimal';

  var APPS = [
    {
      slug: 'whatsapp-receptionist',
      n: '01',
      name: 'WhatsApp Receptionist',
      tag: 'Answers, books and hands off',
      icon: '💬',
      c: '#22c55e',
    },
    {
      slug: 'docs-chat',
      n: '02',
      name: 'Chat with your documents',
      tag: 'Cited answers from your files',
      icon: '📄',
      c: '#8b5cf6',
    },
    {
      slug: 'support-copilot',
      n: '03',
      name: 'Support Copilot',
      tag: 'Triage and policy-backed replies',
      icon: '🎧',
      c: '#f97316',
    },
    {
      slug: 'lead-chatbot',
      n: '04',
      name: 'Lead Chatbot',
      tag: 'Turns visitors into qualified leads',
      icon: '🧲',
      c: '#3b82f6',
    },
    {
      slug: 'content-engine',
      n: '05',
      name: 'Content Engine',
      tag: 'On-brand posts for every platform',
      icon: '✍️',
      c: '#ec4899',
    },
    {
      slug: 'automation-dashboard',
      n: '06',
      name: 'Automation Dashboard',
      tag: 'Live view of every automation',
      icon: '📊',
      c: '#a855f7',
    },
    {
      slug: 'phone-receptionist',
      n: '07',
      name: 'Phone Receptionist',
      tag: 'A voice agent that books by phone',
      icon: '📞',
      c: '#0ea5e9',
    },
    {
      slug: 'invoice-reader',
      n: '08',
      name: 'Invoice & Receipt Reader',
      tag: 'Documents into clean data',
      icon: '🧾',
      c: '#14b8a6',
    },
    {
      slug: 'review-replies',
      n: '09',
      name: 'Review Reply Assistant',
      tag: 'On-brand replies to reviews',
      icon: '⭐',
      c: '#f59e0b',
    },
    {
      slug: 'meeting-notes',
      n: '10',
      name: 'Meeting Notes Summarizer',
      tag: 'Decisions, owners and follow-ups',
      icon: '📝',
      c: '#06b6d4',
    },
    {
      slug: 'site-chatbot-builder',
      n: '11',
      name: 'Website Chatbot Builder',
      tag: 'A site assistant in one line of code',
      icon: '🤖',
      c: '#84cc16',
    },
  ];
  /** @param {{ slug: string }} a */
  var urlOf = function (a) {
    return 'https://taje-' + a.slug + '.vercel.app';
  };
  /** @type {Record<string, string>} */
  var ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  /** @param {unknown} s */
  var esc = function (s) {
    return String(s).replace(/[&<>"']/g, function (ch) {
      return ENTITIES[ch];
    });
  };
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- Toasts ---------- */
  /** @type {HTMLDivElement | undefined} */
  var toastBox;
  /**
   * @param {string} msg
   * @param {string} [type]
   */
  function toast(msg, type) {
    if (!toastBox) {
      toastBox = document.createElement('div');
      toastBox.className = 'ui-toasts';
      toastBox.setAttribute('role', 'status');
      toastBox.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastBox);
    }
    var t = document.createElement('div');
    t.className = 'ui-toast ' + (type || '');
    t.textContent = msg;
    toastBox.appendChild(t);
    setTimeout(function () {
      t.classList.add('out');
      setTimeout(function () {
        t.remove();
      }, 300);
    }, 3600);
  }
  window.uiToast = toast;

  /* ---------- "AI paused" state ---------- */
  var aiOff = false;
  var modalOpenAt = 0;
  var AI_TEXT =
    'This live demo is running without a Claude API key right now, so the AI steps are paused. Everything else works: samples, saved data, exports and the full interface.';

  function openModal() {
    if (Date.now() - modalOpenAt < 1500 || document.querySelector('.ui-modal')) return;
    modalOpenAt = Date.now();
    var back = document.createElement('div');
    back.className = 'ui-modal-back';
    back.innerHTML =
      '<div class="ui-modal" role="dialog" aria-modal="true" aria-labelledby="uiModalTitle">' +
      '<div class="ui-modal-orb" aria-hidden="true"><span>✦</span></div>' +
      '<h2 id="uiModalTitle">The AI is taking a break</h2>' +
      '<p>' +
      esc(AI_TEXT) +
      '</p>' +
      '<ul class="ui-modal-list">' +
      '<li><b>What you can do now:</b> explore the interface, open the samples and look through any saved results.</li>' +
      '<li><b>What switches on with a key:</b> Claude reads, writes and decides in real time, exactly as built.</li>' +
      '</ul>' +
      '<div class="ui-modal-actions"><button class="btn" type="button" data-close>Keep exploring</button></div>' +
      '</div>';
    function close() {
      back.classList.add('out');
      setTimeout(function () {
        back.remove();
      }, 200);
      document.removeEventListener('keydown', onKey);
    }
    /** @param {KeyboardEvent} e */
    function onKey(e) {
      if (e.key === 'Escape') close();
    }
    back.addEventListener('click', function (e) {
      if (e.target === back || /** @type {Element} */ (e.target).hasAttribute('data-close')) close();
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(back);
    var btn = /** @type {HTMLElement | null} */ (back.querySelector('[data-close]'));
    if (btn) btn.focus();
  }
  window.uiExplainAI = openModal;

  /**
   * @param {number} status
   * @param {string} [text]
   */
  function isAiOffError(status, text) {
    return status === 503 && /paused|ANTHROPIC_API_KEY|Claude API key/i.test(text || '');
  }

  // Watch the app's own API calls: when one fails only because the key is missing, explain it
  // nicely instead of leaving a bare error.
  if (window.fetch) {
    var nativeFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      return nativeFetch(input, init).then(function (res) {
        if (res.status === 503) {
          res
            .clone()
            .text()
            .then(function (t) {
              if (isAiOffError(503, t)) {
                setAiOff(true);
                openModal();
              }
            })
            .catch(function () {});
        }
        return res;
      });
    };
  }

  /** @param {boolean} off */
  function setAiOff(off) {
    if (aiOff === off) return;
    aiOff = off;
    document.documentElement.classList.toggle('ai-off', off);
    var pill = /** @type {HTMLElement | null} */ (document.querySelector('.live-pill'));
    if (pill && off) {
      pill.classList.add('paused');
      pill.innerHTML = '<i></i>Demo mode';
      pill.title = 'AI steps are paused until a Claude API key is connected';
    }
    if (off && !MINIMAL) showBanner();
  }

  function showBanner() {
    if (document.querySelector('.ai-banner')) return;
    try {
      if (sessionStorage.getItem('aiBannerHidden') === '1') return;
    } catch (e) {
      /* private mode */
    }
    var page = document.querySelector('.page') || document.querySelector('main');
    if (!page) return;
    var b = document.createElement('div');
    b.className = 'ai-banner';
    b.setAttribute('role', 'note');
    b.innerHTML =
      '<span class="ai-banner-icon" aria-hidden="true">✦</span>' +
      '<div class="ai-banner-text"><strong>AI steps are paused on this demo.</strong> <span>It is running without a Claude API key right now. You can still explore everything, and AI buttons will tell you when they need the key.</span></div>' +
      '<button type="button" class="ai-banner-more">How it works</button>' +
      '<button type="button" class="ai-banner-x" aria-label="Hide this note">×</button>';
    // Both buttons were written into the banner just above.
    /** @type {Element} */ (b.querySelector('.ai-banner-more')).addEventListener('click', openModal);
    /** @type {Element} */ (b.querySelector('.ai-banner-x')).addEventListener('click', function () {
      b.classList.add('out');
      setTimeout(function () {
        b.remove();
      }, 250);
      try {
        sessionStorage.setItem('aiBannerHidden', '1');
      } catch (e) {
        /* ignore */
      }
    });
    page.insertBefore(b, page.firstChild);
  }

  /* ---------- Sample mode: no key, but the app answers with pre-written sample results ---------- */
  var sampleOn = false;
  function setSample() {
    if (sampleOn) return;
    sampleOn = true;
    document.documentElement.classList.add('ai-sample');
    var pill = /** @type {HTMLElement | null} */ (document.querySelector('.live-pill'));
    if (pill) {
      pill.classList.add('paused');
      pill.innerHTML = '<i></i>Sample mode';
      pill.title = 'AI results are pre-written samples until a Claude API key is connected';
    }
    if (MINIMAL) return;
    if (document.querySelector('.ai-banner')) return;
    try {
      if (sessionStorage.getItem('aiBannerHidden') === '1') return;
    } catch (e) {
      /* private mode */
    }
    var page = document.querySelector('.page') || document.querySelector('main');
    if (!page) return;
    var b = document.createElement('div');
    b.className = 'ai-banner';
    b.setAttribute('role', 'note');
    b.innerHTML =
      '<span class="ai-banner-icon" aria-hidden="true">✦</span>' +
      '<div class="ai-banner-text"><strong>Sample mode.</strong> <span>Everything works end to end. The AI answers are realistic samples written for this demo, so live Claude replies switch on once an API key is connected.</span></div>' +
      '<button type="button" class="ai-banner-x" aria-label="Hide this note">×</button>';
    /** @type {Element} */ (b.querySelector('.ai-banner-x')).addEventListener('click', function () {
      b.classList.add('out');
      setTimeout(function () {
        b.remove();
      }, 250);
      try {
        sessionStorage.setItem('aiBannerHidden', '1');
      } catch (e) {
        /* ignore */
      }
    });
    page.insertBefore(b, page.firstChild);
  }
  window.uiSampleMode = function () {
    return sampleOn;
  };

  function markKnown() {
    document.documentElement.classList.add('ai-known');
  }
  function checkAi() {
    var t = setTimeout(markKnown, 2500);
    nativeOrWindowFetch('/api/ai-status')
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (d) {
        if (d && d.ai === false && d.demo) setSample();
        else if (d && d.ai === false) setAiOff(true);
      })
      .catch(function () {})
      .then(function () {
        clearTimeout(t);
        markKnown();
      });
  }
  /** @param {string} u */
  function nativeOrWindowFetch(u) {
    return window.fetch(u, { headers: { accept: 'application/json' } });
  }

  /* ---------- App switcher ---------- */
  function buildSwitcher() {
    var right = document.querySelector('.nav-right');
    if (!right || document.querySelector('.app-switch')) return;
    var wrap = document.createElement('div');
    wrap.className = 'app-switch';
    var items = APPS.map(function (a) {
      var cur = a.slug === CURRENT;
      return (
        '<a class="app-item' +
        (cur ? ' current' : '') +
        '" href="' +
        (cur ? '/' : urlOf(a)) +
        '"' +
        (cur ? ' aria-current="page"' : '') +
        ' style="--c:' +
        a.c +
        '">' +
        '<span class="app-ico">' +
        a.icon +
        '</span><span class="app-txt"><b>' +
        esc(a.name) +
        '</b><small>' +
        a.n +
        ' · ' +
        esc(a.tag) +
        '</small></span>' +
        (cur ? '<span class="app-here">Here</span>' : '') +
        '</a>'
      );
    }).join('');
    wrap.innerHTML =
      '<button class="app-switch-btn" type="button" aria-expanded="false" aria-controls="appMenu" aria-label="Show all 11 apps in this portfolio">' +
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/></svg>' +
      '<span>All 11 apps</span></button>' +
      '<nav class="app-menu" id="appMenu" aria-label="All apps in this portfolio"><div class="app-menu-head"><strong>Tajé Thomas AI Portfolio</strong><span>Eleven working AI systems, powered by Claude</span></div><div class="app-grid">' +
      items +
      '</div></nav>';
    right.insertBefore(wrap, right.firstChild);
    var btn = /** @type {HTMLElement} */ (wrap.querySelector('.app-switch-btn'));
    /** @param {boolean} open */
    function set(open) {
      wrap.classList.toggle('open', open);
      btn.setAttribute('aria-expanded', String(open));
    }
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = !wrap.classList.contains('open');
      set(open);
      if (open) {
        var first = /** @type {HTMLElement | null} */ (wrap.querySelector('.app-item'));
        if (first)
          setTimeout(function () {
            /** @type {HTMLElement} */ (first).focus();
          }, 30);
      }
    });
    document.addEventListener('click', function (e) {
      if (!wrap.contains(/** @type {Node} */ (e.target))) set(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && wrap.classList.contains('open')) {
        set(false);
        btn.focus();
      }
    });
    wrap.addEventListener('focusout', function (e) {
      if (e.relatedTarget && !wrap.contains(/** @type {Node} */ (e.relatedTarget))) set(false);
    });
  }

  /* ---------- Skip link (keyboard and screen reader users) ---------- */
  function buildSkipLink() {
    var main = document.querySelector('main');
    if (!main || document.querySelector('.skip-link')) return;
    if (!main.id) main.id = 'main';
    if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
    var a = document.createElement('a');
    a.className = 'skip-link';
    a.href = '#' + main.id;
    a.textContent = 'Skip to the app';
    document.body.insertBefore(a, document.body.firstChild);
  }

  /* ---------- Footer ---------- */
  function buildFooter() {
    var f = /** @type {HTMLElement | null} */ (document.querySelector('.site-footer'));
    if (!f || f.dataset.ui) return;
    f.dataset.ui = '1';
    var others = APPS.filter(function (a) {
      return a.slug !== CURRENT;
    })
      .map(function (a) {
        return '<a href="' + urlOf(a) + '" style="--c:' + a.c + '"><span>' + a.icon + '</span>' + esc(a.name) + '</a>';
      })
      .join('');
    f.innerHTML =
      '<div class="foot-top"><div class="foot-brand"><span class="mark">T</span><div><strong>Designed and Developed by Tajé Pierre André Thomas</strong><span>Software Developer · AI automation portfolio</span></div></div>' +
      '<div class="foot-note">Powered by Claude · All demo data is fictional</div></div>' +
      '<div class="foot-apps"><span class="foot-label">Explore the other apps</span><div class="foot-chips">' +
      others +
      '</div></div>';
  }

  /* ---------- Motion ---------- */
  function reveal() {
    if (reduced || !('IntersectionObserver' in window)) return;
    var els = Array.prototype.slice.call(
      document.querySelectorAll('.hero-inner > *, .page .card, .page > section, .ai-banner'),
    );
    var seen = new Set();
    els = els.filter(function (el) {
      if (seen.has(el)) return false;
      seen.add(el);
      return true;
    });
    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) {
            en.target.classList.add('in');
            io.unobserve(en.target);
          }
        });
      },
      { rootMargin: '0px 0px -40px 0px' },
    );
    els.forEach(function (el, i) {
      el.classList.add('reveal');
      el.style.setProperty('--d', Math.min(i, 8) * 60 + 'ms');
      io.observe(el);
    });
    setTimeout(function () {
      els.forEach(function (el) {
        el.classList.add('in');
      });
    }, 1600);
  }

  function spotlight() {
    if (reduced || !window.matchMedia('(hover: hover)').matches) return;
    document.addEventListener(
      'pointermove',
      function (e) {
        var target = /** @type {HTMLElement} */ (e.target);
        var card = /** @type {HTMLElement | null} */ (target.closest && target.closest('.card'));
        if (!card) return;
        var r = card.getBoundingClientRect();
        card.style.setProperty('--mx', e.clientX - r.left + 'px');
        card.style.setProperty('--my', e.clientY - r.top + 'px');
      },
      { passive: true },
    );
  }

  function init() {
    document.documentElement.classList.add('ui-ready');
    if (!MINIMAL) {
      buildSkipLink();
      buildSwitcher();
      buildFooter();
      reveal();
      spotlight();
    }
    checkAi();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
