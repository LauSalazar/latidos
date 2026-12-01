/* Pruebas del módulo abstracto (Node):  node test/abstract.test.js */
'use strict';
const fs = require('fs'), path = require('path');
const ABS = require('../abstract.js');
const demo = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'examples', 'sesion_demo_SINTETICA.json'), 'utf8'));
const pal = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'examples', 'paleta_marcadores.json'), 'utf8'));
const clone = (o) => JSON.parse(JSON.stringify(o));
let fails = 0;
const check = (n, c, x) => { console.log((c ? 'OK   ' : 'FALLO') + ' ' + n + (x ? '  ' + x : '')); if (!c) fails++; };
const SIZE = 96, T = ['manchas', 'campo', 'particulas'];

// paleta
check('Paleta de 6 colores y membresías que suman 1 por imagen', pal.colors.length === 6 && Object.values(pal.byId).every((m) => Math.abs(m.reduce((a, b) => a + b, 0) - 1) < 1e-9));
{
  const px = [[10, 10, 10], [250, 10, 10], [10, 250, 10], [10, 10, 250]].flatMap((c) => Array.from({ length: 30 }, () => c.slice()));
  const imgs = [{ id: 'a', pixels: px }];
  check('k-means determinista (misma entrada => misma paleta)', JSON.stringify(ABS.buildPalette(imgs, 4)) === JSON.stringify(ABS.buildPalette(imgs, 4)));
}

// determinismo
const m1 = ABS.buildModel(demo, pal), m2 = ABS.buildModel(clone(demo), pal);
T.forEach((t) => {
  const a = ABS.render(m1, t, SIZE), b = ABS.render(m2, t, SIZE);
  check('Determinista: ' + t, ABS.meanAbsDiff(a, b) === 0);
  check('Cubre todo el cuadrado, valores finitos en [0,1]: ' + t, a.every((v) => isFinite(v) && v >= 0 && v <= 1));
  let mn = 1, mx = 0; for (let i = 0; i < a.length; i += 3) { const l = (a[i] + a[i + 1] + a[i + 2]) / 3; mn = Math.min(mn, l); mx = Math.max(mx, l); }
  check('No es plano (hay contraste): ' + t, mx - mn > 0.25, 'rango de luminosidad ' + (mx - mn).toFixed(2));
});
check('La variación con semilla cambia la imagen', ABS.meanAbsDiff(ABS.render(ABS.buildModel(demo, pal, { variationSeed: 'x' }), 'campo', SIZE), ABS.render(m1, 'campo', SIZE)) > 1);
const src = fs.readFileSync(path.join(__dirname, '..', 'abstract.js'), 'utf8');
check('Sin Math.random() ni red', !/Math\.random\s*\(/.test(src.replace(/\/\*[\s\S]*?\*\//g, '')) && !/XMLHttpRequest/.test(src));

// los huecos no se rellenan: perder todas las lecturas de una imagen reduce su peso
{
  const d = clone(demo), orden = 12;
  d.estimaciones.forEach((e) => { if (e.imagen_orden === orden) { e.bpm_estimado = null; e.calidad_estado = 'sin_dedo'; } });
  const w0 = m1.slots.find((s) => s.orden === orden).w, w1 = ABS.buildModel(d, pal).slots.find((s) => s.orden === orden).w;
  check('Sin lecturas válidas en una imagen, su peso baja (el hueco es dato)', w1 < w0 * 0.8, w0.toFixed(2) + ' -> ' + w1.toFixed(2));
  check('…pero nunca a cero (la persona sí la vio)', w1 > 0);
}
// pérdida del color de imágenes no vistas
{
  const d = clone(demo), keep = 7;
  d.estimulos = d.estimulos.filter((s) => s.orden <= keep); d.estimaciones = d.estimaciones.filter((e) => e.imagen_orden <= keep);
  d.senal_cruda = d.senal_cruda.filter((e) => e.imagen_orden <= keep); d.eventos = d.eventos.filter((e) => e.imagen_orden <= keep);
  const m = ABS.buildModel(d, pal);
  check('Sesión interrumpida: solo aportan las 7 imágenes vistas', m.slots.length === 7 && m.sources.every((s) => s.slot <= keep));
  T.forEach((t) => check('Sesión interrumpida se dibuja completa: ' + t, ABS.render(m, t, SIZE).every((v) => isFinite(v))));
}
// sin color por BPM: dos sesiones con BPM muy distinto pero mismas imágenes usan los mismos colores
{
  const a = clone(demo), b = clone(demo);
  b.estimaciones.forEach((e) => { if (e.bpm_estimado !== null) e.bpm_estimado += 40; });
  const ca = new Set(ABS.buildModel(a, pal).sources.map((s) => s.cIdx)), cb = new Set(ABS.buildModel(b, pal).sources.map((s) => s.cIdx));
  check('El BPM no cambia qué colores se usan (solo vienen de las imágenes)', [...ca].sort().join() === [...cb].sort().join());
}
console.log(fails ? '\n' + fails + ' prueba(s) fallaron' : '\nTodas las pruebas pasaron');
process.exit(fails ? 1 : 0);
