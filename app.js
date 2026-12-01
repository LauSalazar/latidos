/* app.js — El cuerpo no cabe en un dato
 * Interfaz, cámara/flash, experimento, registro de datos y exportación.
 * El procesamiento de la señal vive en ppg.js. Todo ocurre localmente en el dispositivo. */
(() => {
  'use strict';

  const APP_VERSION = '0.1.0';
  const IMG_SECONDS = 3;
  const IMG_MS = IMG_SECONDS * 1000;
  const FADE_MS = 800;              // coincide con la transición CSS de .layer
  const READY_STREAK = 4;           // estimaciones "ok" consecutivas para habilitar el experimento
  const COUNTDOWN_S = 3;

  const $ = (s) => document.querySelector(s);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const CAT_COLORS = {
    amenaza_tension: '#ff6b5e',
    caos_saturacion: '#ffd23f',
    extraneza_incomodidad: '#b48cff',
    excitacion_positiva: '#4be3c1',
    neutralidad: '#9aa3ad'
  };

  const el = {
    video: $('#cam'), slot: $('#camPreviewSlot'),
    form: $('#startForm'), code: $('#code'), consent: $('#consent'), btnStart: $('#btnStart'), bankWarning: $('#bankWarning'),
    bpm: $('#bpmValue'), qText: $('#qualityText'), qBar: $('#qualityBar'),
    status: $('#sensorStatus'), detail: $('#sensorDetail'), sensorError: $('#sensorError'),
    btnBegin: $('#btnBeginExp'), btnRetry: $('#btnRetry'), btnBack: $('#btnBack'), gateHint: $('#gateHint'),
    waveS2: $('#waveS2'), waveS3: $('#waveS3'),
    imgA: $('#imgA'), imgB: $('#imgB'), countdown: $('#countdown'),
    progress: $('#progress'), btnStop: $('#btnStop'), dot: $('#signalDot'), sigMsg: $('#signalMsg'),
    summary: $('#summary'), timeline: $('#timeline'), legend: $('#legend'), perStim: $('#perStim'),
    endKicker: $('#endKicker'), endMsg: $('#endMsg'),
    btnCsv: $('#btnCsv'), btnJson: $('#btnJson'), btnRawCsv: $('#btnRawCsv'), btnShare: $('#btnShare'), btnNew: $('#btnNew')
  };

  const state = {
    bank: null, bankError: null, preload: null, preloadFailed: [],
    participant: '',
    stream: null, track: null, torch: { available: false, on: false }, camInfo: {},
    analyzer: new PPG.Analyzer(),
    loopOn: false, vfc: null, raf: null, tickTimer: null, uiTimer: 0,
    frames: 0, framesSince: 0, lastRes: null, readyStreak: 0, bpmShown: null, chan: 'r',
    wakeLock: null,
    exp: null, result: null, sensorGen: 0,
    // ---------- Imagen abstracta ----------
    session: null, from: 's4', palette: null, model: null, technique: 'manchas'
  };

  // ---------- Pantallas ----------
  function showScreen(id) {
    document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
    document.body.dataset.screen = id;
    window.scrollTo(0, 0);
    // El video vive en el recuadro de la pantalla 2 y fuera de él en el resto.
    if (id === 's2') el.slot.appendChild(el.video); else document.body.appendChild(el.video);
    if (state.stream && el.video.paused) el.video.play().catch(() => {});
  }

  // ---------- Fondo de ondas (decorativo) ----------
  (function bgWaves() {
    const c = $('#bgWaves'), ctx = c.getContext('2d');
    let w = 0, h = 0, t = 0;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    function size() { const d = Math.min(devicePixelRatio || 1, 2); w = c.width = innerWidth * d; h = c.height = innerHeight * d; }
    addEventListener('resize', size); size();
    function frame() {
      if (document.body.dataset.screen !== 's3' && !document.hidden) {
        ctx.clearRect(0, 0, w, h);
        for (let k = 0; k < 7; k++) {
          ctx.beginPath();
          for (let x = 0; x <= w; x += 8) {
            const u = x / w;
            const y = h * (0.15 + k * 0.11) +
              Math.sin(u * 6 + t * 0.6 + k) * 14 * (k + 1) * (devicePixelRatio || 1) * 0.35 * Math.sin(u * Math.PI) +
              Math.sin(u * 23 - t + k * 2) * 3;
            x ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
          }
          ctx.strokeStyle = `rgba(212,255,88,${0.05 + 0.025 * (k % 3)})`;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        t += reduce ? 0 : 0.012;
      }
      requestAnimationFrame(frame);
    }
    frame();
  })();

  // ---------- Banco de imágenes ----------
  async function loadBank() {
    try {
      const res = await fetch('images/bank.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const bank = await res.json();
      const imgs = bank.imagenes || [];
      const cats = {};
      imgs.forEach((i) => { cats[i.categoria] = (cats[i.categoria] || 0) + 1; });
      const catKeys = Object.keys(cats);
      if (imgs.length !== 20 || catKeys.length !== 5 || catKeys.some((k) => cats[k] !== 4)) {
        throw new Error('El banco debe tener exactamente 20 imágenes: 5 categorías × 4. Encontré ' + imgs.length + ' imágenes en ' + catKeys.length + ' categorías.');
      }
      state.bank = bank;
    } catch (e) {
      state.bankError = e.message || String(e);
    }
    if (state.bankError) {
      el.bankWarning.hidden = false;
      el.bankWarning.classList.add('bad');
      const proto = location.protocol === 'file:'
        ? ' Estás abriendo el archivo directamente (file://). Sirve la carpeta con un servidor (ver README).' : '';
      el.bankWarning.textContent = 'No se pudo cargar el banco de imágenes (images/bank.json): ' + state.bankError + proto;
      el.btnStart.disabled = true;
    }
  }

  function preloadImages() {
    const items = state.bank.imagenes;
    state.preloadFailed = [];
    state.preload = Promise.all(items.map((im) => new Promise((resolve) => {
      const i = new Image();
      i.onload = () => (i.decode ? i.decode().catch(() => {}).then(resolve) : resolve());
      i.onerror = () => { state.preloadFailed.push(im.id); resolve(); };
      i.src = im.archivo;
    })));
    return state.preload;
  }

  // ---------- Pantalla 1 ----------
  el.form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!state.bank) return;
    const code = el.code.value.trim().replace(/[^\w\-]/g, '').slice(0, 24);
    if (!code) { el.code.focus(); return; }
    state.participant = code;
    el.code.value = code;
    preloadImages();
    showScreen('s2');
    startSensor();
  });

  // ---------- Sensor: cámara + flash ----------
  function errorMessage(e) {
    const n = e && (e.name || e.code);
    if (n === 'insecure') return 'Esta página no se está sirviendo por HTTPS, así que el navegador bloquea la cámara. Ábrela mediante una dirección https:// (ver README: túnel o hosting estático) o desde localhost en la misma computadora.';
    if (n === 'unsupported') return 'Este navegador no ofrece acceso a la cámara (navigator.mediaDevices). Prueba con Chrome en Android o Safari reciente en iPhone, fuera de navegadores integrados en otras apps.';
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'El permiso de cámara fue denegado. Actívalo en los ajustes del sitio del navegador y pulsa «Reintentar cámara».';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'No se encontró una cámara utilizable en este dispositivo.';
    if (n === 'NotReadableError' || n === 'AbortError') return 'La cámara está en uso por otra aplicación o no se pudo iniciar. Ciérrala y pulsa «Reintentar cámara».';
    return 'No se pudo iniciar la cámara (' + (e && (e.message || e.name) || 'error desconocido') + ').';
  }

  async function tryTorch(track) {
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    state.torch = { available: !!('torch' in caps), on: false };
    if (!state.torch.available) return;
    for (let i = 0; i < 3 && !state.torch.on; i++) {
      try {
        await track.applyConstraints({ advanced: [{ torch: true }] });
        const st = track.getSettings ? track.getSettings() : {};
        state.torch.on = st.torch !== false;
      } catch (e) { await sleep(500); }
    }
  }

  async function startSensor() {
    stopSensor(false);
    const gen = ++state.sensorGen;
    el.sensorError.hidden = true; el.btnRetry.hidden = true;
    el.btnBegin.disabled = true; state.readyStreak = 0; state.bpmShown = null;
    renderSensor({ status: 'sin_dedo', quality: 0, covered: false }, 'Solicitando acceso a la cámara…');
    try {
      if (!window.isSecureContext) throw { name: 'insecure' };
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw { name: 'unsupported' };
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } }
      });
      if (gen !== state.sensorGen) { stream.getTracks().forEach((t) => t.stop()); return; }
      state.stream = stream;
      state.track = stream.getVideoTracks()[0];
      el.video.srcObject = stream;
      await el.video.play();
      await sleep(250);
      await tryTorch(state.track);
      const st = state.track.getSettings ? state.track.getSettings() : {};
      state.camInfo = { label: state.track.label || null, facingMode: st.facingMode || null, width: st.width || el.video.videoWidth, height: st.height || el.video.videoHeight, frameRate_solicitado: st.frameRate || null };
      state.track.addEventListener('ended', onTrackEnded);
    } catch (e) {
      el.sensorError.hidden = false; el.sensorError.classList.add('bad');
      el.sensorError.textContent = errorMessage(e);
      el.btnRetry.hidden = false;
      renderSensor({ status: 'sin_dedo', quality: 0, covered: false }, 'Sensor no disponible.');
      el.detail.textContent = 'No se muestra ninguna medición porque no hay cámara.';
      return;
    }
    requestWakeLock();
    state.analyzer.reset(); state.frames = 0; state.framesSince = performance.now();
    state.loopOn = true; scheduleFrame();
    state.tickTimer = setInterval(tick, 1000);
    uiLoop();

    const notes = [];
    if (state.camInfo.facingMode && state.camInfo.facingMode !== 'environment') notes.push('No se detectó cámara trasera (se está usando otra). En un celular, debería ser la trasera.');
    if (!state.torch.available) notes.push('Este navegador/dispositivo no permite encender el flash. Se puede intentar con luz ambiente fuerte, pero la lectura será menos fiable (en iPhone/Safari suele ser el caso).');
    else if (!state.torch.on) notes.push('No se pudo encender el flash. Revisa que ninguna otra app lo esté usando.');
    if (notes.length) { el.sensorError.hidden = false; el.sensorError.classList.remove('bad'); el.sensorError.textContent = notes.join(' '); }
    renderSensor({ status: 'sin_dedo', quality: 0, covered: false });
  }

  function onTrackEnded() {
    if (!state.stream) return;
    el.sensorError.hidden = false; el.sensorError.classList.add('bad');
    el.sensorError.textContent = 'La cámara se detuvo inesperadamente (otra app la tomó o se cerró el permiso).';
    if (state.exp && state.exp.running) { logEvent('camara_interrumpida'); finishExperiment(false, 'camara_interrumpida'); }
    else { stopSensor(false); el.btnRetry.hidden = false; el.btnBegin.disabled = true; }
  }

  function stopSensor(release = true) {
    state.loopOn = false;
    if (state.vfc && el.video.cancelVideoFrameCallback) { try { el.video.cancelVideoFrameCallback(state.vfc); } catch (e) {} }
    if (state.raf) cancelAnimationFrame(state.raf);
    state.vfc = state.raf = null;
    clearInterval(state.tickTimer); state.tickTimer = null;
    cancelAnimationFrame(state.uiTimer);
    if (state.track) { try { state.track.removeEventListener('ended', onTrackEnded); } catch (e) {} }
    if (state.stream) state.stream.getTracks().forEach((t) => { try { t.stop(); } catch (e) {} });  // apaga cámara y flash
    state.stream = null; state.track = null;
    try { el.video.pause(); el.video.srcObject = null; } catch (e) {}
    releaseWakeLock();
    if (release) state.analyzer.reset();
  }

  async function requestWakeLock() {
    try { if (navigator.wakeLock && !state.wakeLock) { state.wakeLock = await navigator.wakeLock.request('screen'); state.wakeLock.addEventListener('release', () => { state.wakeLock = null; }); } } catch (e) {}
  }
  function releaseWakeLock() { try { if (state.wakeLock) state.wakeLock.release(); } catch (e) {} state.wakeLock = null; }

  // ---------- Captura de fotogramas ----------
  const sc = document.createElement('canvas'); sc.width = sc.height = 24;
  const sctx = sc.getContext('2d', { willReadFrequently: true });

  function grab() {
    const vw = el.video.videoWidth, vh = el.video.videoHeight;
    if (!vw || !vh) return;
    const sw = vw * 0.5, sh = vh * 0.5;
    try {
      sctx.drawImage(el.video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, 24, 24);
      const d = sctx.getImageData(0, 0, 24, 24).data;
      let r = 0, g = 0, b = 0;
      for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
      const n = d.length / 4; r /= n; g /= n; b /= n;
      const t = performance.now();
      const cov = PPG.isCovered(r, g, b);
      state.analyzer.push(t, r, g, b, cov);
      state.frames++;
      const ex = state.exp;
      if (ex && ex.recording) {
        ex.raw.push({ t_ms: +(t - ex.t0).toFixed(2), r: +r.toFixed(3), g: +g.toFixed(3), b: +b.toFixed(3), dedo_cubre: cov, imagen_orden: ex.cur ? ex.cur.orden : null, imagen_id: ex.cur ? ex.cur.id : null });
      }
    } catch (e) { /* fotograma no disponible */ }
  }

  function scheduleFrame() {
    if (!state.loopOn) return;
    if (el.video.requestVideoFrameCallback) state.vfc = el.video.requestVideoFrameCallback(() => { grab(); scheduleFrame(); });
    else state.raf = requestAnimationFrame(() => { grab(); scheduleFrame(); });
  }

  // ---------- Estimación cada segundo ----------
  function tick() {
    const now = performance.now();
    const res = state.analyzer.analyze(now);
    state.lastRes = res;
    if (res.channel) state.chan = res.channel;

    if (res.status === 'ok') state.readyStreak++; else state.readyStreak = 0;
    if (res.bpm !== null) state.bpmShown = state.bpmShown === null ? res.bpm : state.bpmShown * 0.6 + res.bpm * 0.4;
    else if (!res.covered) state.bpmShown = null;

    const ex = state.exp;
    if (ex && ex.running) recordEstimate(res, now);

    if (document.body.dataset.screen === 's2') {
      renderSensor(res);
      const ready = state.readyStreak >= READY_STREAK;
      el.btnBegin.disabled = !ready;
      if (ready) el.gateHint.textContent = 'Señal estable. Mantén el dedo quieto y pulsa «Comenzar experimento».';
      else el.gateHint.textContent = 'El experimento solo puede comenzar cuando haya una señal de pulso estable. No se simula ni se inventa ninguna lectura.';
    } else if (ex && ex.running) renderHud(res);
  }

  function renderSensor(res, forcedMsg) {
    const map = {
      sin_dedo: ['bad', 'Sin señal: cubre la lente y el flash con la yema del dedo.'],
      estabilizando: ['warn', 'Dedo detectado. Estabilizando la lectura…'],
      insuficiente: ['warn', 'Calidad de lectura insuficiente. Quédate quieto, presiona suave y cubre lente y flash por completo.'],
      debil: ['warn', 'Señal débil. Casi lista: mantén el dedo quieto.'],
      ok: ['ok', 'Señal estable.']
    };
    const m = map[res.status] || map.sin_dedo;
    el.status.className = 'status ' + m[0];
    el.status.textContent = forcedMsg || m[1];
    el.bpm.textContent = state.bpmShown !== null && res.bpm !== null ? Math.round(state.bpmShown) : '—';
    el.qText.textContent = res.status === 'sin_dedo' ? '—' : (res.status === 'estabilizando' ? 'midiendo…' : res.quality + ' %');
    el.qBar.style.width = (res.status === 'estabilizando' ? Math.min(100, ((res.windowSeconds || 0) / 8) * 100) : (res.quality || 0)) + '%';
    el.qBar.style.background = res.status === 'ok' ? 'var(--acc)' : (res.status === 'sin_dedo' ? 'var(--bad)' : 'var(--warn)');
    const bits = [];
    if (res.status !== 'sin_dedo' && res.status !== 'estabilizando' && res.fps) bits.push(res.fps + ' fps');
    if (res.channel && res.status !== 'sin_dedo' && res.status !== 'estabilizando') bits.push('canal ' + res.channel.toUpperCase());
    bits.push(state.torch.on ? 'flash encendido' : (state.torch.available ? 'flash apagado' : 'flash no disponible'));
    if (res.status === 'estabilizando') bits.unshift((res.windowSeconds || 0).toFixed(0) + '/8 s');
    el.detail.textContent = state.stream ? bits.join(' · ') : '';
  }

  function renderHud(res) {
    const cls = res.status === 'ok' ? 'ok' : (res.status === 'sin_dedo' ? 'bad' : 'warn');
    el.dot.className = 'dot ' + cls;
    let msg = '';
    if (res.status === 'sin_dedo') msg = 'Señal perdida: vuelve a cubrir cámara y flash';
    else if (res.status === 'insuficiente') msg = 'Lectura de baja calidad';
    el.sigMsg.textContent = msg;
    el.sigMsg.classList.toggle('on', !!msg);
  }

  // ---------- Onda en pantalla ----------
  function drawWave(canvas, sig, color) {
    const ctx = canvas.getContext('2d'), W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = 'rgba(255,255,255,.08)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, H / 2); ctx.lineTo(W, H / 2); ctx.stroke();
    if (!sig || sig.length < 2) return;
    ctx.strokeStyle = color; ctx.lineWidth = Math.max(1.5, H / 70);
    ctx.lineJoin = 'round'; ctx.beginPath();
    for (let i = 0; i < sig.length; i++) {
      const x = (i / (sig.length - 1)) * W, y = H / 2 - (sig[i] / 3) * (H / 2 - 4);
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.stroke();
    const ly = H / 2 - (sig[sig.length - 1] / 3) * (H / 2 - 4);
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(W - 3, ly, Math.max(2.5, H / 40), 0, 7); ctx.fill();
  }

  function uiLoop() {
    let last = 0;
    const f = (t) => {
      if (!state.stream) return;
      if (t - last > 66) {
        last = t;
        const scr = document.body.dataset.screen;
        if (scr === 's2' || scr === 's3') {
          const sig = state.analyzer.displaySignal(performance.now(), state.chan, scr === 's2' ? 6 : 4);
          const ok = state.lastRes && state.lastRes.status === 'ok';
          drawWave(scr === 's2' ? el.waveS2 : el.waveS3, sig, ok ? '#d4ff58' : '#c9a35a');
        }
      }
      state.uiTimer = requestAnimationFrame(f);
    };
    state.uiTimer = requestAnimationFrame(f);
  }

  el.btnRetry.addEventListener('click', startSensor);
  el.btnBack.addEventListener('click', () => { stopSensor(); showScreen('s1'); });

  // ---------- Experimento ----------
  function shuffle(a) {
    const r = a.slice();
    for (let i = r.length - 1; i > 0; i--) {
      const buf = new Uint32Array(1); crypto.getRandomValues(buf);
      const j = buf[0] % (i + 1);
      [r[i], r[j]] = [r[j], r[i]];
    }
    return r;
  }

  const catName = (id) => (state.bank.categorias && state.bank.categorias[id]) || id;

  el.btnBegin.addEventListener('click', async () => {
    if (el.btnBegin.disabled) return;
    el.btnBegin.disabled = true;
    await state.preload;
    if (state.preloadFailed.length) {
      el.sensorError.hidden = false; el.sensorError.classList.add('bad');
      el.sensorError.textContent = 'No se pudieron cargar estas imágenes: ' + state.preloadFailed.join(', ') + '. Revisa images/bank.json y los archivos.';
      el.btnBegin.disabled = false;
      return;
    }
    runExperiment();
  });

  async function runExperiment() {
    const order = shuffle(state.bank.imagenes).map((im, i) => ({ ...im, orden: i + 1 }));
    const ex = state.exp = {
      order, running: false, recording: false, aborted: false, t0: null, t0Date: null,
      cur: null, estimates: [], raw: [], stimuli: [], events: [], prevCovered: true, rafId: null
    };
    el.imgA.className = 'layer'; el.imgB.className = 'layer'; el.imgA.removeAttribute('src'); el.imgB.removeAttribute('src');
    el.progress.textContent = '— / 20'; el.sigMsg.classList.remove('on');
    showScreen('s3');
    el.countdown.hidden = false;
    for (let n = COUNTDOWN_S; n > 0; n--) {
      if (ex.aborted) return;
      el.countdown.innerHTML = n + '<small>Mantén el dedo quieto sobre la cámara y el flash.<br>Mira la pantalla.</small>';
      await sleep(1000);
    }
    if (ex.aborted) return;
    el.countdown.hidden = true;
    ex.t0 = performance.now(); ex.t0Date = new Date();
    ex.running = true; ex.recording = true;
    ex.rafId = requestAnimationFrame(stimLoop);
    requestWakeLock();
  }

  let layerFlip = false;
  function showStimulus(ex, idx, now) {
    const im = ex.order[idx];
    const entry = { orden: im.orden, id: im.id, categoria: im.categoria, categoria_nombre: catName(im.categoria), archivo: im.archivo, inicio_ms: +(now - ex.t0).toFixed(2), inicio_iso: new Date(ex.t0Date.getTime() + (now - ex.t0)).toISOString(), fin_ms: null, fin_iso: null, duracion_ms: null };
    ex.stimuli.push(entry); ex.cur = entry;
    layerFlip = !layerFlip;
    const on = layerFlip ? el.imgA : el.imgB, off = layerFlip ? el.imgB : el.imgA;
    on.src = im.archivo; on.alt = '';
    on.classList.add('show'); off.classList.remove('show');
    el.progress.textContent = (idx + 1) + ' / ' + ex.order.length;
  }
  function closeStimulus(ex, now) {
    const c = ex.cur; if (!c || c.fin_ms !== null) return;
    c.fin_ms = +(now - ex.t0).toFixed(2); c.fin_iso = new Date(ex.t0Date.getTime() + (now - ex.t0)).toISOString();
    c.duracion_ms = +(c.fin_ms - c.inicio_ms).toFixed(2);
  }
  function stimLoop() {
    const ex = state.exp; if (!ex || !ex.running) return;
    const now = performance.now();
    const idx = Math.floor((now - ex.t0) / IMG_MS);
    if (idx >= ex.order.length) { finishExperiment(true); return; }
    if (!ex.cur || ex.cur.orden - 1 !== idx) {
      if (ex.cur) closeStimulus(ex, now);
      showStimulus(ex, idx, now);
    }
    ex.rafId = requestAnimationFrame(stimLoop);
  }

  function logEvent(tipo, extra) {
    const ex = state.exp; if (!ex || !ex.t0) return;
    const now = performance.now();
    ex.events.push({ tipo, tiempo_ms: +(now - ex.t0).toFixed(1), timestamp_iso: new Date(ex.t0Date.getTime() + (now - ex.t0)).toISOString(), imagen_orden: ex.cur ? ex.cur.orden : null, ...(extra || {}) });
  }

  function recordEstimate(res, now) {
    const ex = state.exp; if (!ex.recording || !ex.cur) return;
    // Eventos de pérdida/recuperación del dedo
    if (ex.prevCovered && !res.covered) logEvent('senal_perdida');
    if (!ex.prevCovered && res.covered) logEvent('dedo_recuperado');
    ex.prevCovered = res.covered;

    const elapsed = now - ex.t0;
    const winStartAbs = now - (res.windowSeconds || 0) * 1000;
    const spans = res.windowSeconds > 0 && (ex.t0 + ex.cur.inicio_ms) > winStartAbs + 50;
    // Fracción de la ventana de análisis que corresponde a la imagen actual (1 = toda; 0.5 = mitad es de la imagen anterior)
    const frac = res.windowSeconds > 0 ? Math.min(1, Math.max(0, (now - (ex.t0 + ex.cur.inicio_ms)) / (res.windowSeconds * 1000))) : null;
    ex.estimates.push({
      participante: state.participant,
      timestamp_iso: new Date(ex.t0Date.getTime() + elapsed).toISOString(),
      fecha_hora_local: localStamp(new Date(ex.t0Date.getTime() + elapsed)),
      tiempo_transcurrido_ms: Math.round(elapsed),
      bpm_estimado: res.bpm,
      bpm_espectral: res.bpmSpec,
      bpm_picos: res.bpmPeaks,
      calidad_pct: res.quality,
      calidad_estado: res.status,
      concentracion_espectral: res.conc,
      prominencia_pico: res.prominence === undefined ? null : res.prominence,
      metodos_coinciden: res.agree,
      canal: res.channel,
      amplitud_pulsatil: res.amplitude,
      saturacion: res.saturation,
      fps_ventana: res.fps,
      ventana_s: res.windowSeconds,
      dedo_detectado: res.covered,
      ventana_cruza_cambio_de_imagen: spans,
      fraccion_ventana_en_imagen_actual: frac === null ? null : +frac.toFixed(3),
      imagen_orden: ex.cur.orden,
      imagen_id: ex.cur.id,
      categoria: ex.cur.categoria
    });
  }

  // Detener
  el.btnStop.addEventListener('click', () => {
    const ex = state.exp;
    if (!ex) return;
    if (!ex.running) { ex.aborted = true; stopSensor(); state.exp = null; showScreen('s1'); return; }
    if (confirm('¿Detener la experiencia? Se guardarán los datos registrados hasta ahora.')) finishExperiment(false, 'detenido_por_el_participante');
  });

  document.addEventListener('visibilitychange', () => {
    const ex = state.exp;
    if (ex && ex.running) logEvent(document.hidden ? 'pagina_oculta' : 'pagina_visible');
    if (!document.hidden && state.stream) requestWakeLock();
  });

  function finishExperiment(completed, reason) {
    const ex = state.exp; if (!ex || !ex.running) return;
    ex.running = false; ex.recording = false;
    cancelAnimationFrame(ex.rafId);
    const now = performance.now();
    closeStimulus(ex, now);
    if (!completed) logEvent(reason || 'detenido');
    const torchInfo = { disponible: state.torch.available, encendido: state.torch.on };
    const camInfo = state.camInfo;
    stopSensor();   // apaga cámara y flash
    const end = new Date(ex.t0Date.getTime() + (now - ex.t0));
    state.result = {
      meta: {
        aplicacion: 'El cuerpo no cabe en un dato', version: APP_VERSION,
        participante: state.participant,
        fecha_hora_inicio_iso: ex.t0Date.toISOString(), fecha_hora_inicio_local: localStamp(ex.t0Date),
        fecha_hora_fin_iso: end.toISOString(),
        tiempo_total_ms: Math.round(now - ex.t0),
        estado: completed ? 'completa' : 'interrumpida', motivo: completed ? null : (reason || 'detenido'),
        imagenes_mostradas: ex.stimuli.length, imagenes_previstas: ex.order.length,
        duracion_imagen_s: IMG_SECONDS, transicion_ms: FADE_MS,
        orden_aleatorio_ids: ex.order.map((o) => o.id),
        banco_imagenes: { version: state.bank.version || null, descripcion: state.bank.descripcion || null, marcador_de_posicion: !!state.bank.marcador_de_posicion },
        sensor: { metodo: 'fotopletismografia (PPG) por camara + flash', flash: torchInfo, camara: camInfo, navegador: navigator.userAgent },
        procesamiento: { ...PPG.CFG, estimacion_cada_ms: 1000, nota: 'bpm_estimado es null cuando no hay dedo, la lectura se estabiliza o la calidad es insuficiente. Nunca se rellena ni se simula.' },
        aviso: 'Medicion experimental. No es un dispositivo medico. Las frecuencias no se interpretan como emociones.'
      },
      estimulos: ex.stimuli,
      estimaciones: ex.estimates,
      eventos: ex.events,
      senal_cruda: ex.raw
    };
    renderResults(completed);
    showScreen('s4');
  }

  // ---------- Resultados ----------
  function localStamp(d) {
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  const mmss = (ms) => { const s = Math.round(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

  function median(a) { const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }

  function renderResults(completed) {
    const r = state.result, m = r.meta;
    el.endKicker.textContent = completed ? 'Sesión completa' : 'Sesión interrumpida';
    el.endMsg.textContent = completed
      ? 'Terminaste las 20 imágenes. La cámara y el flash se apagaron. Tus datos están listos para descargar.'
      : 'La experiencia se detuvo. La cámara y el flash se apagaron; se conservaron los datos registrados hasta ese momento.';
    const valid = r.estimaciones.filter((e) => e.bpm_estimado !== null);
    const bpms = valid.map((e) => e.bpm_estimado);
    const rows = [
      ['Participante', m.participante],
      ['Fecha y hora', m.fecha_hora_inicio_local],
      ['Duración', mmss(m.tiempo_total_ms)],
      ['Imágenes vistas', m.imagenes_mostradas + ' de ' + m.imagenes_previstas],
      ['Estimaciones', r.estimaciones.length + ' (' + valid.length + ' con lectura)'],
      ['Rango observado', bpms.length ? Math.round(Math.min(...bpms)) + '–' + Math.round(Math.max(...bpms)) + ' BPM' : 'sin lecturas'],
      ['Pérdidas de señal', String(r.eventos.filter((e) => e.tipo === 'senal_perdida').length)],
      ['Muestras de cámara', String(r.senal_cruda.length)]
    ];
    el.summary.innerHTML = rows.map(([k, v]) => '<div><dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd></div>').join('');

    el.perStim.innerHTML = r.estimulos.map((s) => {
      const es = r.estimaciones.filter((e) => e.imagen_orden === s.orden);
      const v = es.filter((e) => e.bpm_estimado !== null).map((e) => e.bpm_estimado);
      const vals = v.length ? 'mín ' + Math.round(Math.min(...v)) + ' · med ' + Math.round(median(v)) + ' · máx ' + Math.round(Math.max(...v)) : 'sin lectura';
      return '<div class="row"><img src="' + esc(s.archivo) + '" alt=""><div><div class="n">' + String(s.orden).padStart(2, '0') + ' · ' + esc(s.id) + '</div>' +
        '<div class="cat" style="color:' + (CAT_COLORS[s.categoria] || '#999') + '">' + esc(s.categoria_nombre) + '</div></div>' +
        '<div class="vals">' + vals + '<br><span>' + v.length + '/' + es.length + ' lecturas</span></div></div>';
    }).join('');

    const cats = {}; r.estimulos.forEach((s) => { cats[s.categoria] = s.categoria_nombre; });
    el.legend.innerHTML = Object.keys(cats).map((k) => '<span><i style="background:' + (CAT_COLORS[k] || '#999') + '"></i>' + esc(cats[k]) + '</span>').join('');
    requestAnimationFrame(() => drawTimeline());
    el.btnShare.hidden = !(navigator.canShare && navigator.share && navigator.canShare({ files: [new File(['x'], 'x.txt', { type: 'text/plain' })] }));
  }

  function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  function drawTimeline() {
    const r = state.result; if (!r) return;
    const c = el.timeline, d = Math.min(devicePixelRatio || 1, 2);
    const W = c.clientWidth, H = c.clientHeight;
    c.width = W * d; c.height = H * d;
    const ctx = c.getContext('2d'); ctx.scale(d, d); ctx.clearRect(0, 0, W, H);
    const total = Math.max(r.meta.tiempo_total_ms, 1);
    const padL = 34, padR = 6, padT = 14, padB = 16, pw = W - padL - padR, ph = H - padT - padB;
    const X = (ms) => padL + (ms / total) * pw;
    r.estimulos.forEach((s, i) => {
      const x0 = X(s.inicio_ms), x1 = X(s.fin_ms !== null ? s.fin_ms : total);
      ctx.fillStyle = i % 2 ? 'rgba(255,255,255,.045)' : 'rgba(255,255,255,.015)'; ctx.fillRect(x0, padT, x1 - x0, ph);
      ctx.fillStyle = CAT_COLORS[s.categoria] || '#999'; ctx.fillRect(x0, 4, Math.max(1, x1 - x0 - 1), 3);
      ctx.fillStyle = 'rgba(255,255,255,.35)'; ctx.font = '9px ui-monospace,monospace'; ctx.textAlign = 'center';
      ctx.fillText(String(s.orden), (x0 + x1) / 2, H - 4);
    });
    const pts = r.estimaciones.filter((e) => e.bpm_estimado !== null);
    if (!pts.length) {
      ctx.fillStyle = 'rgba(255,255,255,.55)'; ctx.font = '13px system-ui,sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('Sin lecturas confiables en esta sesión', W / 2, H / 2); return;
    }
    let lo = Math.min(...pts.map((e) => e.bpm_estimado)) - 5, hi = Math.max(...pts.map((e) => e.bpm_estimado)) + 5;
    if (hi - lo < 20) { const mid = (hi + lo) / 2; lo = mid - 10; hi = mid + 10; }
    const Y = (v) => padT + (1 - (v - lo) / (hi - lo)) * ph;
    ctx.fillStyle = 'rgba(255,255,255,.4)'; ctx.font = '10px ui-monospace,monospace'; ctx.textAlign = 'right';
    ctx.fillText(Math.round(hi), padL - 5, padT + 8); ctx.fillText(Math.round(lo), padL - 5, padT + ph);
    ctx.strokeStyle = '#e8ebee'; ctx.lineWidth = 1.4; ctx.lineJoin = 'round';
    let prev = null; ctx.beginPath();
    r.estimaciones.forEach((e) => {
      if (e.bpm_estimado === null) { prev = null; return; }
      const x = X(e.tiempo_transcurrido_ms), y = Y(e.bpm_estimado);
      if (prev && e.tiempo_transcurrido_ms - prev <= 1500) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      prev = e.tiempo_transcurrido_ms;
    });
    ctx.stroke();
    pts.forEach((e) => {
      const x = X(e.tiempo_transcurrido_ms), y = Y(e.bpm_estimado);
      ctx.beginPath(); ctx.arc(x, y, 2.2, 0, 7);
      if (e.calidad_estado === 'ok') { ctx.fillStyle = '#d4ff58'; ctx.fill(); } else { ctx.strokeStyle = '#ffb347'; ctx.lineWidth = 1; ctx.stroke(); }
    });
  }
  addEventListener('resize', () => { if (document.body.dataset.screen === 's4') drawTimeline(); });

  // ---------- Exportación ----------
  const BOM = '﻿';
  function csvCell(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    const s = String(v);
    return /[",\n\r;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function toCsv(rows, cols) {
    return BOM + cols.join(',') + '\n' + rows.map((r) => cols.map((c) => csvCell(r[c])).join(',')).join('\n') + '\n';
  }
  function baseName() {
    const m = state.result.meta, d = new Date(m.fecha_hora_inicio_iso), p = (n) => String(n).padStart(2, '0');
    return 'cuerpo-dato_' + m.participante + '_' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }
  const EST_COLS = ['participante', 'timestamp_iso', 'fecha_hora_local', 'tiempo_transcurrido_ms', 'bpm_estimado', 'bpm_espectral', 'bpm_picos', 'calidad_pct', 'calidad_estado', 'concentracion_espectral', 'prominencia_pico', 'metodos_coinciden', 'canal', 'amplitud_pulsatil', 'saturacion', 'fps_ventana', 'ventana_s', 'dedo_detectado', 'ventana_cruza_cambio_de_imagen', 'fraccion_ventana_en_imagen_actual', 'imagen_orden', 'imagen_id', 'categoria'];
  const RAW_COLS = ['participante', 't_ms', 'r', 'g', 'b', 'dedo_cubre', 'imagen_orden', 'imagen_id', 'categoria'];

  function buildFiles() {
    const r = state.result, base = baseName();
    const catById = {}; r.estimulos.forEach((s) => { catById[s.id] = s.categoria; });
    const raw = r.senal_cruda.map((x) => ({ participante: r.meta.participante, ...x, categoria: x.imagen_id ? catById[x.imagen_id] : null }));
    return [
      { name: base + '_lecturas.csv', type: 'text/csv', data: toCsv(r.estimaciones, EST_COLS) },
      { name: base + '_sesion.json', type: 'application/json', data: JSON.stringify(r, null, 2) },
      { name: base + '_senal-cruda.csv', type: 'text/csv', data: toCsv(raw, RAW_COLS) }
    ];
  }
  function download(f) {
    const blob = new Blob([f.data], { type: f.type + ';charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  el.btnCsv.addEventListener('click', () => download(buildFiles()[0]));
  el.btnJson.addEventListener('click', () => download(buildFiles()[1]));
  el.btnRawCsv.addEventListener('click', () => download(buildFiles()[2]));
  el.btnShare.addEventListener('click', async () => {
    try {
      const files = buildFiles().map((f) => new File([f.data], f.name, { type: f.type }));
      await navigator.share({ files, title: 'El cuerpo no cabe en un dato · ' + state.result.meta.participante });
    } catch (e) { /* cancelado */ }
  });
  el.btnNew.addEventListener('click', () => {
    if (!confirm('¿Iniciar una nueva sesión? Asegúrate de haber descargado tus datos: se borrarán de esta página.')) return;
    state.exp = null; state.result = null;
    el.code.value = ''; el.consent.checked = false;
    showScreen('s1');
  });

  // ---------- Pantalla 5 · Composición generativa (generative.js + p5.js) ----------
  const comp = { api: null, session: null, from: 's1', variation: 0 };
  const ce = {
    host: $('#compHost'), warn: $('#compWarn'), mapping: $('#compMapping'), stats: $('#compStats'), seed: $('#compSeed'),
    play: $('#btnPlay'), png: $('#btnPng'), svg: $('#btnSvg'), vari: $('#btnVar'), orig: $('#btnOrig'), back: $('#btnCompBack'),
    kicker: $('#compKicker'), btnCompose: $('#btnCompose'), btnLoad: $('#btnLoadJson'), file: $('#fileJson'), loadMsg: $('#loadMsg')
  };

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('No se pudo cargar ' + src));
      document.head.appendChild(s);
    });
  }
  async function ensureGenerative() {
    if (!window.p5) await loadScript('lib/p5.min.js');
    if (!window.GEN) await loadScript('generative.js');
  }

  async function openComposition(session, from) {
    ce.loadMsg.hidden = true;
    try { await ensureGenerative(); } catch (e) { ce.loadMsg.hidden = false; ce.loadMsg.textContent = e.message + '. Revisa que lib/p5.min.js esté junto a index.html.'; return; }
    const v = GEN.validateSession(session);
    if (!v.ok) { ce.loadMsg.hidden = false; ce.loadMsg.textContent = 'No se puede dibujar esta sesión: ' + v.errors.join(' '); return; }
    if (comp.api) { comp.api.destroy(); comp.api = null; }
    ce.host.innerHTML = '';
    comp.session = session; comp.from = from; comp.variation = 0;
    const urlSeed = new URLSearchParams(location.search).get('seed');
    showScreen('s5');
    try {
      comp.api = GEN.renderComposition(session, ce.host, { variationSeed: urlSeed || '', onPlayEnd: () => { ce.play.textContent = 'Reproducir sesión'; } });
      if (urlSeed) { comp.variation = -1; }
      await comp.api.ready;
    } catch (e) {
      ce.warn.hidden = false; ce.warn.classList.add('bad'); ce.warn.textContent = 'Error al dibujar: ' + e.message; return;
    }
    const w = comp.api.warnings;
    ce.warn.classList.remove('bad');
    ce.warn.hidden = !w.length; ce.warn.innerHTML = w.map(esc).join('<br>');
    ce.kicker.textContent = session.meta && session.meta.sintetico ? 'Composición generativa · datos sintéticos' : 'Composición generativa';
    ce.mapping.innerHTML = GEN.MAPPING.descriptions.map((d) => '<li>' + esc(d) + '</li>').join('');
    const st = comp.api.params.stats;
    ce.stats.textContent = 'Esta sesión: ' + st.estimacionesValidas + ' de ' + st.estimaciones + ' estimaciones con lectura válida · rango ' +
      (st.bpmMin === null ? 'sin lecturas' : Math.round(st.bpmMin) + '–' + Math.round(st.bpmMax) + ' BPM (la escala radial es relativa a este rango)') + ' · canal ' + (st.canal || 'r').toUpperCase() + '.';
    updateSeedLine();
    ce.play.textContent = 'Reproducir sesión';
  }
  function updateSeedLine() {
    const urlSeed = new URLSearchParams(location.search).get('seed');
    ce.orig.hidden = comp.variation === 0 && !urlSeed;
    ce.seed.textContent = comp.variation > 0 ? 'Variación n.º ' + comp.variation + ' (solo cambia el temblor con semilla; los datos son los mismos).'
      : (urlSeed ? 'Variación «' + urlSeed + '» desde la dirección.' : 'Versión determinista: la misma sesión siempre produce esta misma imagen.');
  }

  if (ce.btnCompose) ce.btnCompose.addEventListener('click', () => state.result && openComposition(state.result, 's4'));
  ce.btnLoad.addEventListener('click', () => ce.file.click());
  async function loadSessionFile(file) {
    ce.loadMsg.hidden = true;
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      await openComposition(data, 's1');
    } catch (e) {
      ce.loadMsg.hidden = false;
      ce.loadMsg.textContent = 'No se pudo leer «' + file.name + '»: ' + (e instanceof SyntaxError ? 'no es un JSON válido.' : e.message);
      showScreen('s1');
    }
  }
  ce.file.addEventListener('change', () => { const f = ce.file.files[0]; ce.file.value = ''; loadSessionFile(f); });
  ce.back.addEventListener('click', () => { if (comp.api) comp.api.stop(); showScreen(comp.from === 's4' && state.result ? 's4' : 's1'); });
  ce.play.addEventListener('click', () => {
    if (!comp.api) return;
    if (ce.play.textContent.startsWith('Detener')) { comp.api.stop(); ce.play.textContent = 'Reproducir sesión'; }
    else { comp.api.play(); ce.play.textContent = 'Detener reproducción'; }
  });
  ce.png.addEventListener('click', async () => { if (!comp.api) return; ce.png.disabled = true; try { await comp.api.exportPNG(3000, 3000); } catch (e) { alert(e.message); } ce.png.disabled = false; });
  ce.svg.addEventListener('click', () => comp.api && comp.api.exportSVG());
  ce.vari.addEventListener('click', () => { if (!comp.api) return; comp.variation = Math.max(0, comp.variation) + 1; comp.api.setVariation('v' + comp.variation); ce.play.textContent = 'Reproducir sesión'; updateSeedLine(); });
  ce.orig.addEventListener('click', () => { if (!comp.api) return; comp.variation = 0; comp.api.setVariation(''); history.replaceState(null, '', location.pathname); updateSeedLine(); });
  $('#btnAbstractFromComposition').addEventListener('click', () => comp.session && openAbstract(comp.session, 's5'));
  // Arrastrar y soltar un JSON sobre la página
  addEventListener('dragover', (e) => { if (document.body.dataset.screen === 's5' || document.body.dataset.screen === 's1') { e.preventDefault(); document.body.classList.add('dragging'); } });
  addEventListener('dragleave', () => document.body.classList.remove('dragging'));
  addEventListener('drop', (e) => { document.body.classList.remove('dragging'); const f = e.dataTransfer && e.dataTransfer.files[0]; if (f && /json$/i.test(f.name)) { e.preventDefault(); loadSessionFile(f); } });

  addEventListener('pagehide', () => stopSensor());

  // ---------- Pantalla 6 · Imagen Abstracta ----------
  const abstract = { session: null, from: 's4', palette: null, model: null, technique: 'manchas' };
  const ae = {
    canvas: $('#abstractHost'), warn: $('#abstractWarn'), mapping: $('#abstractMapping'), stats: $('#abstractStats'),
    manchas: $('#btnAbstractManchas'), campo: $('#btnAbstractCampo'), particulas: $('#btnAbstractParticulas'),
    png: $('#btnAbstractPng'), back: $('#btnAbstractBack')
  };

  async function ensureAbstract() {
    if (!window.ABS) await loadScript('abstract.js');
  }

  async function openAbstract(session, from) {
    ae.warn.hidden = true;
    try {
      await ensureAbstract();
      if (!abstract.palette) abstract.palette = await ABS.paletteFromBank('images/bank.json', ABS.MAPPING.paletteSize);
    } catch (e) {
      ae.warn.hidden = false; ae.warn.classList.add('bad'); ae.warn.textContent = e.message; return;
    }

    abstract.session = session;
    abstract.from = from;
    abstract.technique = 'manchas';
    abstract.model = ABS.buildModel(session, abstract.palette);
    showScreen('s6');
    drawAbstract();

    ae.mapping.innerHTML = ABS.MAPPING.descriptions.map((d) => '<li>' + esc(d) + '</li>').join('');
    const valid = (session.estimaciones || []).filter((e) => e && e.bpm_estimado !== null);
    ae.stats.textContent = 'Esta sesión: ' + valid.length + ' estimaciones con lectura válida. ' +
      'Técnica actual: ' + abstract.technique + '. El avance y la reproducción no corresponden a una medición emocional.';
  }

  function drawAbstract() {
    if (!abstract.model) return;
    ae.warn.hidden = true;
    const size = 720;
    ae.canvas.width = ae.canvas.height = size;
    try {
      const buf = ABS.render(abstract.model, abstract.technique, size);
      const rgba = ABS.toRGBA8(buf);
      ae.canvas.getContext('2d').putImageData(new ImageData(rgba, size, size), 0, 0);
      ae.stats.textContent = 'Esta sesión: ' + abstract.model.slots.length + ' imágenes vistas · técnica ' + abstract.technique + '. Los huecos con menos lecturas pesan menos; nunca se inventan datos.';
    } catch (e) {
      ae.warn.hidden = false; ae.warn.classList.add('bad'); ae.warn.textContent = 'Error al dibujar la imagen abstracta: ' + e.message;
    }
  }

  function setAbstractTechnique(technique) {
    abstract.technique = technique;
    [ae.manchas, ae.campo, ae.particulas].forEach((b) => b.classList.remove('primary'));
    ({ manchas: ae.manchas, campo: ae.campo, particulas: ae.particulas }[technique]).classList.add('primary');
    drawAbstract();
  }

  $('#btnAbstract').addEventListener('click', () => state.result && openAbstract(state.result, 's4'));
  ae.manchas.addEventListener('click', () => setAbstractTechnique('manchas'));
  ae.campo.addEventListener('click', () => setAbstractTechnique('campo'));
  ae.particulas.addEventListener('click', () => setAbstractTechnique('particulas'));
  ae.png.addEventListener('click', () => {
    if (!abstract.model) return;
    ae.canvas.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'cuerpo-dato_imagen-abstracta_' + abstract.technique + '.png';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }, 'image/png');
  });
  ae.back.addEventListener('click', () => showScreen(abstract.from === 's5' ? 's5' : (abstract.from === 's4' && state.result ? 's4' : 's1')));

  loadBank();
})();
