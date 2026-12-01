/* Pruebas del módulo generativo (Node):  node test/generative.test.js
 * Usa la sesión SINTÉTICA de examples/. Comprueba las reglas de honestidad del módulo. */
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const GEN = require('../generative.js');
const demo = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'examples', 'sesion_demo_SINTETICA.json'), 'utf8'));

let fails = 0;
const check = (name, cond, extra) => { console.log((cond ? 'OK   ' : 'FALLO') + ' ' + name + (extra ? '  ' + extra : '')); if (!cond) fails++; };
const clone = (o) => JSON.parse(JSON.stringify(o));
const hash = (s) => crypto.createHash('sha1').update(JSON.stringify(s.prims)).digest('hex');

// 1) validación
const v = GEN.validateSession(demo);
check('Sesión demo válida', v.ok && v.errors.length === 0, JSON.stringify(v.stats));
check('Avisa que los datos son sintéticos', v.warnings.some((w) => /SINT/.test(w)));
check('JSON inválido -> error claro', !GEN.validateSession({}).ok && !GEN.validateSession(null).ok && !GEN.validateSession([]).ok);
check('Sin estímulos -> error', !GEN.validateSession(Object.assign(clone(demo), { estimulos: [] })).ok);
{
  const d = clone(demo); d.estimaciones.forEach((e, i) => { if (i % 5) { e.bpm_estimado = null; } });
  check('Pocas lecturas válidas -> aviso (no error)', GEN.validateSession(d).ok && GEN.validateSession(d).warnings.some((w) => /huecos/.test(w)));
}

// 2) determinismo
const s1 = GEN.buildScene(demo), s2 = GEN.buildScene(clone(demo));
check('Determinista: misma sesión => misma escena', hash(s1) === hash(s2));
check('Variación cambia la escena, y es reproducible', hash(GEN.buildScene(demo, { variationSeed: 'a' })) !== hash(s1) && hash(GEN.buildScene(demo, { variationSeed: 'a' })) === hash(GEN.buildScene(demo, { variationSeed: 'a' })));
{
  const d = clone(demo); d.meta.participante = 'OTRO';
  check('Otro participante => otra firma', hash(GEN.buildScene(d)) !== hash(s1));
}
const src = fs.readFileSync(path.join(__dirname, '..', 'generative.js'), 'utf8');
check('El código no usa Math.random()', !/Math\.random\s*\(/.test(src));
check('El código no usa red (fetch/XMLHttpRequest)', !/fetch\s*\(|XMLHttpRequest/.test(src));

// 3) huecos: nada se dibuja donde no hay dato
const nullEst = demo.estimaciones.filter((e) => e.bpm_estimado === null);
const validEst = demo.estimaciones.filter((e) => e.bpm_estimado !== null);
const bpmPrims = s1.prims.filter((p) => p.layer === 'bpm');
check('Una ondulación de BPM por cada estimación válida (ni más ni menos)', bpmPrims.length === validEst.length, bpmPrims.length + ' / ' + validEst.length);
const nullTimes = new Set(nullEst.map((e) => e.tiempo_transcurrido_ms));
check('Ninguna ondulación de BPM en instantes sin lectura', !bpmPrims.some((p) => nullTimes.has(p.t)));
check('Hay estimaciones nulas en la demo (la prueba es significativa)', nullEst.length >= 10, String(nullEst.length));
const LOST = demo.eventos.filter((e) => e.tipo === 'senal_perdida' || e.tipo === 'dedo_recuperado').map((e) => e.tiempo_ms);
const rawPrims = s1.prims.filter((p) => p.layer === 'cruda');
check('Señal cruda: ningún trazo durante la pérdida de dedo', !rawPrims.some((p) => p.t < LOST[1] && p.t1 > LOST[0]));
check('Señal cruda: sí hay trazo antes y después de la pérdida', rawPrims.some((p) => p.t1 <= LOST[0]) && rawPrims.some((p) => p.t >= LOST[1]));
check('Eventos de pérdida/recuperación marcados', s1.prims.filter((p) => p.layer === 'evento').length === 2);

// 4) geometría
const all = s1.prims.filter((p) => p.k === 'poly').flatMap((p) => p.pts);
check('Coordenadas finitas', all.every((q) => isFinite(q[0]) && isFinite(q[1])));
check('Todo cabe en el lienzo', all.every((q) => q[0] >= 0 && q[0] <= 1 && q[1] >= 0 && q[1] <= 1));
check('Opacidades en [0,1]', s1.prims.every((p) => p.a >= 0 && p.a <= 1));
check('20 marcas de categoría', s1.prims.filter((p) => p.layer === 'categoria').length === 20);

// 5) sesión interrumpida
{
  const d = clone(demo), keep = 7;
  d.estimulos = d.estimulos.filter((s) => s.orden <= keep);
  d.estimaciones = d.estimaciones.filter((e) => e.imagen_orden <= keep);
  d.senal_cruda = d.senal_cruda.filter((e) => e.imagen_orden <= keep);
  d.eventos = d.eventos.filter((e) => e.imagen_orden <= keep);
  d.meta.estado = 'interrumpida'; d.meta.motivo = 'detenido_por_el_participante'; d.meta.imagenes_mostradas = keep;
  const s = GEN.buildScene(d);
  check('Sesión interrumpida: 13 slots vacíos punteados', s.prims.filter((p) => p.layer === 'slot-vacio').length === 13);
  check('Sesión interrumpida: 7 marcas con dato', s.prims.filter((p) => p.layer === 'categoria').length === 7);
  check('Sesión interrumpida: avisa', s.warnings.some((w) => /interrumpida/.test(w)));
  check('Sesión interrumpida: texto «7 / 20 imágenes»', s.prims.some((p) => p.k === 'text' && p.txt === '7 / 20 imágenes'));
}

// 6) sin lenguaje emocional en lo que se dibuja ni en las descripciones
const BAD = /miedo|felic|estr[eé]s|tranquil|ansied|calma|emoci[oó]n(?!es)|alegr|tristez|nervios/i;
const texts = s1.prims.filter((p) => p.k === 'text').map((p) => p.txt).join(' | ');
check('Textos dibujados sin lenguaje emocional', !BAD.test(texts.replace(/Sin interpretación de emociones/, '')), texts.slice(0, 80));
check('Descripciones sin atribuir emociones al BPM', !BAD.test(GEN.MAPPING.descriptions.join(' ').replace(/sin significado emocional/g, '')));

// 7) SVG
const svg = GEN.toSVG(s1, 1000);
check('SVG bien formado (cabecera, cierre, polilíneas)', svg.startsWith('<svg') && svg.trim().endsWith('</svg>') && (svg.match(/<polyline/g) || []).length === s1.prims.filter((p) => p.k === 'poly').length);

console.log(fails ? '\n' + fails + ' prueba(s) fallaron' : '\nTodas las pruebas pasaron');
process.exit(fails ? 1 : 0);
