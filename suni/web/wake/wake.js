// SUNI wake word — "hey SUNI" starts the microphone, on pages that have one.
//
// Off unless someone switches it on, on this device; while on, a pill on the
// page says so and switches it off in one click. The listening runs here: an
// AudioWorklet (wake-worklet.js) cuts the mic into 80 ms frames and a Worker
// (wake-worker.js) scores them, so neither the audio nor the page's main
// thread is involved. Nothing is sent anywhere. When the score passes the
// threshold, the page's own mic button is pressed, and from there it is the
// same voice input as a click.
//
// The model is not part of public SUNI: /api/wakeword comes from the private
// add-on. Without it the route is missing and this file does nothing at all.
//
// Pages may set window.suniWakeBusy = () => bool (true while SUNI speaks, so
// her own voice cannot wake her) and window.suniWakeAction = () => {} (what a
// wake does; default: click #mic-btn).
(function () {
  'use strict';
  if (window.SuniWake) return;
  window.SuniWake = { state: 'off' };

  var KEY = 'suni.wake';
  var T = {
    en: {
      off: '“hey SUNI” off', on: 'Listening for “hey SUNI”', tap: 'Click to resume “hey SUNI”',
      start: 'Starting…', err: '“hey SUNI” could not start', mic: 'Microphone blocked',
      tipOn: 'The sound is analysed on this device and never sent anywhere. Click to stop listening.',
      tipOff: 'Let SUNI listen for “hey SUNI” on this device. The sound is analysed here and never sent anywhere; your words go to SUNI only after you say it, as when you press the mic.'
    },
    pt: {
      off: '“hey SUNI” desligado', on: 'A ouvir “hey SUNI”', tap: 'Clique para retomar “hey SUNI”',
      start: 'A iniciar…', err: 'Não foi possível iniciar “hey SUNI”', mic: 'Microfone bloqueado',
      tipOn: 'O som é analisado neste dispositivo e nunca é enviado. Clique para deixar de ouvir.',
      tipOff: 'Deixar a SUNI ouvir “hey SUNI” neste dispositivo. O som é analisado aqui e nunca é enviado; as suas palavras só vão para a SUNI depois de o dizer, como quando carrega no microfone.'
    }
  };
  function lang() {
    var l = '';
    try { if (typeof window.getLang === 'function') l = window.getLang(); } catch (e) {}
    if (!l) l = document.documentElement.lang || navigator.language || 'en';
    return String(l).toLowerCase().indexOf('pt') === 0 ? 'pt' : 'en';
  }
  function tr(k) { return T[lang()][k]; }
  // SUNI's API wants the page's bearer token, not a cookie: use the page's own
  // _apiFetch (it also refreshes an expired token), else send the token here.
  function authFetch(url) {
    if (typeof window._apiFetch === 'function') return window._apiFetch(url, { cache: 'no-store' });
    var tok = '';
    try { tok = localStorage.getItem('suni_jwt') || ''; } catch (e) {}
    return fetch(url, { cache: 'no-store', headers: tok ? { Authorization: 'Bearer ' + tok } : {} });
  }
  async function modelBytes(url) {
    var r = await authFetch(url);
    if (!r.ok) throw new Error('model ' + url + ': HTTP ' + r.status);
    return r.arrayBuffer();
  }
  function wanted() { try { return localStorage.getItem(KEY) === 'on'; } catch (e) { return false; } }
  function remember(on) { try { if (on) localStorage.setItem(KEY, 'on'); else localStorage.removeItem(KEY); } catch (e) {} }

  var cfg = null, pill = null, label = null;
  var stream = null, ctx = null, worker = null, poll = null, paused = null;
  var focusedAt = Date.now(), othersFocusedAt = 0, bc = null;

  function css() {
    var s = document.createElement('style');
    s.textContent =
      '#suni-wake{position:fixed;left:12px;bottom:12px;z-index:2147483000;display:flex;align-items:center;gap:7px;' +
      'padding:5px 11px 5px 9px;border-radius:999px;border:1px solid rgba(140,150,180,.35);background:rgba(14,16,24,.78);' +
      'color:#c9ccd8;font:12px/1.2 "DM Sans",system-ui,sans-serif;cursor:pointer;backdrop-filter:blur(6px);max-width:calc(100vw - 24px)}' +
      '#suni-wake:hover{border-color:rgba(160,175,215,.6);color:#eef0f6}' +
      '#suni-wake:focus-visible{outline:2px solid #8fb4ff;outline-offset:2px}' +
      '#suni-wake .dot{width:8px;height:8px;border-radius:50%;background:#5a5e6e;flex:none}' +
      '#suni-wake[data-state=on] .dot{background:#4fd1a5;box-shadow:0 0 0 0 rgba(79,209,165,.6);animation:suniWakePulse 2.4s ease-out infinite}' +
      '#suni-wake[data-state=on]{color:#e6f6f0;border-color:rgba(79,209,165,.45)}' +
      '#suni-wake[data-state=tap] .dot,#suni-wake[data-state=start] .dot{background:#e0b04f}' +
      '#suni-wake[data-state=err] .dot{background:#e06060}' +
      '#suni-wake.heard{border-color:#8fb4ff;color:#fff}' +
      '@keyframes suniWakePulse{0%{box-shadow:0 0 0 0 rgba(79,209,165,.55)}70%,100%{box-shadow:0 0 0 7px rgba(79,209,165,0)}}' +
      '@media (prefers-reduced-motion:reduce){#suni-wake[data-state=on] .dot{animation:none}}' +
      // A phone has no spare corner: the dot alone (its name stays in aria-label and title).
      '@media (max-width:600px){#suni-wake{left:4px;bottom:4px;padding:5px}#suni-wake .lbl{display:none}}' +
      '@media print{#suni-wake{display:none}}';
    document.head.appendChild(s);
  }

  function show(state, text) {
    window.SuniWake.state = state;
    if (!pill) return;
    pill.dataset.state = state;
    label.textContent = text || tr(state);
    pill.setAttribute('aria-label', label.textContent);
    pill.title = tr(state === 'on' || state === 'tap' ? 'tipOn' : 'tipOff');
    pill.setAttribute('aria-pressed', state === 'off' || state === 'err' ? 'false' : 'true');
  }

  function busy() {
    if (document.visibilityState !== 'visible') return true;
    var mic = document.getElementById('mic-btn');
    if (mic && (mic.classList.contains('listening') || mic.classList.contains('mic-on'))) return true;
    try { if (typeof window.suniWakeBusy === 'function' && window.suniWakeBusy()) return true; } catch (e) {}
    return false;
  }

  // Two SUNI tabs both hear the room; only the one used last answers.
  function iAmTheOne() { return document.visibilityState === 'visible' && focusedAt >= othersFocusedAt; }
  function noteFocus() {
    focusedAt = Date.now();
    if (bc) try { bc.postMessage({ focus: focusedAt }); } catch (e) {}
  }

  function chime() {
    if (!ctx || ctx.state !== 'running') return;
    try {
      var t0 = ctx.currentTime, g = ctx.createGain(), o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(880, t0);
      o.frequency.setValueAtTime(1320, t0 + 0.08);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.06, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.18);
      o.connect(g); g.connect(ctx.destination);
      o.start(t0); o.stop(t0 + 0.2);
    } catch (e) {}
  }

  function onWake(score) {
    if (busy() || !iAmTheOne()) return;
    console.info('[wake] heard "hey SUNI" (score ' + score.toFixed(2) + ')');
    pill.classList.add('heard');
    setTimeout(function () { pill.classList.remove('heard'); }, 1200);
    chime();
    if (typeof window.suniWakeAction === 'function') { try { window.suniWakeAction(); } catch (e) {} return; }
    var mic = document.getElementById('mic-btn');
    if (mic && !mic.disabled) mic.click();
  }

  function resumeOnGesture() {
    function go() {
      window.removeEventListener('pointerdown', go, true);
      window.removeEventListener('keydown', go, true);
      if (ctx) ctx.resume().then(function () { if (ctx && ctx.state === 'running') show('on'); });
    }
    window.addEventListener('pointerdown', go, true);
    window.addEventListener('keydown', go, true);
  }

  async function start() {
    show('start');
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });   // as the training takes were recorded
    } catch (e) {
      stop(); show('err', tr('mic')); return;
    }
    try {
      var ratio = 1;
      try { ctx = new AudioContext({ sampleRate: 16000 }); }
      catch (e) { ctx = new AudioContext(); ratio = ctx.sampleRate / 16000; }
      await ctx.audioWorklet.addModule('/wake/wake-worklet.js');
      var src = ctx.createMediaStreamSource(stream);
      var tap = new AudioWorkletNode(ctx, 'suni-wake-tap', { processorOptions: { ratio: ratio } });
      var mute = ctx.createGain();
      mute.gain.value = 0;
      src.connect(tap); tap.connect(mute); mute.connect(ctx.destination);   // pulled, never heard
      var ch = new MessageChannel();
      tap.port.postMessage({ port: ch.port1 }, [ch.port1]);
      worker = new Worker('/wake/wake-worker.js');
      // The Worker cannot sign requests, so the page fetches the models for it.
      var bytes = await Promise.all([modelBytes(cfg.models.mel), modelBytes(cfg.models.emb), modelBytes(cfg.models.word)]);
      await new Promise(function (resolve, reject) {
        worker.onmessage = function (e) {
          var m = e.data || {};
          if (m.type === 'ready') resolve();
          else if (m.type === 'error') { console.warn('[wake]', m.message); reject(new Error(m.message)); }
          else if (m.type === 'wake') onWake(m.score);
          else if (m.type === 'stats') {
            window.SuniWake.cpu = 100 * m.busyMs / (m.frames * 80);   // % of one core
            window.SuniWake.peak = m.peak;                            // best score, last ~10 s
          }
        };
        worker.postMessage({ type: 'init', threshold: cfg.threshold,
          models: { mel: bytes[0], emb: bytes[1], word: bytes[2] },
          port: ch.port2 }, [ch.port2].concat(bytes));
      });
      paused = null;
      poll = setInterval(tick, 250);
      tick();
      if (ctx.state === 'running') show('on');
      else { show('tap'); resumeOnGesture(); }
    } catch (e) {
      console.warn('[wake] could not start:', e);
      stop(); show('err');
    }
  }

  function tick() {
    if (!worker) return;
    var b = busy();
    if (b !== paused) { paused = b; worker.postMessage({ type: 'pause', on: b }); }
    // A hidden tab stops listening altogether, and picks up when shown.
    if (ctx) {
      if (document.visibilityState !== 'visible' && ctx.state === 'running') ctx.suspend();
      else if (document.visibilityState === 'visible' && ctx.state === 'suspended' && window.SuniWake.state === 'on') ctx.resume();
    }
  }

  function stop() {
    clearInterval(poll); poll = null;
    if (worker) { worker.terminate(); worker = null; }
    if (ctx) { try { ctx.close(); } catch (e) {} ctx = null; }
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
  }

  function toggle() {
    if (worker || window.SuniWake.state === 'start') {
      if (window.SuniWake.state === 'tap') return;      // this click resumes it (resumeOnGesture)
      remember(false); stop(); show('off');
    } else {
      remember(true); start();
    }
  }

  async function init() {
    if (!window.AudioWorkletNode || !navigator.mediaDevices || !window.Worker || !window.isSecureContext) return;
    if (!document.getElementById('mic-btn') && typeof window.suniWakeAction !== 'function') return;
    try {
      var r = await authFetch('/api/wakeword');
      if (!r.ok) return;                                  // no add-on, no model, no pill
      cfg = await r.json();
      if (!cfg || !cfg.models) return;
    } catch (e) { return; }
    css();
    pill = document.createElement('button');
    pill.id = 'suni-wake';
    pill.type = 'button';
    pill.innerHTML = '<span class="dot" aria-hidden="true"></span><span class="lbl"></span>';
    label = pill.querySelector('.lbl');
    pill.addEventListener('click', toggle);
    document.body.appendChild(pill);
    try {
      bc = new BroadcastChannel('suni-wake');
      bc.onmessage = function (e) { if (e.data && e.data.focus) othersFocusedAt = Math.max(othersFocusedAt, e.data.focus); };
    } catch (e) {}
    window.addEventListener('focus', noteFocus);
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') noteFocus(); });
    noteFocus();
    show('off');
    if (wanted()) start();
  }

  window.SuniWake.stop = function () { remember(false); stop(); show('off'); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
