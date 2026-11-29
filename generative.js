/* generative.js — Composición generativa a partir de una sesión de «El cuerpo no cabe en un dato».
 *
 * Tres capas:
 *   1. validateSession(json)        -> comprueba que el JSON sirve y calcula estadísticas.
 *   2. buildScene(json, opts)       -> función PURA y determinista: convierte los datos en primitivas
 *                                      geométricas (polilíneas y textos en coordenadas 0–1). No usa p5 ni el DOM.
 *   3. renderComposition(...)       -> dibuja la escena con p5.js (modo instancia) y exporta PNG / SVG.
 *
 * Principios (ver README):
 *   - No interpreta emociones: los colores de categoría son etiquetas arbitrarias del estímulo.
 *   - No inventa datos: donde bpm_estimado es null o no hay dedo, queda un HUECO. Nada se interpola.
 *   - Determinista: misma sesión (+ misma semilla de variación) => misma imagen. Solo PRNG con semilla.
 *   - Todo se calcula en el dispositivo; p5.js se sirve desde lib/.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GEN = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Mapeo datos -> forma. Todo lo ajustable vive aquí (y se documenta en pantalla).
  // Las longitudes están en fracciones del lado del lienzo (0–1).
  // ---------------------------------------------------------------------------
  const MAPPING = {
    colors: {
      bg: [8, 9, 10],
      ink: [232, 235, 238],
      accent: [212, 255, 88],
      // Etiquetas de categoría: identificadores arbitrarios, NO estados afectivos.
      categories: {
        amenaza_tension: [255, 107, 94],
        caos_saturacion: [255, 210, 63],
        extraneza_incomodidad: [180, 140, 255],
        excitacion_positiva: [75, 227, 193],
        neutralidad: [154, 163, 173]
      }
    },
    geometry: {
      rCategory: 0.445,    // arco exterior: una marca por imagen vista
      rRaw: 0.365,         // radio base del trazo de la señal cruda
      ampRaw: 0.032,       // amplitud máxima del trazo crudo (±)
      rBpmMin: 0.195,      // radio del anillo interior para el BPM más bajo de la sesión
      rBpmMax: 0.285,      // radio para el BPM más alto de la sesión
      gapFrac: 0.07        // separación entre segmentos (fracción del ángulo de cada imagen)
    },
    raw: {
      detrendSamples: 45,  // ventana (≈1,5 s a 30 fps) de la media móvil que quita la deriva
      smoothSamples: 5,
      clipSigma: 3,        // el trazo se recorta a ±3 desviaciones estándar globales
      chunkSamples: 15,    // tamaño de cada trozo de polilínea (≈0,5 s)
      minRunSamples: 20,   // tramos continuos más cortos no se dibujan
      maxGapMs: 250,       // un salto mayor entre fotogramas corta el trazo
      alphaMin: 0.25, alphaMax: 0.95,
      width: 0.0016
    },
    bpm: {
      minRangeBpm: 12,     // si la sesión varió menos que esto, la escala radial no se amplifica más
      ampMin: 0.005, ampMax: 0.02, // amplitud radial de cada ondulación según amplitud_pulsatil
      turbulence: 0.014,   // desplazamiento máximo (ruido) según la variación del BPM dentro de la imagen
      pointsPerSlice: 28,
      alphaMin: 0.3,
      width: 0.0024
    },
    descriptions: [
      'Cada una de las 20 imágenes ocupa el mismo ángulo del anillo (duraron lo mismo: 10 s). El tiempo avanza en sentido horario, en el orden real en que se vieron.',
      'Anillo exterior (marcas de colores): una por imagen; el color es solo una etiqueta de categoría, sin significado emocional. Las imágenes no vistas aparecen punteadas.',
      'Anillo de onda: la señal cruda de la cámara (canal rojo, sin deriva). Su altura es la amplitud real medida; su opacidad refleja la calidad de lectura. Se corta donde no había dedo.',
      'Anillo interior: una ondulación por cada estimación de BPM. El número de ondas en cada segundo es el pulso estimado (BPM ÷ 60); el radio sitúa el BPM dentro del rango de esta sesión (escala relativa); el temblor del contorno aumenta con la variación del BPM dentro de esa imagen.',
      'Donde no hay lectura confiable (sin dedo, estabilizando, calidad insuficiente) no se dibuja nada: el hueco es el dato. Las marcas radiales blancas señalan pérdidas y recuperaciones de señal.'
    ]
  };

  // ---------------------------------------------------------------------------
  // Utilidades
  // ---------------------------------------------------------------------------
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const isNum = (v) => typeof v === 'number' && isFinite(v);

  // Hash de cadena -> entero de 32 bits (xmur3). Para la semilla.
  function hashString(str) {
    let h = 1779033703 ^ str.length;
    for (let i = 0; i < str.length; i++) {
      h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  }
  function hash01(i, s) {
    let h = Math.imul(i | 0, 374761393) + Math.imul(s | 0, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  // Ruido de valor 1D con semilla, suave, en [-1, 1].
  function noise1(x, seed) {
    const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f);
    return (lerp(hash01(i, seed), hash01(i + 1, seed), u)) * 2 - 1;
  }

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
  // 1) Validación
  // ---------------------------------------------------------------------------
  function validateSession(s) {
    const errors = [], warnings = [];
    if (!s || typeof s !== 'object' || Array.isArray(s)) {
      return { ok: false, errors: ['El archivo no es una sesión válida (se esperaba un objeto JSON).'], warnings, stats: null };
    }
    if (!s.meta || typeof s.meta !== 'object') errors.push('Falta «meta» (datos generales de la sesión).');
    ['estimulos', 'estimaciones', 'senal_cruda'].forEach((k) => {
      if (!Array.isArray(s[k])) errors.push('Falta «' + k + '» (se esperaba una lista). ¿Es el archivo «_sesion.json»?');
    });
    if (errors.length) return { ok: false, errors, warnings, stats: null };

    const stim = s.estimulos.filter((e) => e && isNum(e.orden) && isNum(e.inicio_ms));
    if (!stim.length) errors.push('La sesión no contiene imágenes vistas (estímulos con orden e inicio_ms).');
    const est = s.estimaciones.filter((e) => e && isNum(e.tiempo_transcurrido_ms));
    const valid = est.filter((e) => isNum(e.bpm_estimado));
    const raw = s.senal_cruda.filter((e) => e && isNum(e.t_ms) && isNum(e.r));
    if (!valid.length && !raw.length) errors.push('No hay estimaciones de pulso ni señal cruda: no hay nada que dibujar.');
    if (errors.length) return { ok: false, errors, warnings, stats: null };

    const N = s.meta.imagenes_previstas || (Array.isArray(s.meta.orden_aleatorio_ids) ? s.meta.orden_aleatorio_ids.length : 0) || 20;
    const pct = est.length ? valid.length / est.length : 0;
    if (est.length && pct < 0.3) warnings.push('Solo ' + Math.round(pct * 100) + ' % de las estimaciones tiene lectura válida: la composición mostrará únicamente lo que realmente se midió, con muchos huecos.');
    if (!raw.length) warnings.push('La sesión no incluye señal cruda: el anillo de onda quedará vacío.');
    if (s.meta.estado === 'interrumpida') warnings.push('La sesión fue interrumpida (' + (s.meta.motivo || 'sin motivo') + '): las imágenes no vistas aparecen punteadas.');
    if (s.meta.sintetico) warnings.push('Datos SINTÉTICOS, generados para desarrollo. No son una medición.');
    return { ok: true, errors, warnings, stats: { imagenesPrevistas: N, imagenesVistas: stim.length, estimaciones: est.length, estimacionesValidas: valid.length, pctValidas: pct, muestrasCrudas: raw.length } };
  }

  // ---------------------------------------------------------------------------
  // 2) Escena (pura)
  // ---------------------------------------------------------------------------
  // Primitivas:
  //   { k:'poly', pts:[[x,y],…], c:[r,g,b], a:0–1, w:ancho(0–1), t:ms de sesión en que «aparece», layer, dash?:[…] }
  //   { k:'text', x, y, s:tamaño(0–1), txt, c, a, align:'center'|'left', t, layer }
  function buildScene(session, opts) {
    opts = opts || {};
    const v = validateSession(session);
    if (!v.ok) { const e = new Error(v.errors.join(' ')); e.errors = v.errors; throw e; }
    const MP = merge(MAPPING, opts.mapping);
    const G = MP.geometry;
    const meta = session.meta;
    const N = v.stats.imagenesPrevistas;
    const DUR = (meta.duracion_imagen_s || 10) * 1000;
    const variation = opts.variationSeed ? String(opts.variationSeed) : '';
    const seedStr = (meta.participante || '') + '|' + (meta.fecha_hora_inicio_iso || '') + '|' + variation;
    const seed = hashString(seedStr);
    const prims = [];
    const catColor = (c) => MP.colors.categories[c] || [154, 163, 173];

    const stimBy = {};
    session.estimulos.forEach((s) => { if (isNum(s.orden) && isNum(s.inicio_ms)) stimBy[s.orden] = s; });
    const seg = TAU / N, gap = seg * G.gapFrac;
    const angleAt = (slot, f) => -Math.PI / 2 + slot * seg + gap / 2 + clamp(f, 0, 1) * (seg - gap);
    const P = (ang, r) => [0.5 + r * Math.cos(ang), 0.5 + r * Math.sin(ang)];
    const fOf = (s, tMs) => (tMs - s.inicio_ms) / DUR;

    const est = session.estimaciones.filter((e) => e && isNum(e.tiempo_transcurrido_ms))
      .sort((a, b) => a.tiempo_transcurrido_ms - b.tiempo_transcurrido_ms);
    const valid = est.filter((e) => isNum(e.bpm_estimado));
    const totalMs = isNum(meta.tiempo_total_ms) ? meta.tiempo_total_ms
      : Math.max.apply(null, session.estimulos.map((s) => (isNum(s.fin_ms) ? s.fin_ms : s.inicio_ms + DUR)));

    // calidad vigente en el instante t (última estimación anterior a t + 0,5 s)
    function qualityAt(t) {
      let lo = 0, hi = est.length - 1, ans = -1;
      while (lo <= hi) { const m = (lo + hi) >> 1; if (est[m].tiempo_transcurrido_ms <= t + 500) { ans = m; lo = m + 1; } else hi = m - 1; }
      return ans < 0 ? 0 : (isNum(est[ans].calidad_pct) ? est[ans].calidad_pct : 0);
    }

    // --- guías tenues (para que los huecos se lean como huecos) ---
    [G.rBpmMin, G.rBpmMax, G.rRaw].forEach((r) => {
      const pts = [];
      for (let i = 0; i <= 160; i++) pts.push(P(i / 160 * TAU, r));
      prims.push({ k: 'poly', pts, c: MP.colors.ink, a: 0.05, w: 0.0008, t: -1, layer: 'guia' });
    });

    // --- anillo exterior: una marca por imagen ---
    for (let slot = 0; slot < N; slot++) {
      const s = stimBy[slot + 1];
      const pts = [];
      for (let i = 0; i <= 40; i++) pts.push(P(angleAt(slot, i / 40), G.rCategory));
      const mid = P(angleAt(slot, 0.5), G.rCategory + 0.03);
      if (s) {
        prims.push({ k: 'poly', pts, c: catColor(s.categoria), a: 0.95, w: 0.005, t: s.inicio_ms, layer: 'categoria', slot: slot + 1 });
        prims.push({ k: 'text', x: mid[0], y: mid[1], s: 0.013, txt: String(slot + 1), c: MP.colors.ink, a: 0.4, align: 'center', t: s.inicio_ms, layer: 'numero' });
      } else {
        prims.push({ k: 'poly', pts, c: MP.colors.ink, a: 0.2, w: 0.0035, t: -1, layer: 'slot-vacio', dash: [0.005, 0.009], slot: slot + 1 });
        prims.push({ k: 'text', x: mid[0], y: mid[1], s: 0.013, txt: String(slot + 1), c: MP.colors.ink, a: 0.16, align: 'center', t: -1, layer: 'numero' });
      }
    }

    // --- anillo de onda: señal cruda ---
    // canal: el más usado por las estimaciones válidas (por defecto, rojo)
    const chCount = { r: 0, g: 0 };
    valid.forEach((e) => { if (e.canal === 'r' || e.canal === 'g') chCount[e.canal]++; });
    const channel = chCount.g > chCount.r ? 'g' : 'r';
    const R = MP.raw;
    const rawSorted = session.senal_cruda.filter((x) => x && isNum(x.t_ms) && isNum(x[channel]) && stimBy[x.imagen_orden])
      .sort((a, b) => a.t_ms - b.t_ms);
    const runs = [];
    let cur = null;
    rawSorted.forEach((x) => {
      const covered = x.dedo_cubre !== false;
      if (!covered) { cur = null; return; }
      if (!cur || cur.orden !== x.imagen_orden || x.t_ms - cur.t[cur.t.length - 1] > R.maxGapMs) {
        cur = { orden: x.imagen_orden, t: [], v: [] }; runs.push(cur);
      }
      cur.t.push(x.t_ms); cur.v.push(x[channel]);
    });
    const okRuns = runs.filter((r) => r.t.length >= R.minRunSamples);
    let sumSq = 0, cnt = 0;
    okRuns.forEach((r) => {
      const base = movAvg(r.v, R.detrendSamples);
      const d = new Float64Array(r.v.length);
      for (let i = 0; i < d.length; i++) d[i] = r.v[i] - base[i];
      const sm = movAvg(d, R.smoothSamples);
      r.z = new Float64Array(sm.length);
      for (let i = 0; i < sm.length; i++) r.z[i] = -sm[i];       // más sangre = menos luz
      for (let i = 8; i < sm.length - 8; i++) { sumSq += r.z[i] * r.z[i]; cnt++; }
    });
    const scale = cnt ? Math.sqrt(sumSq / cnt) : 0;
    let rawChunks = 0;
    if (scale > 1e-9) {
      okRuns.forEach((r) => {
        const s = stimBy[r.orden], slot = r.orden - 1;
        for (let i = 0; i < r.t.length - 1; i += R.chunkSamples) {
          const end = Math.min(i + R.chunkSamples, r.t.length - 1);
          const pts = [];
          for (let j = i; j <= end; j++) {
            const rr = G.rRaw + clamp(r.z[j] / scale, -R.clipSigma, R.clipSigma) / R.clipSigma * G.ampRaw;
            pts.push(P(angleAt(slot, fOf(s, r.t[j])), rr));
          }
          const q = qualityAt(r.t[i]);
          prims.push({ k: 'poly', pts, c: MP.colors.ink, a: lerp(R.alphaMin, R.alphaMax, clamp(q / 100, 0, 1)), w: R.width, t: r.t[i], t1: r.t[end], layer: 'cruda', slot: r.orden });
          rawChunks++;
        }
      });
    }

    // --- anillo interior: BPM ---
    const B = MP.bpm;
    let bLo = 0, bHi = 0, aLo = 0, aHi = 0;
    if (valid.length) {
      const bs = valid.map((e) => e.bpm_estimado);
      bLo = Math.min.apply(null, bs); bHi = Math.max.apply(null, bs);
      if (bHi - bLo < B.minRangeBpm) { const mid = (bHi + bLo) / 2; bLo = mid - B.minRangeBpm / 2; bHi = mid + B.minRangeBpm / 2; }
      const am = valid.filter((e) => isNum(e.amplitud_pulsatil)).map((e) => e.amplitud_pulsatil);
      if (am.length) { aLo = Math.min.apply(null, am); aHi = Math.max.apply(null, am); }
    }
    let bpmSlices = 0;
    const localStd = {};
    const stimList = Object.keys(stimBy).map((k) => stimBy[k]);
    // La ondulación se ubica según el instante real de su último segundo (no según la etiqueta imagen_orden):
    // una estimación calculada justo al cambiar de imagen mira el segundo final de la imagen anterior.
    const stimAtTime = (tt) => stimList.find((s) => tt >= s.inicio_ms && tt < s.inicio_ms + DUR);
    {
      const by = {};
      valid.forEach((e) => { const s = stimAtTime(e.tiempo_transcurrido_ms - 500) || stimBy[e.imagen_orden]; if (s) (by[s.orden] = by[s.orden] || []).push(e.bpm_estimado); });
      Object.keys(by).forEach((k) => {
        const a = by[k], m = a.reduce((x, y) => x + y, 0) / a.length;
        localStd[k] = Math.sqrt(a.reduce((x, y) => x + (y - m) * (y - m), 0) / a.length);
      });
    }
    valid.forEach((e) => {
      const t = e.tiempo_transcurrido_ms;
      const s = stimAtTime(t - 500) || stimBy[e.imagen_orden]; if (!s) return;
      const f1 = clamp(fOf(s, t), 0, 1), f0 = clamp(fOf(s, t - 1000), 0, 1);
      if (f1 - f0 < 1e-4) return;
      const nb = clamp((e.bpm_estimado - bLo) / (bHi - bLo), 0, 1);
      const rb = lerp(G.rBpmMin, G.rBpmMax, nb);
      const an = (aHi > aLo && isNum(e.amplitud_pulsatil)) ? clamp((e.amplitud_pulsatil - aLo) / (aHi - aLo), 0, 1) : 0.5;
      const A = lerp(B.ampMin, B.ampMax, an);
      const turb = B.turbulence * clamp((localStd[s.orden] || 0) / ((bHi - bLo) / 2), 0, 1);
      const pts = [];
      for (let j = 0; j <= B.pointsPerSlice; j++) {
        const u = j / B.pointsPerSlice, fAng = lerp(f0, f1, u), tt = s.inicio_ms + fAng * DUR;
        const rr = rb + A * Math.sin(TAU * (e.bpm_estimado / 60) * tt / 1000) + turb * noise1(tt / 1000 * 1.7, seed);
        pts.push(P(angleAt(s.orden - 1, fAng), rr));
      }
      const q = isNum(e.calidad_pct) ? e.calidad_pct : 0;
      prims.push({ k: 'poly', pts, c: catColor(s.categoria), a: lerp(B.alphaMin, 1, clamp(q / 100, 0, 1)), w: B.width, t, layer: 'bpm', slot: s.orden });
      bpmSlices++;
    });

    // --- marcas de eventos de señal ---
    (session.eventos || []).forEach((ev) => {
      if (!ev || !isNum(ev.tiempo_ms)) return;
      const s = stimBy[ev.imagen_orden]; if (!s) return;
      const ang = angleAt(ev.imagen_orden - 1, fOf(s, ev.tiempo_ms));
      let a = 0, w = 0.002;
      if (ev.tipo === 'senal_perdida') { a = 0.85; w = 0.003; }
      else if (ev.tipo === 'dedo_recuperado') { a = 0.45; }
      else if (ev.tipo === 'camara_interrumpida') { a = 0.95; w = 0.004; }
      else return;
      prims.push({ k: 'poly', pts: [P(ang, G.rRaw + G.ampRaw + 0.012), P(ang, G.rCategory - 0.014)], c: MP.colors.ink, a, w, t: ev.tiempo_ms, layer: 'evento', tipo: ev.tipo });
    });

    // --- textos ---
    const dateTxt = meta.fecha_hora_inicio_local || meta.fecha_hora_inicio_iso || '';
    const lines = [
      [meta.participante || 'sin código', 0.03, 0.95, 0.463],
      [dateTxt, 0.014, 0.55, 0.505],
      [v.stats.imagenesVistas + ' / ' + N + ' imágenes', 0.014, 0.55, 0.532],
      [Math.round(v.stats.pctValidas * 100) + ' % del tiempo con lectura válida', 0.0125, 0.55, 0.558]
    ];
    lines.forEach((l) => prims.push({ k: 'text', x: 0.5, y: l[3], s: l[1], txt: l[0], c: MP.colors.ink, a: l[2], align: 'center', t: -1, layer: 'texto' }));
    if (meta.sintetico) prims.push({ k: 'text', x: 0.5, y: 0.6, s: 0.0125, txt: 'DATOS SINTÉTICOS · solo desarrollo', c: MP.colors.accent, a: 0.9, align: 'center', t: -1, layer: 'texto' });
    prims.push({ k: 'text', x: 0.03, y: 0.03, s: 0.012, txt: 'EL CUERPO NO CABE EN UN DATO', c: MP.colors.ink, a: 0.5, align: 'left', t: -1, layer: 'texto' });
    prims.push({ k: 'text', x: 0.03, y: 0.955, s: 0.0105, txt: 'Medición experimental · no médica', c: MP.colors.ink, a: 0.35, align: 'left', t: -1, layer: 'texto' });
    prims.push({ k: 'text', x: 0.03, y: 0.973, s: 0.0105, txt: 'Sin interpretación de emociones', c: MP.colors.ink, a: 0.35, align: 'left', t: -1, layer: 'texto' });

    return {
      prims, totalMs, bg: MP.colors.bg,
      seed: seedStr, seedHash: seed,
      warnings: v.warnings,
      stats: Object.assign({}, v.stats, { canal: channel, bpmMin: valid.length ? Math.min.apply(null, valid.map((e) => e.bpm_estimado)) : null, bpmMax: valid.length ? Math.max.apply(null, valid.map((e) => e.bpm_estimado)) : null, trozosCrudos: rawChunks, ondulacionesBpm: bpmSlices }),
      mapping: MP
    };
  }

  // ---------------------------------------------------------------------------
  // SVG (vectorial, para impresión / plotter)
  // ---------------------------------------------------------------------------
  function toSVG(scene, size) {
    const S = size || 2000, f = (n) => (n * S).toFixed(2);
    const rgb = (c) => 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')';
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const out = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + S + ' ' + S + '" width="' + S + '" height="' + S + '">',
      '<rect width="100%" height="100%" fill="' + rgb(scene.bg) + '"/>',
      '<g fill="none" stroke-linecap="round" stroke-linejoin="round">'];
    scene.prims.forEach((p) => {
      if (p.k !== 'poly') return;
      const pts = p.pts.map((q) => f(q[0]) + ',' + f(q[1])).join(' ');
      out.push('<polyline points="' + pts + '" stroke="' + rgb(p.c) + '" stroke-opacity="' + p.a.toFixed(3) + '" stroke-width="' + f(p.w) + '"' + (p.dash ? ' stroke-dasharray="' + p.dash.map(f).join(' ') + '"' : '') + '/>');
    });
    out.push('</g><g font-family="ui-monospace,Menlo,Consolas,monospace">');
    scene.prims.forEach((p) => {
      if (p.k !== 'text') return;
      out.push('<text x="' + f(p.x) + '" y="' + f(p.y) + '" font-size="' + f(p.s) + '" fill="' + rgb(p.c) + '" fill-opacity="' + p.a.toFixed(3) + '" text-anchor="' + (p.align === 'center' ? 'middle' : 'start') + '" dominant-baseline="central">' + esc(p.txt) + '</text>');
    });
    out.push('</g></svg>');
    return out.join('\n');
  }

  // ---------------------------------------------------------------------------
  // 3) Render con p5.js (modo instancia)
  // ---------------------------------------------------------------------------
  // Dibuja las primitivas con t <= tNow sobre un renderizador p5 (instancia o p5.Graphics).
  function drawScene(r, scene, W, H, tNow) {
    const S = Math.min(W, H), ox = (W - S) / 2, oy = (H - S) / 2;
    r.background(scene.bg[0], scene.bg[1], scene.bg[2]);
    r.noFill();
    r.strokeCap('round'); r.strokeJoin('round');
    const ctx = r.drawingContext;
    scene.prims.forEach((p) => {
      if (p.t > tNow) return;
      if (p.k === 'poly') {
        r.noFill();
        r.stroke(p.c[0], p.c[1], p.c[2], p.a * 255);
        r.strokeWeight(Math.max(0.6, p.w * S));
        ctx.setLineDash(p.dash ? p.dash.map((d) => d * S) : []);
        r.beginShape();
        for (let i = 0; i < p.pts.length; i++) r.vertex(ox + p.pts[i][0] * S, oy + p.pts[i][1] * S);
        r.endShape();
        ctx.setLineDash([]);
      } else {
        r.noStroke();
        r.fill(p.c[0], p.c[1], p.c[2], p.a * 255);
        r.textFont('monospace');
        r.textSize(p.s * S);
        r.textAlign(p.align === 'center' ? 'center' : 'left', 'middle');
        r.text(p.txt, ox + p.x * S, oy + p.y * S);
      }
    });
  }

  function downloadBlob(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  /* renderComposition(session, containerEl, options)
   *   options: { variationSeed, mapping, speed (reproducción, por defecto 12×), onPlayEnd }
   *   devuelve: { ready, scene, params, warnings, play(), stop(), setVariation(seed), exportPNG(w,h), exportSVG(), resize(), destroy() } */
  function renderComposition(session, container, options) {
    options = options || {};
    if (typeof window === 'undefined' || !window.p5) throw new Error('p5.js no está cargado (lib/p5.min.js).');
    let scene = buildScene(session, options);
    let tNow = Infinity, playing = false, startMs = 0, inst = null, resizeTimer = null;
    const speed = options.speed || 12;
    const sizeFor = () => Math.max(240, Math.min(container.clientWidth || 600, 760));

    let readyResolve; const ready = new Promise((res) => { readyResolve = res; });

    const sketch = (p) => {
      p.setup = () => {
        const s = sizeFor();
        p.pixelDensity(Math.min(window.devicePixelRatio || 1, 2));
        const c = p.createCanvas(s, s);
        c.elt.setAttribute('role', 'img');
        c.elt.setAttribute('aria-label', 'Composición generativa construida con los datos de pulso de la sesión');
        c.elt.style.width = '100%'; c.elt.style.height = 'auto'; c.elt.style.display = 'block';
        p.noLoop();
        drawScene(p, scene, p.width, p.height, tNow);
        readyResolve();
      };
      p.draw = () => {
        if (playing) {
          tNow = (performance.now() - startMs) * speed;
          if (tNow >= scene.totalMs + 800) { playing = false; tNow = Infinity; p.noLoop(); if (options.onPlayEnd) options.onPlayEnd(); }
        }
        drawScene(p, scene, p.width, p.height, tNow);
      };
    };
    inst = new window.p5(sketch, container);

    const api = {
      ready,
      get scene() { return scene; },
      get params() { return { seed: scene.seed, stats: scene.stats, mapping: scene.mapping }; },
      get warnings() { return scene.warnings; },
      get canvas() { return inst && inst.canvas; },
      play() { playing = true; tNow = 0; startMs = performance.now(); inst.loop(); },
      stop() { playing = false; tNow = Infinity; inst.noLoop(); inst.redraw(); },
      setVariation(seed) {
        options.variationSeed = seed || '';
        scene = buildScene(session, options);
        playing = false; tNow = Infinity; inst.noLoop(); inst.redraw();
        return scene;
      },
      resize() {
        const s = sizeFor();
        if (!inst || Math.abs(s - inst.width) < 2) return;
        inst.resizeCanvas(s, s); inst.canvas.style.width = '100%'; inst.canvas.style.height = 'auto';
        if (!playing) inst.redraw();
      },
      fileBase() {
        const m = session.meta || {};
        return 'composicion_' + String(m.participante || 'sesion').replace(/[^\w\-]/g, '') + '_' + (scene.seedHash % 100000).toString(36);
      },
      exportPNG(w, h, download) {
        w = w || 3000; h = h || w;
        return new Promise((resolve, reject) => {
          const g = inst.createGraphics(w, h);
          g.pixelDensity(1);
          drawScene(g, scene, w, h, Infinity);
          g.elt.toBlob((blob) => {
            g.remove();
            if (!blob) { reject(new Error('No se pudo generar el PNG (¿resolución demasiado alta para este dispositivo?).')); return; }
            if (download !== false) downloadBlob(blob, api.fileBase() + '_' + w + 'x' + h + '.png');
            resolve(blob);
          }, 'image/png');
        });
      },
      exportSVG(download) {
        const svg = toSVG(scene, 2000);
        if (download !== false) downloadBlob(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), api.fileBase() + '.svg');
        return svg;
      },
      destroy() {
        window.removeEventListener('resize', onResize);
        if (inst) { inst.remove(); inst = null; }
      }
    };
    function onResize() { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => api.resize(), 120); }
    window.addEventListener('resize', onResize);
    return api;
  }

  return { MAPPING, validateSession, buildScene, toSVG, drawScene, renderComposition };
});
