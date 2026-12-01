#!/usr/bin/env node
/* Genera examples/sesion_demo_SINTETICA.json: una sesión SINTÉTICA para desarrollar y probar la composición.
 * NO es una medición. Incluye a propósito una pérdida de señal (imagen 7–8) y un tramo de calidad insuficiente (imagen 13)
 * para comprobar que los huecos se respetan.   Uso: node tools/make_demo_session.js */
'use strict';
const fs = require('fs'), path = require('path');
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const SEED = Number(process.argv[2]) || 20261129;
const CUSTOM = process.argv[2] !== undefined;
const SAME_PHYS = process.argv[4] === 'fisiologia-igual';     // mismo perfil fisiológico, solo cambia el ruido y el orden
const OUT = process.argv[3] || path.join(__dirname, '..', 'examples', 'sesion_demo_SINTETICA.json');
const rnd = mulberry32(SEED);
const vr = mulberry32((SEED ^ 0x9e3779b9) >>> 0);
const V = (CUSTOM && !SAME_PHYS)
  ? { bpmC: 54 + vr() * 32, spread: 6 + vr() * 24, ampK: 0.6 + vr() * 1.6, noiseK: 0.7 + vr() * 1.8 }
  : { bpmC: 63, spread: 20, ampK: 1, noiseK: 1 };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
const bank = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'images', 'bank.json'), 'utf8'));
const CAT = bank.categorias;

const order = bank.imagenes.slice();
for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }

const DUR = 10000, T0 = new Date('2026-11-29T15:00:00Z');
const estimulos = order.map((im, i) => ({ orden: i + 1, id: im.id, categoria: im.categoria, categoria_nombre: CAT[im.categoria], archivo: im.archivo, inicio_ms: i * DUR, fin_ms: (i + 1) * DUR, duracion_ms: DUR }));
const base = estimulos.map(() => V.bpmC + rnd() * V.spread);            // BPM base arbitrario por imagen (sintético)
const bpmAt = (t) => { const i = Math.min(19, Math.floor(t / DUR)); return base[i] + 2.2 * Math.sin(t / 2300) + 0.8 * Math.sin(t / 700); };

let LOST = [63000, 69500];          // sin dedo
let LOWQ = [124000, 129500];
if (CUSTOM && !SAME_PHYS) {
  const a = Math.round((20000 + vr() * 70000) / 1000) * 1000, b = Math.round((110000 + vr() * 70000) / 1000) * 1000;
  LOST = [a, a + 2500 + Math.round(vr() * 7000)]; LOWQ = [b, b + 3000 + Math.round(vr() * 6000)];
}        // dedo presente, lectura insuficiente
const inLost = (t) => t >= LOST[0] && t < LOST[1];
const inLow = (t) => t >= LOWQ[0] && t < LOWQ[1];
const stabilizing = (t) => t >= LOST[1] && t < LOST[1] + 8500;

// señal cruda a ~30 fps
const senal_cruda = [];
let phase = 0, t = 0;
while (t < 200000) {
  const dt = 33.3 + gauss() * 2.5; t += dt;
  const lost = inLost(t), low = inLow(t);
  phase += (bpmAt(t) / 60) * dt / 1000;
  const w = Math.sin(2 * Math.PI * phase) + 0.35 * Math.sin(4 * Math.PI * phase + 1);
  const amp = low ? 0.5 : V.ampK * (1.7 + 0.5 * Math.sin(t / 9000));
  const noise = low ? 1.4 : 0.3 * V.noiseK;
  const r = lost ? 150 + gauss() : 200 - amp * w + 2.5 * Math.sin(t / 7000) + noise * gauss();
  const o = estimulos[Math.min(19, Math.floor(t / DUR))];
  senal_cruda.push({ t_ms: +t.toFixed(1), r: +r.toFixed(2), g: lost ? 140 : +(40 + 0.2 * (-amp * w)).toFixed(2), b: lost ? 130 : 20, dedo_cubre: !lost, imagen_orden: o.orden, imagen_id: o.id });
}

const estimaciones = [];
for (let k = 1; k <= 199; k++) {
  const tt = k * 1000, o = estimulos[Math.min(19, Math.floor(tt / DUR))];
  let st = 'ok', bpm = +bpmAt(tt).toFixed(1), q = Math.round(88 + rnd() * 12), cover = true;
  if (inLost(tt)) { st = 'sin_dedo'; bpm = null; q = 0; cover = false; }
  else if (stabilizing(tt)) { st = 'estabilizando'; bpm = null; q = 0; }
  else if (inLow(tt)) { st = 'insuficiente'; bpm = null; q = Math.round(20 + rnd() * 20); }
  else if (rnd() < 0.05) { st = 'debil'; q = Math.round(55 + rnd() * 10); }
  estimaciones.push({
    participante: CUSTOM ? 'SINT-' + SEED : 'DEMO-SINTETICO', timestamp_iso: new Date(T0.getTime() + tt).toISOString(), tiempo_transcurrido_ms: tt,
    bpm_estimado: bpm, calidad_pct: q, calidad_estado: st, amplitud_pulsatil: bpm === null ? null : +(1.1 + 0.4 * Math.sin(tt / 9000) + 0.05 * gauss()).toFixed(3),
    canal: 'r', dedo_detectado: cover, imagen_orden: o.orden, imagen_id: o.id, categoria: o.categoria
  });
}

const sesion = {
  meta: {
    aplicacion: 'El cuerpo no cabe en un dato', version: '0.1.0', participante: CUSTOM ? 'SINT-' + SEED : 'DEMO-SINTETICO',
    fecha_hora_inicio_iso: T0.toISOString(), fecha_hora_inicio_local: '2026-11-29 10:00:00', tiempo_total_ms: 200000,
    estado: 'completa', motivo: null, imagenes_mostradas: 20, imagenes_previstas: 20, duracion_imagen_s: 10,
    orden_aleatorio_ids: order.map((o) => o.id),
    sintetico: true,
    aviso: 'DATOS SINTÉTICOS generados por tools/make_demo_session.js solo para desarrollo. No son una medición real.'
  },
  estimulos, estimaciones,
  eventos: [
    { tipo: 'senal_perdida', tiempo_ms: LOST[0], imagen_orden: estimulos[Math.min(19, Math.floor(LOST[0] / DUR))].orden },
    { tipo: 'dedo_recuperado', tiempo_ms: LOST[1], imagen_orden: estimulos[Math.min(19, Math.floor(LOST[1] / DUR))].orden }
  ],
  senal_cruda
};
const out = OUT;
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(sesion));
console.log('OK', out, (fs.statSync(out).size / 1024).toFixed(0) + ' KB', '| estimaciones', estimaciones.length, '| cruda', senal_cruda.length);
