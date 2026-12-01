#!/usr/bin/env node
/* Previsualiza las tres técnicas abstractas para una sesión.
 *   node tools/preview_abstract.js <sesion.json> <paleta.json> <carpeta-salida> [tamaño=640] [técnicas=manchas,campo,particulas]
 * Escribe un PNG por técnica. Sin dependencias (codificador PNG propio con zlib). */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const ABS = require('../abstract.js');

function crc32(buf) { let c, crc = ~0; for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return ~crc >>> 0; }
function chunk(type, data) { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); }
function pngEncode(rgba, w, h) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

if (require.main === module) {
  const [sesionP, paletaP, outDir, sizeA, tecA] = process.argv.slice(2);
  if (!sesionP || !paletaP || !outDir) { console.error('Uso: node tools/preview_abstract.js sesion.json paleta.json salida/ [tamaño] [técnicas]'); process.exit(1); }
  const size = Number(sizeA) || 640, techs = (tecA || 'manchas,campo,particulas').split(',');
  const session = JSON.parse(fs.readFileSync(sesionP, 'utf8')), palette = JSON.parse(fs.readFileSync(paletaP, 'utf8'));
  const model = ABS.buildModel(session, palette);
  fs.mkdirSync(outDir, { recursive: true });
  const base = path.basename(sesionP).replace(/\.json$/, '');
  techs.forEach((t) => {
    const t0 = Date.now(), buf = ABS.render(model, t, size);
    const out = path.join(outDir, base + '_' + t + '_' + size + '.png');
    fs.writeFileSync(out, pngEncode(ABS.toRGBA8(buf), size, size));
    console.log(t.padEnd(11), ((Date.now() - t0) / 1000).toFixed(1) + ' s', '->', out);
  });
}
module.exports = { pngEncode };
