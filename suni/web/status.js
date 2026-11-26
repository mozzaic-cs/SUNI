// SUNI — "she is restarting" banner, shared by chat, face and admin.
//
// While SUNI is down nothing listens on her port, so the page has to notice by
// itself: it asks /api/alive now and then, and when that stops answering it
// says so, keeps asking, and says when she is back. It never reloads the page:
// a half-typed message survives a restart.
//
// It also registers /sw.js, which keeps /offline.html for a visit that finds
// her down (a fresh load has no page to show a banner on).
(function () {
  'use strict';
  if (window.__suniStatus) return;
  window.__suniStatus = true;

  var T = {
    en: {
      // No promised time: measured 2026-11-26, a clean exit came back only on
      // the task's 10-minute trigger (9 min 4 s), not on restart-on-failure.
      planned: 'SUNI is restarting to apply a change. She will be back in a few minutes.',
      down:    'SUNI is not answering. She may be restarting. This page will carry on when she is back.',
      waited:  'Waiting {s}',
      back:    'SUNI is back.'
    },
    pt: {
      planned: 'A SUNI está a reiniciar para aplicar uma alteração. Volta dentro de alguns minutos.',
      down:    'A SUNI não está a responder. Pode estar a reiniciar. Esta página continua quando ela voltar.',
      waited:  'À espera há {s}',
      back:    'A SUNI voltou.'
    }
  };

  var NORMAL_MS = 15000, DOWN_MS = 3000, TIMEOUT_MS = 5000;
  var FAILS_BEFORE_BANNER = 2;   // one dropped request is not an outage

  function lang() {
    var l = '';
    try { if (typeof window.getLang === 'function') l = window.getLang(); } catch (e) {}
    if (!l) l = document.documentElement.lang || navigator.language || 'en';
    return String(l).toLowerCase().indexOf('pt') === 0 ? 'pt' : 'en';
  }
  function tr(k) { return (T[lang()] || T.en)[k]; }
  function elapsed(ms) {
    var s = Math.round(ms / 1000);
    return s < 60 ? s + ' s' : Math.floor(s / 60) + ' min ' + (s % 60) + ' s';
  }

  var bar = null, msg = null, sub = null;
  function ensureBar() {
    if (bar) return;
    var css = document.createElement('style');
    css.textContent =
      '#suni-status{position:fixed;top:12px;left:50%;transform:translateX(-50%);' +
      'z-index:2147483000;max-width:min(560px,calc(100vw - 32px));box-sizing:border-box;' +
      'padding:10px 16px;border-radius:10px;background:rgba(4,14,22,.94);' +
      'border:1px solid rgba(0,212,255,.45);box-shadow:0 0 24px rgba(0,212,255,.18);' +
      'color:#cfefff;font:13px/1.45 "DM Mono",ui-monospace,monospace;text-align:center;' +
      'display:none}' +
      '#suni-status.on{display:block}' +
      '#suni-status .dot{display:inline-block;width:7px;height:7px;border-radius:50%;' +
      'background:#00d4ff;margin-right:8px;vertical-align:1px;animation:suniPulse 1.4s ease-in-out infinite}' +
      '#suni-status.ok .dot{animation:none;background:#3ee08f}' +
      '#suni-status .sub{display:block;margin-top:3px;font-size:11.5px;color:#8a9fb0}' +
      '@keyframes suniPulse{0%,100%{opacity:.25}50%{opacity:1}}' +
      '@media (prefers-reduced-motion:reduce){#suni-status .dot{animation:none}}';
    document.head.appendChild(css);
    bar = document.createElement('div');
    bar.id = 'suni-status';
    bar.setAttribute('role', 'status');
    bar.setAttribute('aria-live', 'polite');
    bar.innerHTML = '<span class="dot"></span><span class="msg"></span><span class="sub"></span>';
    msg = bar.querySelector('.msg');
    sub = bar.querySelector('.sub');
    document.body.appendChild(bar);
  }

  var fails = 0, downSince = 0, planned = false, shown = false, hideTimer = 0;

  function show(kind) {
    ensureBar();
    clearTimeout(hideTimer);
    bar.className = 'on';
    msg.textContent = tr(kind);
    sub.textContent = downSince ? tr('waited').replace('{s}', elapsed(Date.now() - downSince)) : '';
    shown = true;
  }
  function backAgain() {
    if (!shown) return;
    ensureBar();
    bar.className = 'on ok';
    msg.textContent = tr('back');
    sub.textContent = '';
    hideTimer = setTimeout(function () { bar.className = ''; }, 4000);
    shown = false;
  }

  function check() {
    var ctl = ('AbortController' in window) ? new AbortController() : null;
    var to = setTimeout(function () { if (ctl) ctl.abort(); }, TIMEOUT_MS);
    return fetch('/api/alive', { cache: 'no-store', credentials: 'same-origin',
                                 signal: ctl ? ctl.signal : undefined })
      .then(function (r) {
        clearTimeout(to);
        if (!r.ok) throw new Error('status ' + r.status);
        return r.json();
      })
      .then(function (d) {
        fails = 0;
        try { localStorage.setItem('suni.lang', lang()); } catch (e) {}
        if (d && d.restarting) {
          planned = true;
          if (!downSince) downSince = Date.now();
          show('planned');
        } else {
          downSince = 0; planned = false;
          backAgain();
        }
      })
      .catch(function () {
        clearTimeout(to);
        fails++;
        if (fails >= FAILS_BEFORE_BANNER || planned) {
          if (!downSince) downSince = Date.now();
          show(planned ? 'planned' : 'down');
        }
      });
  }

  function loop() {
    var wait = (shown || fails || planned) ? DOWN_MS : NORMAL_MS;
    setTimeout(function () {
      // A hidden tab still notices, just less often; it catches up on return.
      if (document.hidden && !shown) { loop(); return; }
      check().then(loop, loop);
    }, wait);
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) check();
  });

  function start() {
    loop();
    if ('serviceWorker' in navigator && window.isSecureContext) {
      // A self-signed certificate the browser only tolerates refuses a
      // service worker; the banner above still works without it.
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () {});
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
