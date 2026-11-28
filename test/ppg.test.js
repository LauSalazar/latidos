/* Prueba del algoritmo con señales SINTÉTICAS (solo para validar el código de procesamiento;
 * la aplicación nunca usa datos sintéticos). Ejecutar:  node test/ppg.test.js */
'use strict';
const PPG = require('../ppg.js');

let seed = 12345;
function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
function gauss() { return Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd()); }

// Genera fotogramas ~30 fps con jitter y descartes ocasionales.
function simulate({ hr, seconds, amp = 1.5, noise = 0.3, dc = 200, covered = true, hrv = 0.01, drift = 3, motion = 0 }) {
  const an = new PPG.Analyzer();
  let t = 0, phase = 0, results = [], nextTick = 1000;
  while (t < seconds * 1000) {
    let dt = 33.3 + gauss() * 3;
    if (rnd() < 0.03) dt += 33;
    t += dt;
    const f = (hr / 60) * (1 + hrv * Math.sin(t / 4000));
    phase += (f * dt) / 1000;
    const w = Math.sin(2 * Math.PI * phase) + 0.35 * Math.sin(4 * Math.PI * phase + 1);
    let r = dc - amp * w + drift * Math.sin(t / 7000) + noise * gauss();
    if (motion && rnd() < 0.02) r += gauss() * motion;
    r = Math.min(255, r);
    const g = covered ? 40 + 0.2 * (-amp * w) + noise * 0.3 * gauss() : r;
    const b = covered ? 20 : r;
    an.push(t, r, g, b, covered ? PPG.isCovered(r, g, b) : PPG.isCovered(r, g, b));
    if (t >= nextTick) { results.push(an.analyze(t)); nextTick += 1000; }
  }
  return results;
}

let fails = 0;
function check(name, cond, extra) { console.log((cond ? 'OK   ' : 'FALLO') + ' ' + name + (extra ? '  ' + extra : '')); if (!cond) fails++; }

// 1) Frecuencias distintas, señal limpia
[50, 60, 72, 90, 110, 140, 170].forEach(hr => {
  const res = simulate({ hr, seconds: 30 });
  const last = res.slice(-10).filter(r => r.status === 'ok');
  const errs = last.map(r => Math.abs(r.bpm - hr));
  const maxErr = errs.length ? Math.max(...errs) : 99;
  check(`BPM ${hr} limpio`, last.length >= 8 && maxErr <= 3, `(ok=${last.length}/10, err máx=${maxErr.toFixed ? maxErr.toFixed(1) : maxErr})`);
});

// 2) Señal ruidosa moderada
{
  const res = simulate({ hr: 78, seconds: 30, amp: 1.0, noise: 0.5 });
  const last = res.slice(-10).filter(r => r.bpm !== null);
  const maxErr = Math.max(...last.map(r => Math.abs(r.bpm - 78)), 0);
  check('BPM 78 ruido moderado: lo que se reporta es correcto', last.length === 0 || maxErr <= 4, `(reportadas=${last.length}/10, err máx=${maxErr.toFixed(1)})`);
}

// 3) Solo ruido (sin pulso): nunca debe reportar 'ok'
{
  let okCount = 0, reported = 0, total = 0;
  for (let rep = 0; rep < 20; rep++) {
    seed = 1000 + rep * 77;
    const res = simulate({ hr: 70, seconds: 25, amp: 0.0, noise: 0.5 });
    res.slice(-12).forEach(r => { total++; if (r.status === 'ok') okCount++; if (r.bpm !== null) reported++; });
  }
  check('Solo ruido: falsos "ok" < 1 % y BPM reportado < 5 %', okCount / total < 0.01 && reported / total < 0.05, `(ok=${okCount}/${total}, con BPM=${reported}/${total})`);
}

// 4) Sin dedo
{
  const res = simulate({ hr: 70, seconds: 20, covered: false, dc: 180 });
  check('Sin dedo -> sin_dedo y bpm nulo', res.slice(-5).every(r => r.status === 'sin_dedo' && r.bpm === null));
}

// 5) Pérdida y recuperación de señal
{
  const an = new PPG.Analyzer();
  let t = 0, phase = 0, statusAt = {};
  while (t < 40000) {
    t += 33.3;
    const hasFinger = t < 20000 || t > 25000;
    phase += (75 / 60) * 33.3 / 1000;
    const w = Math.sin(2 * Math.PI * phase);
    const r = hasFinger ? 200 - 1.5 * w + 0.3 * gauss() : 150 + gauss();
    const g = hasFinger ? 40 : 140, b = hasFinger ? 20 : 130;
    an.push(t, r, g, b, PPG.isCovered(r, g, b));
    if (Math.round(t / 33.3) % 30 === 0) statusAt[Math.round(t / 1000)] = an.analyze(t);
  }
  check('Con dedo a los 19 s hay estimación', ['ok', 'debil'].includes(statusAt[19].status), statusAt[19].status);
  check('A los 23 s (sin dedo) estado sin_dedo y bpm nulo', statusAt[23].status === 'sin_dedo' && statusAt[23].bpm === null);
  check('A los 27 s (dedo vuelve) estabilizando y bpm nulo', statusAt[27].status === 'estabilizando' && statusAt[27].bpm === null);
  check('A los 39 s se recupera', ['ok', 'debil'].includes(statusAt[39].status), statusAt[39].status);
}

// 6) Saturación del canal rojo: debe usarse el verde
{
  const res = simulate({ hr: 84, seconds: 30, dc: 262, amp: 1.5 });
  const last = res.slice(-8).filter(r => r.bpm !== null);
  check('Rojo saturado: no se inventa nada (BPM nulo o correcto)', last.every(r => Math.abs(r.bpm - 84) <= 4), `(reportadas=${last.length}/8, canal=${res[res.length - 1].channel})`);
}

console.log(fails ? `\n${fails} prueba(s) fallaron` : '\nTodas las pruebas pasaron');
process.exit(fails ? 1 : 0);
