/* ppg.js — Estimación de pulso por fotopletismografía (PPG) con cámara + flash.
 *
 * Módulo sin dependencias; funciona en el navegador (window.PPG) y en Node (require).
 *
 * Entrada: por cada fotograma, el promedio de R, G, B de una región central.
 * Salida: cada ~1 s, una estimación de BPM sobre una ventana deslizante de hasta 10 s,
 *         con un indicador de calidad. NUNCA devuelve un BPM si la calidad es insuficiente
 *         o si no hay dedo cubriendo la cámara.
 *
 * Método:
 *   1. Se toma la ventana más reciente en la que el dedo cubre la cámara.
 *   2. Se remuestrea cada canal (R y G) a 30 Hz uniformes (los fotogramas llegan con jitter).
 *   3. Filtro pasa-banda sencillo: se resta la media móvil de 1.5 s (quita deriva)
 *      y se suaviza con media móvil de 5 muestras. Se invierte el signo (más sangre = menos luz).
 *   4. Espectro (DFT con ventana de Hann) entre 0.7 y 3.0 Hz (42–180 BPM). El pico da el BPM.
 *   5. Verificación cruzada: detección de picos en el dominio del tiempo (mediana de intervalos).
 *   6. Calidad = concentración de potencia alrededor del pico (0–1), penalizada si
 *      el método de picos no coincide. Se elige el canal (R o G) con mejor calidad.
 *   7. Solo se devuelve un BPM si espectro y picos coinciden, la concentración es suficiente
 *      y el pico es prominente respecto del resto del espectro (descarta ruido).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PPG = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Parámetros ajustables ---------------------------------------------------
  const CFG = {
    FS: 30,               // frecuencia de remuestreo (Hz)
    WINDOW_S: 10,         // ventana máxima de análisis (s)
    MIN_WINDOW_S: 8,      // ventana mínima para producir una estimación (s)
    SETTLE_MS: 400,       // se ignora este tiempo tras colocar el dedo (transitorio)
    F_MIN: 0.7,           // 42 BPM
    F_MAX: 3.0,           // 180 BPM
    F_STEP: 0.01,         // resolución del espectro (0.6 BPM)
    PEAK_BAND_HZ: 0.2,    // semiancho de banda alrededor del pico para medir concentración
    Q_OK: 0.55,           // puntaje mínimo para estado "ok"
    Q_WEAK: 0.40,         // puntaje mínimo para estado "debil"
    PROM_OK: 10,          // prominencia mínima del pico espectral (pico / mayor potencia fuera de él) para "ok"
    PROM_WEAK: 6,        // idem para "debil"
    MIN_AC: 0.05,         // amplitud pulsátil mínima (unidades de 0–255)
    MAX_SAT_FRAC: 0.2,    // fracción máxima de fotogramas saturados (>=250) por canal
    MAX_GAP_MS: 400,      // hueco máximo tolerable entre fotogramas
    COVER_R_MIN: 50,      // R mínimo para considerar dedo cubriendo la cámara
    COVER_RATIO: 1.3,     // R debe superar a G y B en este factor
    KEEP_MS: 16000
  };

  function isCovered(r, g, b) {
    return r >= CFG.COVER_R_MIN && r > g * CFG.COVER_RATIO && r > b * CFG.COVER_RATIO;
  }

  // Utilidades numéricas ----------------------------------------------------
  function movAvg(x, w) {
    const n = x.length, out = new Float64Array(n), c = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) c[i + 1] = c[i] + x[i];
    const h = Math.floor(w / 2);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - h), b = Math.min(n, i + h + 1);
      out[i] = (c[b] - c[a]) / (b - a);
    }
    return out;
  }

  function std(x) {
    let m = 0; for (let i = 0; i < x.length; i++) m += x[i]; m /= x.length;
    let s = 0; for (let i = 0; i < x.length; i++) s += (x[i] - m) * (x[i] - m);
    return Math.sqrt(s / x.length);
  }

  // Remuestreo lineal a rejilla uniforme. ts en ms.
  function resample(ts, vs, fs, tStart, n) {
    const out = new Float64Array(n);
    let j = 0, maxGap = 0;
    for (let k = 0; k < n; k++) {
      const t = tStart + (k * 1000) / fs;
      while (j < ts.length - 2 && ts[j + 1] < t) j++;
      const t0 = ts[j], t1 = ts[j + 1];
      if (t1 - t0 > maxGap && t >= t0 && t <= t1) maxGap = t1 - t0;
      const a = t1 === t0 ? 0 : Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
      out[k] = vs[j] + a * (vs[j + 1] - vs[j]);
    }
    return { x: out, maxGap };
  }

  // Quita deriva, suaviza e invierte el signo. Devuelve señal normalizada y amplitud (desv. est. en unidades originales).
  function preprocess(x) {
    const base = movAvg(x, Math.round(1.5 * CFG.FS));
    const d = new Float64Array(x.length);
    for (let i = 0; i < x.length; i++) d[i] = x[i] - base[i];
    const sm = movAvg(d, 5);
    const edge = Math.round(0.5 * CFG.FS);               // recorte de bordes (distorsión de la media móvil)
    const core = sm.subarray(edge, sm.length - edge);
    const s = std(core);
    const z = new Float64Array(sm.length);
    for (let i = 0; i < sm.length; i++) z[i] = s > 0 ? -sm[i] / s : 0;
    return { z, amp: s, edge };
  }

  function spectrum(z, fs) {
    const n = z.length;
    const w = new Float64Array(n);
    let m = 0; for (let i = 0; i < n; i++) m += z[i]; m /= n;
    for (let i = 0; i < n; i++) w[i] = (z[i] - m) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
    const K = Math.round((CFG.F_MAX - CFG.F_MIN) / CFG.F_STEP) + 1;
    const freqs = new Float64Array(K), pow = new Float64Array(K);
    for (let k = 0; k < K; k++) {
      const f = CFG.F_MIN + k * CFG.F_STEP;
      const om = (2 * Math.PI * f) / fs;
      let re = 0, im = 0;
      for (let i = 0; i < n; i++) { re += w[i] * Math.cos(om * i); im -= w[i] * Math.sin(om * i); }
      freqs[k] = f; pow[k] = re * re + im * im;
    }
    return { freqs, pow };
  }

  function findPeaks(z, minDist) {
    const peaks = [];
    for (let i = 1; i < z.length - 1; i++) {
      if (z[i] > 0.1 && z[i] >= z[i - 1] && z[i] > z[i + 1]) {
        const last = peaks.length - 1;
        if (last >= 0 && i - peaks[last] < minDist) { if (z[i] > z[peaks[last]]) peaks[last] = i; }
        else peaks.push(i);
      }
    }
    return peaks;
  }

  function median(a) {
    const s = a.slice().sort((p, q) => p - q), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  // Estima BPM de una señal ya preprocesada (z recortada).
  function estimate(zFull, edge, fs) {
    const z = zFull.subarray(edge, zFull.length - edge);
    const { freqs, pow } = spectrum(z, fs);
    let total = 0, kMax = 0;
    for (let k = 0; k < pow.length; k++) { total += pow[k]; if (pow[k] > pow[kMax]) kMax = k; }
    if (!(total > 0)) return null;

    // Corrección de armónico: si hay potencia comparable en f/2, ese es el fundamental.
    const fHalf = freqs[kMax] / 2;
    if (fHalf >= CFG.F_MIN) {
      const kh = Math.round((fHalf - CFG.F_MIN) / CFG.F_STEP);
      let kb = kh;
      for (let k = Math.max(0, kh - 2); k <= Math.min(pow.length - 1, kh + 2); k++) if (pow[k] > pow[kb]) kb = k;
      if (pow[kb] > 0.5 * pow[kMax]) kMax = kb;
    }
    const fPeak = freqs[kMax];
    let inBand = 0, other = 0;
    for (let k = 0; k < pow.length; k++) {
      const df = Math.abs(freqs[k] - fPeak);
      if (df <= CFG.PEAK_BAND_HZ) inBand += pow[k];
      // Prominencia: mayor potencia fuera del pico y fuera del segundo armónico (2f) y del subarmónico (f/2)
      const nearHarm = Math.abs(freqs[k] - 2 * fPeak) <= CFG.PEAK_BAND_HZ + 0.1 || Math.abs(freqs[k] - fPeak / 2) <= CFG.PEAK_BAND_HZ + 0.1;
      if (df > CFG.PEAK_BAND_HZ + 0.1 && !nearHarm && pow[k] > other) other = pow[k];
    }
    const conc = inBand / total;
    const prom = other > 0 ? pow[kMax] / other : 99;
    const bpmSpec = fPeak * 60;

    // Verificación cruzada en el dominio del tiempo
    const minDist = Math.max(3, Math.round((0.6 * fs) / fPeak));
    const peaks = findPeaks(z, minDist);
    let bpmPeaks = null;
    if (peaks.length >= 5) {
      const ibi = [];
      for (let i = 1; i < peaks.length; i++) {
        const d = (peaks[i] - peaks[i - 1]) / fs;
        if (d >= 0.33 && d <= 1.5) ibi.push(d);
      }
      if (ibi.length >= 4) bpmPeaks = 60 / median(ibi);
    }
    const agree = bpmPeaks !== null && Math.abs(bpmPeaks - bpmSpec) <= Math.max(6, 0.08 * bpmSpec);
    const score = conc * (agree ? 1 : 0.75);
    return { bpmSpec, bpmPeaks, conc, agree, score, prom, nPeaks: peaks.length };
  }

  // Analizador de flujo continuo ---------------------------------------------
  function Analyzer() { this.samples = []; }

  Analyzer.prototype.reset = function () { this.samples = []; };

  Analyzer.prototype.push = function (t, r, g, b, cov) {
    this.samples.push({ t: t, r: r, g: g, b: b, cov: cov });
    const cut = t - CFG.KEEP_MS;
    while (this.samples.length && this.samples[0].t < cut) this.samples.shift();
  };

  // Localiza la ventana contigua en la que el dedo cubre la cámara. Tolera parpadeos de < 3 fotogramas.
  Analyzer.prototype._tail = function () {
    const s = this.samples;
    if (s.length < 3) return null;
    const lastN = s.slice(-3).filter(function (p) { return p.cov; }).length;
    if (lastN < 2) return null;
    let miss = 0, startIdx = s.length - 1;
    for (let i = s.length - 1; i >= 0; i--) {
      if (s[i].cov) { miss = 0; startIdx = i; }
      else { miss++; if (miss >= 3) break; }
    }
    return startIdx;
  };

  Analyzer.prototype.analyze = function (now) {
    const s = this.samples;
    const base = { status: 'sin_dedo', bpm: null, bpmSpec: null, bpmPeaks: null, quality: 0, conc: null,
      agree: null, channel: null, amplitude: null, nPeaks: null, windowSeconds: 0, saturation: null, fps: null, covered: false };
    if (!s.length || now - s[s.length - 1].t > 1500) return base;
    const startIdx = this._tail();
    if (startIdx === null) return base;
    base.covered = true;

    const winStart = Math.max(s[startIdx].t + CFG.SETTLE_MS, now - CFG.WINDOW_S * 1000);
    const span = (now - winStart) / 1000;
    base.windowSeconds = Math.max(0, Math.round(span * 10) / 10);
    if (span < CFG.MIN_WINDOW_S) { base.status = 'estabilizando'; return base; }

    const win = s.filter(function (p) { return p.t >= winStart; });
    if (win.length < span * 10) { base.status = 'insuficiente'; return base; }   // menos de ~10 fps
    base.fps = Math.round((win.length / span) * 10) / 10;
    const ts = win.map(function (p) { return p.t; });
    const n = Math.floor(span * CFG.FS);

    let best = null;
    ['r', 'g'].forEach(function (ch) {
      const vals = win.map(function (p) { return p[ch]; });
      const sat = vals.filter(function (v) { return v >= 250; }).length / vals.length;
      const rs = resample(ts, vals, CFG.FS, winStart, n);
      const pp = preprocess(rs.x);
      let est = null;
      if (sat <= CFG.MAX_SAT_FRAC && pp.amp >= CFG.MIN_AC) est = estimate(pp.z, pp.edge, CFG.FS);
      let score = est ? est.score : 0;
      if (rs.maxGap > CFG.MAX_GAP_MS) score *= 0.5;
      const cand = { ch: ch, est: est, score: score, sat: sat, amp: pp.amp };
      if (!best || cand.score > best.score || (best.est === null && cand.est !== null)) best = cand;
    });

    base.saturation = Math.round(best.sat * 100) / 100;
    base.amplitude = Math.round(best.amp * 1000) / 1000;
    base.channel = best.ch;
    if (!best.est) { base.status = 'insuficiente'; return base; }

    base.bpmSpec = Math.round(best.est.bpmSpec * 10) / 10;
    base.bpmPeaks = best.est.bpmPeaks === null ? null : Math.round(best.est.bpmPeaks * 10) / 10;
    base.conc = Math.round(best.est.conc * 1000) / 1000;
    base.agree = best.est.agree;
    base.prominence = Math.round(Math.min(99, best.est.prom) * 10) / 10;
    base.nPeaks = best.est.nPeaks;
    base.quality = Math.round(Math.min(1, best.score / 0.8) * 100);
    // Solo se entrega un BPM si ambos métodos (espectro y picos) coinciden y el pico destaca del ruido.
    const prom = best.est.prom;
    if (best.est.agree && best.score >= CFG.Q_OK && prom >= CFG.PROM_OK) base.status = 'ok';
    else if (best.est.agree && best.score >= CFG.Q_WEAK && prom >= CFG.PROM_WEAK) base.status = 'debil';
    else base.status = 'insuficiente';
    if (base.status === 'ok' || base.status === 'debil') base.bpm = base.bpmSpec;
    return base;
  };

  // Señal filtrada reciente para dibujar la onda en pantalla (no se usa para medir).
  Analyzer.prototype.displaySignal = function (now, channel, seconds) {
    const s = this.samples;
    if (s.length < 10 || now - s[s.length - 1].t > 1000) return null;
    if (this._tail() === null) return null;
    const total = seconds + 1;
    const start = now - total * 1000;
    const win = s.filter(function (p) { return p.t >= start; });
    if (win.length < 20) return null;
    const ch = channel || 'r';
    const n = Math.floor(((now - win[0].t) / 1000) * CFG.FS);
    if (n < 40) return null;
    const rs = resample(win.map(function (p) { return p.t; }), win.map(function (p) { return p[ch]; }), CFG.FS, win[0].t, n);
    const pp = preprocess(rs.x);
    const cut = Math.min(CFG.FS, pp.z.length - 10);
    const out = pp.z.subarray(cut);
    const clipped = new Float64Array(out.length);
    for (let i = 0; i < out.length; i++) clipped[i] = Math.max(-3, Math.min(3, out[i]));
    return clipped;
  };

  return { CFG: CFG, Analyzer: Analyzer, isCovered: isCovered };
});
