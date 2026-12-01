/* abstract.js — Composición abstracta (campo de color difuminado) a partir de una sesión.
 *
 * Idea: la imagen mezcla LO QUE LA PERSONA VIO (colores extraídos de las 20 imágenes) con CÓMO RESPONDIÓ
 * LA SEÑAL durante cada imagen (peso, posición y movimiento). No interpreta emociones: el color nunca se
 * asigna según el BPM; los colores vienen exclusivamente de las imágenes del experimento.
 *
 * Capas (todo puro y determinista; sin Math.random, sin red):
 *   buildPalette(imágenes, k)        k-means determinista sobre los píxeles de todas las imágenes (igual para todos).
 *   sessionFeatures(session)         amplitud, irregularidad, cobertura, BPM medio y huella (hash) por imagen.
 *   buildModel(session, palette)     fuentes de color (posición, tamaño, peso) a partir de esas características.
 *   render(model, técnica, tamaño)   'manchas' | 'campo' | 'particulas' -> Float32Array RGB (0–1) que cubre todo el cuadrado.
 *
 * Los huecos de señal NO se rellenan: una imagen con poca lectura válida pesa menos (su color se apaga).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ABS = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const isNum = (v) => typeof v === 'number' && isFinite(v);

  // ---------------------------------------------------------------------------
  // Mapeo datos -> forma (todo lo ajustable, en un solo lugar)
  // ---------------------------------------------------------------------------
  const MAPPING = {
    paletteSize: 6,           // número de colores del campo
    paletteSeed: 20261130,    // fijo: todos los participantes comparten la misma paleta
    weight: {
      base: 0.40,             // peso mínimo de cualquier imagen vista
      amp: 0.35,              // + amplitud de la señal durante esa imagen (relativa a la sesión)
      irr: 0.25,              // + irregularidad entre latidos durante esa imagen (relativa a la sesión)
      covFloor: 0.30          // las lecturas faltantes reducen el peso hasta este mínimo (no se rellenan)
    },
    layout: { margin: 0.12, dataShare: 0.5 },   // posición: 50 % características medidas + 50 % huella de la señal
    blob: { sigmaMin: 0.065, sigmaMax: 0.15, secondOffset: 0.12, sharp: 2.6 },   // sharp: cuánto compiten las manchas entre sí (mayor = colores más distintos)
    warp: { ampMin: 0.20, ampMax: 0.42, freqMin: 1.8, freqMax: 4.6 },
    particles: { density: 0.45, steps: 60, stepLen: 0.0042, blurFrac: 0.0035, alpha: 0.045, underBlur: 0.02 },
    // Rayas del campo (técnica B): siguen la deformación; aparecen por zonas; toman el color de otra región.
    stripes: { enabled: true, strength: 0.6, widthFrac: 0.30, soft: 0.12, countMin: 7, countMax: 15, wobble: 0.35, patchLo: 0.42, patchHi: 0.62, shift: 0.28 },
    grain: 0.02,
    descriptions: [
      'Los colores salen de las 20 imágenes que la persona vio (k-means a ' + 6 + ' colores, igual para todos). Ningún color depende del BPM.',
      'Cada imagen aporta sus dos colores dominantes. Su peso crece con la amplitud y la irregularidad de la señal registrada mientras la miraba, y baja si faltaron lecturas (el hueco también es dato).',
      'La posición de cada mancha combina lo medido durante esa imagen con la huella de su señal cruda; por eso no se puede predecir a simple vista.',
      'La turbulencia del campo sigue la variación de la amplitud entre imágenes; la escala de los remolinos, el nivel medio de BPM (sin asociarlo a ninguna emoción).',
      'Rayas: su cantidad sube con el nivel medio de BPM; su ángulo y fase salen de la huella de la señal (arbitrarios pero reproducibles). Se curvan con el campo y su color viene de otra zona de la misma composición.'
    ]
  };

  function merge(base, over) {
    if (!over) return base;
    const out = {};
    Object.keys(base).forEach((k) => {
      const b = base[k], o = over[k];
      out[k] = (b && typeof b === 'object' && !Array.isArray(b) && o && typeof o === 'object') ? merge(b, o) : (o !== undefined ? o : b);
    });
    return out;
  }

  // ---------------------------------------------------------------------------
  // PRNG, hash y ruido (con semilla)
  // ---------------------------------------------------------------------------
  function mulberry32(a) {
    return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  }
  function hashStep(h, v) { h = Math.imul(h ^ (v | 0), 0x9E3779B1); h ^= h >>> 15; h = Math.imul(h, 0x85EBCA6B); h ^= h >>> 13; return h >>> 0; }
  function hashString(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) h = hashStep(h, str.charCodeAt(i)); return h >>> 0; }
  function h2(ix, iy, s) {
    let h = Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263) + Math.imul(s | 0, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16; return (h >>> 0) / 4294967296;
  }
  function noise2(x, y, s) {
    const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    return lerp(lerp(h2(ix, iy, s), h2(ix + 1, iy, s), ux), lerp(h2(ix, iy + 1, s), h2(ix + 1, iy + 1, s), ux), uy);
  }
  function fbm(x, y, s, oct) {
    let a = 0.5, f = 1, sum = 0, norm = 0;
    for (let o = 0; o < oct; o++) { sum += a * noise2(x * f, y * f, s + o * 101); norm += a; a *= 0.5; f *= 2; }
    return sum / norm;
  }
  function gauss(rng) { return Math.sqrt(-2 * Math.log(rng() + 1e-12)) * Math.cos(TAU * rng()); }

  // ---------------------------------------------------------------------------
  // Paleta desde las imágenes (k-means determinista)
  // ---------------------------------------------------------------------------
  function kmeans(px, k, seed, iters) {
    iters = iters || 30;
    const rng = mulberry32(seed), n = px.length;
    const centers = [px[Math.floor(rng() * n)].slice()];
    const d2 = new Float64Array(n).fill(Infinity);
    while (centers.length < k) {
      const c = centers[centers.length - 1];
      let tot = 0;
      for (let i = 0; i < n; i++) { const d = (px[i][0] - c[0]) ** 2 + (px[i][1] - c[1]) ** 2 + (px[i][2] - c[2]) ** 2; if (d < d2[i]) d2[i] = d; tot += d2[i]; }
      let r = rng() * tot, pick = n - 1;
      for (let i = 0; i < n; i++) { r -= d2[i]; if (r <= 0) { pick = i; break; } }
      centers.push(px[pick].slice());
    }
    const assign = new Int32Array(n);
    for (let it = 0; it < iters; it++) {
      let moved = 0;
      for (let i = 0; i < n; i++) {
        let best = 0, bd = Infinity;
        for (let j = 0; j < k; j++) { const d = (px[i][0] - centers[j][0]) ** 2 + (px[i][1] - centers[j][1]) ** 2 + (px[i][2] - centers[j][2]) ** 2; if (d < bd) { bd = d; best = j; } }
        if (assign[i] !== best) { assign[i] = best; moved++; }
      }
      const sum = centers.map(() => [0, 0, 0, 0]);
      for (let i = 0; i < n; i++) { const s = sum[assign[i]]; s[0] += px[i][0]; s[1] += px[i][1]; s[2] += px[i][2]; s[3]++; }
      for (let j = 0; j < k; j++) if (sum[j][3]) centers[j] = [sum[j][0] / sum[j][3], sum[j][1] / sum[j][3], sum[j][2] / sum[j][3]];
      if (!moved) break;
    }
    return centers;
  }
  const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

  // images: [{ id, pixels: [[r,g,b],…] }]  -> { k, colors, byId:{id:[fracción por color]}, ids }
  function buildPalette(images, k, seed) {
    const MP = MAPPING; k = k || MP.paletteSize; seed = seed === undefined ? MP.paletteSeed : seed;
    const all = [];
    images.forEach((im) => im.pixels.forEach((p) => all.push(p)));
    if (all.length < k) throw new Error('Muy pocos píxeles para extraer una paleta.');
    let colors = kmeans(all, k, seed).map((c) => c.map((v) => Math.round(v)));
    colors.sort((a, b) => luma(b) - luma(a));       // orden estable: claro -> oscuro
    const byId = {};
    images.forEach((im) => {
      const cnt = new Array(k).fill(0);
      im.pixels.forEach((p) => {
        let best = 0, bd = Infinity;
        for (let j = 0; j < k; j++) { const d = (p[0] - colors[j][0]) ** 2 + (p[1] - colors[j][1]) ** 2 + (p[2] - colors[j][2]) ** 2; if (d < bd) { bd = d; best = j; } }
        cnt[best]++;
      });
      byId[im.id] = cnt.map((c) => c / im.pixels.length);
    });
    return { k, colors, byId, ids: images.map((i) => i.id) };
  }

  // Navegador: lee las imágenes del banco y construye la paleta. base = carpeta que contiene bank.json
  function loadImagePixels(url, w, h) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, w, h);
        const d = ctx.getImageData(0, 0, w, h).data, out = [];
        for (let i = 0; i < d.length; i += 4) out.push([d[i], d[i + 1], d[i + 2]]);
        resolve(out);
      };
      img.onerror = () => reject(new Error('No se pudo leer la imagen ' + url));
      img.src = url;
    });
  }
  async function paletteFromBank(bankUrl, k) {
    const bank = await (await fetch(bankUrl)).json();
    const base = bankUrl.replace(/[^/]*$/, '').replace(/images\/$/, '');
    const imgs = [];
    for (const im of bank.imagenes) imgs.push({ id: im.id, pixels: await loadImagePixels(base + im.archivo, 24, 32) });
    return buildPalette(imgs, k);
  }

  // ---------------------------------------------------------------------------
  // Características de la sesión, por imagen
  // ---------------------------------------------------------------------------
  function movAvg(x, w) {
    const n = x.length, out = new Float64Array(n), c = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) c[i + 1] = c[i] + x[i];
    const h = Math.floor(w / 2);
    for (let i = 0; i < n; i++) { const a = Math.max(0, i - h), b = Math.min(n, i + h + 1); out[i] = (c[b] - c[a]) / (b - a); }
    return out;
  }
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  const sd = (a) => { const m = mean(a); return Math.sqrt(a.reduce((x, y) => x + (y - m) * (y - m), 0) / a.length); };

  // Intervalos entre latidos (ms) con picos refinados por interpolación parabólica.
  function interbeat(t, z, sigma) {
    const peaks = [];
    for (let i = 1; i < z.length - 1; i++) {
      if (z[i] > 0.3 * sigma && z[i] >= z[i - 1] && z[i] > z[i + 1]) {
        const den = z[i - 1] - 2 * z[i] + z[i + 1];
        const d = den !== 0 ? clamp(0.5 * (z[i - 1] - z[i + 1]) / den, -1, 1) : 0;
        const tp = t[i] + d * (t[i + 1] - t[i - 1]) / 2, a = z[i];
        const last = peaks.length - 1;
        if (last >= 0 && tp - peaks[last].t < 330) { if (a > peaks[last].a) peaks[last] = { t: tp, a }; } else peaks.push({ t: tp, a });
      }
    }
    const ibi = [];
    for (let i = 1; i < peaks.length; i++) { const d = peaks[i].t - peaks[i - 1].t; if (d >= 330 && d <= 1500) ibi.push(d); }
    return ibi;
  }

  function sessionFeatures(session) {
    const stim = session.estimulos.filter((s) => s && isNum(s.orden)).sort((a, b) => a.orden - b.orden);
    const est = session.estimaciones.filter((e) => e && isNum(e.tiempo_transcurrido_ms));
    const raw = session.senal_cruda.filter((x) => x && isNum(x.t_ms) && isNum(x.r)).sort((a, b) => a.t_ms - b.t_ms);

    // Huella global: cualquier cambio en la señal o en las lecturas cambia la imagen.
    let fp = 2166136261;
    raw.forEach((x) => { fp = hashStep(fp, Math.round(x.r * 100)); });
    est.forEach((e) => { fp = hashStep(fp, isNum(e.bpm_estimado) ? Math.round(e.bpm_estimado * 10) : -1); });
    stim.forEach((s) => { fp = hashStep(fp, hashString(String(s.id))); });

    const slots = {};
    stim.forEach((s) => { slots[s.orden] = { orden: s.orden, id: s.id, categoria: s.categoria, ibi: [], zs: [], amps: [], hash: 2166136261, n: 0 }; });

    // tramos continuos con dedo, por imagen
    let cur = null;
    raw.forEach((x) => {
      const sl = slots[x.imagen_orden];
      if (!sl) { cur = null; return; }
      sl.hash = hashStep(sl.hash, Math.round(x.r * 100)); sl.n++;
      if (x.dedo_cubre === false) { cur = null; return; }
      if (!cur || cur.sl !== sl || x.t_ms - cur.t[cur.t.length - 1] > 250) { cur = { sl, t: [], v: [] }; sl.runs = sl.runs || []; sl.runs.push(cur); }
      cur.t.push(x.t_ms); cur.v.push(x.r);
    });
    Object.keys(slots).forEach((k) => {
      const sl = slots[k], zAll = [];
      (sl.runs || []).forEach((r) => {
        if (r.t.length < 20) return;
        const base = movAvg(r.v, 45), d = new Float64Array(r.v.length);
        for (let i = 0; i < d.length; i++) d[i] = r.v[i] - base[i];
        const sm = movAvg(d, 5), z = new Float64Array(sm.length);
        for (let i = 0; i < sm.length; i++) z[i] = -sm[i];
        const core = Array.prototype.slice.call(z, 8, z.length - 8);
        if (core.length < 5) return;
        const s = sd(core);
        sl.amps.push({ s, n: core.length });
        interbeat(r.t, z, s).forEach((v) => sl.ibi.push(v));
        for (let i = 0; i < z.length; i++) zAll.push(z[i]);
      });
      sl.z = Float32Array.from(zAll);
      sl.amp = sl.amps.length ? sl.amps.reduce((a, b) => a + b.s * b.n, 0) / sl.amps.reduce((a, b) => a + b.n, 0) : null;
      sl.irr = sl.ibi.length >= 5 ? sd(sl.ibi) / mean(sl.ibi) : null;
      const es = est.filter((e) => e.imagen_orden === sl.orden);
      const vb = es.filter((e) => isNum(e.bpm_estimado)).map((e) => e.bpm_estimado);
      sl.cov = es.length ? vb.length / es.length : 0;
      sl.bpm = vb.length ? mean(vb) : null;
      delete sl.runs; delete sl.amps; delete sl.ibi;
    });
    const list = Object.keys(slots).map((k) => slots[k]);
    const amps = list.map((s) => s.amp).filter(isNum), bpms = list.map((s) => s.bpm).filter(isNum);
    return {
      slots: list, fingerprint: fp >>> 0,
      global: { ampCV: amps.length > 1 ? sd(amps) / mean(amps) : 0, bpmMean: bpms.length ? mean(bpms) : null, nSlots: list.length }
    };
  }

  // ---------------------------------------------------------------------------
  // Modelo: fuentes de color
  // ---------------------------------------------------------------------------
  function relNorm(vals) {   // normaliza 0–1 entre las imágenes de la sesión; nulos -> 0.5
    const v = vals.filter(isNum);
    if (v.length < 2) return vals.map(() => 0.5);
    const lo = Math.min.apply(null, v), hi = Math.max.apply(null, v);
    if (hi - lo < 1e-9) return vals.map(() => 0.5);
    return vals.map((x) => (isNum(x) ? (x - lo) / (hi - lo) : 0.5));
  }

  function buildModel(session, palette, opts) {
    opts = opts || {};
    const MP = merge(MAPPING, opts.mapping);
    const F = sessionFeatures(session);
    const W = MP.weight, L = MP.layout, Bm = MP.blob;
    const nzA = relNorm(F.slots.map((s) => s.amp)), nzI = relNorm(F.slots.map((s) => s.irr)), nzB = relNorm(F.slots.map((s) => s.bpm));
    const seed = (F.fingerprint ^ hashString(String(opts.variationSeed || ''))) >>> 0;
    const sources = [], slots = [];
    let wMax = 0;
    F.slots.forEach((s, i) => { s.w = (W.base + W.amp * nzA[i] + W.irr * nzI[i]) * (W.covFloor + (1 - W.covFloor) * s.cov); wMax = Math.max(wMax, s.w); });
    const colorW = new Array(palette.k).fill(0);
    F.slots.forEach((s, i) => {
      const memb = palette.byId[s.id] || new Array(palette.k).fill(1 / palette.k);
      const rng = mulberry32(s.hash ^ 0x5bd1e995);
      const u1 = rng(), u2 = rng(), u3 = rng(), u4 = rng();
      const x = lerp(L.margin, 1 - L.margin, L.dataShare * nzB[i] + (1 - L.dataShare) * u1);
      const y = lerp(L.margin, 1 - L.margin, L.dataShare * nzI[i] + (1 - L.dataShare) * u2);
      const sigma = lerp(Bm.sigmaMin, Bm.sigmaMax, Math.sqrt(s.w / (wMax || 1)));
      const order = memb.map((m, j) => [m, j]).sort((a, b) => b[0] - a[0]);
      memb.forEach((m, j) => { colorW[j] += s.w * m; });
      const top = order.slice(0, 2);
      top.forEach((t, q) => {
        if (t[0] <= 0) return;
        sources.push({
          x: q === 0 ? x : clamp(x + (u3 - 0.5) * 2 * Bm.secondOffset, 0, 1), y: q === 0 ? y : clamp(y + (u4 - 0.5) * 2 * Bm.secondOffset, 0, 1),
          sigma: q === 0 ? sigma : sigma * 0.85, color: palette.colors[t[1]], weight: s.w * t[0], slot: s.orden, cIdx: t[1]
        });
      });
      slots.push({ orden: s.orden, id: s.id, w: s.w, x, y, sigma, z: s.z, memb, cov: s.cov, amp: s.amp, irr: s.irr, bpm: s.bpm, hash: s.hash });
    });
    const cwSum = colorW.reduce((a, b) => a + b, 0) || 1;
    const bg = [0, 0, 0];
    palette.colors.forEach((c, j) => { for (let q = 0; q < 3; q++) bg[q] += c[q] * colorW[j] / cwSum * 0.35; });
    const g = F.global;
    return {
      sources, slots, palette, seed, mapping: MP, bg,
      colorWeights: colorW.map((c) => c / cwSum),
      warpAmp: lerp(MP.warp.ampMin, MP.warp.ampMax, clamp(g.ampCV * 2, 0, 1)),
      stripe: (function () { const a = ((seed >>> 8) % 1000) / 1000 * Math.PI, nb = g.bpmMean === null ? 0.5 : clamp((g.bpmMean - 55) / 50, 0, 1); return { angle: a, ca: Math.cos(a), sa: Math.sin(a), count: lerp(MP.stripes.countMin, MP.stripes.countMax, nb), phase: ((seed >>> 3) % 1000) / 1000 }; })(),
      noiseFreq: g.bpmMean === null ? 2.2 : lerp(MP.warp.freqMin, MP.warp.freqMax, clamp((g.bpmMean - 55) / 50, 0, 1)),
      features: g
    };
  }

  // ---------------------------------------------------------------------------
  // Render (CPU). Devuelve Float32Array RGB 0–1 de size×size.
  // ---------------------------------------------------------------------------
  function evalBlobs(m, x, y, out) {
    const sharp = m.mapping.blob.sharp;
    let sw = 0, r = 0, g = 0, b = 0;
    for (let i = 0; i < m.sources.length; i++) {
      const s = m.sources[i], dx = x - s.x, dy = y - s.y;
      const wt = Math.pow(s.weight * Math.exp(-(dx * dx + dy * dy) / (2 * s.sigma * s.sigma)), sharp);
      sw += wt; r += wt * s.color[0]; g += wt * s.color[1]; b += wt * s.color[2];
    }
    const wb = 1e-9; sw += wb; r += wb * m.bg[0]; g += wb * m.bg[1]; b += wb * m.bg[2];
    out[0] = r / sw / 255; out[1] = g / sw / 255; out[2] = b / sw / 255;
  }
  function addGrain(buf, size, seed, amt) {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const n = (h2(x, y, seed) - 0.5) * amt, i = (y * size + x) * 3;
      buf[i] = clamp(buf[i] + n, 0, 1); buf[i + 1] = clamp(buf[i + 1] + n, 0, 1); buf[i + 2] = clamp(buf[i + 2] + n, 0, 1);
    }
  }
  function renderBlobs(m, size) {
    const buf = new Float32Array(size * size * 3), c = [0, 0, 0];
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      evalBlobs(m, (x + 0.5) / size, (y + 0.5) / size, c);
      const i = (y * size + x) * 3; buf[i] = c[0]; buf[i + 1] = c[1]; buf[i + 2] = c[2];
    }
    return buf;
  }
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  function renderField(m, size, noStripes) {
    const buf = new Float32Array(size * size * 3), c = [0, 0, 0], c2 = [0, 0, 0], f = m.noiseFreq, A = m.warpAmp, s = m.seed & 0x7fffffff;
    const S = m.mapping.stripes, st = m.stripe, useStripes = S.enabled && S.strength > 0 && !noStripes;
    const pal = m.palette.colors, light = pal[0].map((v) => v / 255), dark = pal[pal.length - 1].map((v) => v / 255);
    const nA = Math.cos(st.angle + 0), nB = Math.sin(st.angle + 0);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      let px = (x + 0.5) / size, py = (y + 0.5) / size;
      for (let q = 0; q < 2; q++) {
        const a = A * (q ? 0.6 : 1);
        const qx = fbm(px * f + 3.1 * q, py * f, s + q * 17, 3), qy = fbm(px * f, py * f + 7.3, s + q * 29 + 5, 3);
        px += a * (qx - 0.5) * 2; py += a * (qy - 0.5) * 2;
      }
      evalBlobs(m, px, py, c);
      if (useStripes) {
        const t = (px * nA + py * nB) * st.count + st.phase + S.wobble * (fbm(px * 2.2 + 11, py * 2.2, s + 777, 2) - 0.5) * 4;
        const dc = Math.abs(t - Math.floor(t) - 0.5) * 2;                          // 0 = centro de la raya
        const band = 1 - smooth(S.widthFrac - S.soft, S.widthFrac + S.soft, dc);
        const patch = smooth(S.patchLo, S.patchHi, fbm(px * 1.5 + 5, py * 1.5, s + 991, 2));
        const amt = band * patch * S.strength;
        if (amt > 0.002) {
          evalBlobs(m, px + S.shift * nA, py + S.shift * nB, c2);                  // color de otra zona de la composición
          const diff = Math.abs(c[0] - c2[0]) + Math.abs(c[1] - c2[1]) + Math.abs(c[2] - c2[2]);
          // si el color de la otra zona casi no se distinguiría, se mezcla (de forma continua) con un extremo de la paleta
          const ex = (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) > 0.5 ? dark : light, w = smooth(0.12, 0.45, diff);
          const t0 = c2[0] * w + ex[0] * (1 - w), t1 = c2[1] * w + ex[1] * (1 - w), t2 = c2[2] * w + ex[2] * (1 - w);
          c[0] += (t0 - c[0]) * amt; c[1] += (t1 - c[1]) * amt; c[2] += (t2 - c[2]) * amt;
        }
      }
      const i = (y * size + x) * 3; buf[i] = c[0]; buf[i + 1] = c[1]; buf[i + 2] = c[2];
    }
    return buf;
  }
  function boxBlur(a, size, ch, r) {
    const tmp = new Float32Array(a.length);
    for (let pass = 0; pass < 3; pass++) {
      for (let y = 0; y < size; y++) for (let c = 0; c < ch; c++) {
        let acc = 0, cnt = 0;
        for (let x = -r; x <= r; x++) { if (x >= 0 && x < size) { acc += a[(y * size + x) * ch + c]; cnt++; } }
        for (let x = 0; x < size; x++) {
          tmp[(y * size + x) * ch + c] = acc / cnt;
          const add = x + r + 1, rem = x - r;
          if (add < size) { acc += a[(y * size + add) * ch + c]; cnt++; }
          if (rem >= 0) { acc -= a[(y * size + rem) * ch + c]; cnt--; }
        }
      }
      for (let x = 0; x < size; x++) for (let c = 0; c < ch; c++) {
        let acc = 0, cnt = 0;
        for (let y = -r; y <= r; y++) { if (y >= 0 && y < size) { acc += tmp[(y * size + x) * ch + c]; cnt++; } }
        for (let y = 0; y < size; y++) {
          a[(y * size + x) * ch + c] = acc / cnt;
          const add = y + r + 1, rem = y - r;
          if (add < size) { acc += tmp[(add * size + x) * ch + c]; cnt++; }
          if (rem >= 0) { acc -= tmp[(rem * size + x) * ch + c]; cnt--; }
        }
      }
    }
  }
  function renderParticles(m, size) {
    const P = m.mapping.particles, S = P.steps, rng = mulberry32(m.seed ^ 0x2545F491);
    // subpintura: el campo de manchas, muy suavizado, garantiza que todo el cuadrado queda cubierto
    const buf = renderBlobs(m, size);
    boxBlur(buf, size, 3, Math.max(2, Math.round(size * P.underBlur)));
    const total = Math.round(size * size * P.density), wSum = m.slots.reduce((a, s) => a + s.w, 0) || 1;
    const f = m.noiseFreq * 0.9, ns = m.seed & 0x7fffffff;
    m.slots.forEach((sl) => {
      const n = Math.round(total * sl.w / wSum), cum = [];
      let c = 0; sl.memb.forEach((v) => { c += v; cum.push(c); });
      const zl = sl.z.length;
      for (let p = 0; p < n; p++) {
        let px = sl.x + gauss(rng) * sl.sigma * 1.4, py = sl.y + gauss(rng) * sl.sigma * 1.4;
        const r = rng() * c; let j = 0; while (j < cum.length - 1 && r > cum[j]) j++;
        const col = m.palette.colors[j], zoff = zl ? Math.floor(rng() * zl) : 0, jit = gauss(rng) * 0.9;
        for (let s = 0; s < S; s++) {
          const ang = jit + noise2(px * f * 2, py * f * 2, ns) * TAU * 2 + (zl ? Math.max(-3, Math.min(3, sl.z[(zoff + s * 3) % zl] / (sl.amp || 1))) * 0.9 : 0);
          px += P.stepLen * Math.cos(ang); py += P.stepLen * Math.sin(ang);
          const ix = Math.floor(px * size), iy = Math.floor(py * size);
          if (ix < 0 || iy < 0 || ix >= size || iy >= size) break;
          const a = P.alpha * (1 - 0.5 * s / S), q = (iy * size + ix) * 3;
          buf[q] += (col[0] / 255 - buf[q]) * a; buf[q + 1] += (col[1] / 255 - buf[q + 1]) * a; buf[q + 2] += (col[2] / 255 - buf[q + 2]) * a;   // «encima de»: los colores no se promedian
        }
      }
    });
    boxBlur(buf, size, 3, Math.max(1, Math.round(size * P.blurFrac)));
    return buf;
  }

  function render(model, technique, size) {
    size = size || 480;
    const buf = technique === 'campo' ? renderField(model, size) : technique === 'campo-liso' ? renderField(model, size, true) : technique === 'particulas' ? renderParticles(model, size) : renderBlobs(model, size);
    addGrain(buf, size, model.seed & 0x7fffffff, model.mapping.grain);
    return buf;
  }
  function toRGBA8(buf) {
    const out = new Uint8ClampedArray((buf.length / 3) * 4);
    for (let i = 0, j = 0; i < buf.length; i += 3, j += 4) { out[j] = buf[i] * 255 + 0.5; out[j + 1] = buf[i + 1] * 255 + 0.5; out[j + 2] = buf[i + 2] * 255 + 0.5; out[j + 3] = 255; }
    return out;
  }
  // Diferencia media absoluta entre dos renders del mismo tamaño (0–255).
  function meanAbsDiff(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length * 255; }
  // Reduce un render a lado×lado (promedio por bloques) para comparar estructura a gran escala.
  function downscale(buf, size, side) {
    const out = new Float32Array(side * side * 3), k = size / side;
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
      for (let c = 0; c < 3; c++) {
        let s = 0, n = 0;
        for (let yy = Math.floor(y * k); yy < Math.floor((y + 1) * k); yy++) for (let xx = Math.floor(x * k); xx < Math.floor((x + 1) * k); xx++) { s += buf[(yy * size + xx) * 3 + c]; n++; }
        out[(y * side + x) * 3 + c] = s / n;
      }
    }
    return out;
  }

  return { MAPPING, buildPalette, paletteFromBank, loadImagePixels, sessionFeatures, buildModel, render, toRGBA8, meanAbsDiff, downscale, kmeans };
});
