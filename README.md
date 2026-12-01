# El cuerpo no cabe en un dato — prototipo

Aplicación web (HTML + CSS + JavaScript, sin dependencias ni servidores externos) que muestra 20 imágenes durante 10 s cada una mientras estima el pulso del participante con la cámara trasera y el flash del celular (fotopletismografía, PPG). Todo se procesa en el dispositivo; nada se envía a ningún lado.

> Medición experimental. No es un dispositivo médico. La aplicación no interpreta el pulso como emoción.

## Estado de la verificación (léelo primero)

| Qué | Cómo se comprobó | Resultado |
|---|---|---|
| Algoritmo de pulso | Pruebas con señales **sintéticas** (`node test/ppg.test.js`): 50–170 BPM, ruido, saturación, pérdida/recuperación de dedo | Error ≤ 1,4 BPM; con ruido puro casi nunca entrega un BPM |
| Flujo completo (4 pantallas, 20 imágenes, exportación, cierre de cámara) | Chrome real con una **cámara falsa** que reproduce un dedo rojo pulsando a 72 BPM | Ver «Prueba de extremo a extremo» al final |
| Sin dedo / sin señal | Chrome con cámara falsa sin pulso | No muestra BPM y no deja comenzar |
| **Tu celular real (dedo + flash reales)** | **Pendiente: solo tú puedes hacerlo** | Ver «Cómo probar la lectura» |

Lo que **no** puedo garantizar desde aquí es la calidad de la señal con tu modelo de celular. Depende del hardware, del navegador y de si permite encender el flash. Los umbrales de calidad están en `ppg.js` (objeto `CFG`) para que los ajustes si hace falta.

## Archivos

```
index.html            las 4 pantallas
style.css             estética
app.js                cámara/flash, experimento, registro y exportación
ppg.js                motor de estimación de pulso (módulo independiente)
images/               banco de imágenes + bank.json
serve.py              servidor local (opcional)
tools/make_placeholders.py   regenera el banco de marcadores de posición
test/ppg.test.js      pruebas del algoritmo (Node)
generative.js         composición generativa (pantalla 5): datos -> escena -> p5.js
lib/p5.min.js         p5.js 1.11.3 (copia local, licencia LGPL 2.1; se carga solo al abrir la pantalla 5)
examples/             sesion_demo_SINTETICA.json (datos sintéticos, solo para desarrollo)
tools/make_demo_session.js   regenera la sesión sintética
test/generative.test.js      pruebas del módulo generativo (Node)
```

## 1. Ejecutarla en tu computadora

Necesitas Python 3 (o cualquier servidor estático).

```bash
cd cuerpo-no-cabe-en-un-dato
python3 serve.py
# abre http://localhost:8000
```

No la abras con doble clic (`file://`): el navegador bloquea la cámara y la carga de `bank.json`. En `localhost` la cámara sí está permitida (en tu computadora usará la webcam; sirve para revisar el flujo, no la medición).

## 2. Abrirla desde tu celular (necesita HTTPS)

El navegador del celular **solo da acceso a la cámara en páginas HTTPS**. `http://192.168.x.x:8000` no sirve. Tres opciones, de más a menos fiable:

**A. Hosting estático (la más simple, sin instalar nada).**
Sube la carpeta completa a un servicio gratuito con HTTPS: arrastrándola a [app.netlify.com/drop](https://app.netlify.com/drop), o con GitHub Pages / Vercel / Cloudflare Pages. Abre el enlace `https://…` en el celular. La página solo entrega los archivos; las mediciones se procesan en el celular y no se envían a ningún sitio.

**B. Túnel HTTPS hacia tu computadora.**
Con el servidor corriendo (`python3 serve.py`), en otra terminal:
```bash
cloudflared tunnel --url http://localhost:8000
# o: ngrok http 8000
```
Abre en el celular la dirección `https://…` que imprimen.

**C. Certificado autofirmado en tu red Wi-Fi.**
```bash
python3 serve.py --https      # necesita openssl; imprime https://<IP>:8443
```
El celular mostrará una advertencia de certificado: *Avanzado → Continuar*. Suele funcionar en Chrome para Android, pero no está garantizado; si la cámara no se activa, usa A o B.

Abre el enlace en **Chrome (Android)** o Safari (iPhone), no dentro de Instagram/WhatsApp/otras apps.

## 3. Cómo probar la lectura de pulsaciones

1. Abre la app, escribe un código y pulsa **Comenzar**. Acepta el permiso de cámara.
2. Cubre **a la vez** la lente trasera y el flash con la yema del dedo. Presiona suave, sin apretar. Apoya la mano en una mesa y no te muevas.
3. Mira la pantalla 2:
   - El círculo de la izquierda debe verse **rojo/naranja uniforme** (dedo bien puesto).
   - La onda debe mostrar latidos regulares tras unos segundos.
   - Estados: *Sin señal* → *Estabilizando* (necesita 8 s) → *Señal estable*. El botón se habilita tras 4 lecturas estables seguidas (~12–15 s).
4. **Comprueba que es real:** levanta el dedo → debe decir *Sin señal* y el BPM debe volver a «—». Vuelve a ponerlo → se recupera. Compara el BPM con tu pulso en la muñeca (contando 30 s ×2) o con un reloj/pulsera: debería diferir en pocos BPM.
5. Si no llega a «Señal estable» en un minuto, prueba: otro dedo, menos presión, mano apoyada, quitar la funda si tapa el flash, o un lugar sin luz solar directa.

Compatibilidad:
- **Android + Chrome**: mejor caso; permite encender el flash desde el navegador.
- **iPhone/Safari**: el navegador no permite controlar el flash. La app lo detecta y lo informa; la lectura puede ser imposible o poco fiable. **No simula nada**: si no hay señal, no se puede comenzar.
- Alternativa técnica si tu celular no sirve: una banda/pulsera con Bluetooth LE (Web Bluetooth, solo Chrome Android) o importar el pulso desde otro dispositivo; la estructura de datos de `app.js` ya separa la «fuente de señal» del resto, así que se puede añadir otra fuente sin tocar el experimento.

## 4. Lo que hace la aplicación

- **Pantalla 1**: título, explicación, aviso de medición experimental, código anónimo y consentimiento.
- **Pantalla 2**: pide la cámara trasera, intenta encender el flash (`torch`), muestra la onda, BPM estimado y calidad. **Solo permite comenzar con señal estable.**
- **Pantalla 3**: cuenta atrás de 3 s y 20 imágenes en orden aleatorio (generador criptográfico, algoritmo Fisher–Yates), 10 s cada una, con fundido suave. Progreso discreto («4 / 20»), botón *Detener*, indicador mínimo de señal. La categoría **no** se muestra al participante. La pantalla se mantiene encendida (Wake Lock) si el navegador lo permite.
- **Pantalla 4**: apaga cámara y flash, resumen, gráfica de BPM a lo largo del tiempo con las imágenes marcadas, detalle por imagen (mín/mediana/máx, sin promedio global) y descargas.

### Cómo se estima el pulso (`ppg.js`)
Cada fotograma se reduce al promedio de R, G, B de la zona central. Cada segundo se analiza una ventana de hasta 10 s: remuestreo a 30 Hz, filtro pasa-banda, espectro (42–180 BPM) y verificación cruzada con detección de picos. **Solo se entrega un BPM si ambos métodos coinciden, la concentración espectral es suficiente y el pico destaca del ruido.** En cualquier otro caso `bpm_estimado` queda vacío (`null`). Se elige automáticamente el canal rojo o verde según el que dé mejor calidad (el rojo suele saturarse con el flash).

### Datos guardados
Tres descargas:

- `…_lecturas.csv`: una fila por segundo con `participante`, `timestamp_iso`, `fecha_hora_local`, `tiempo_transcurrido_ms`, `bpm_estimado`, `bpm_espectral`, `bpm_picos`, `calidad_pct`, `calidad_estado` (`ok` / `debil` / `insuficiente` / `estabilizando` / `sin_dedo`), `concentracion_espectral`, `prominencia_pico`, `metodos_coinciden`, `canal`, `amplitud_pulsatil`, `saturacion`, `fps_ventana`, `ventana_s`, `dedo_detectado`, `ventana_cruza_cambio_de_imagen`, `fraccion_ventana_en_imagen_actual`, `imagen_orden`, `imagen_id`, `categoria`.
- `…_sesion.json`: todo lo anterior más metadatos (orden aleatorio, navegador, flash, parámetros del algoritmo), la lista de `estimulos` con inicio/fin (ISO y ms), los `eventos` (señal perdida, dedo recuperado, página oculta, detenido) y la señal cruda.
- `…_senal-cruda.csv`: R, G, B por fotograma (~30/s) con la imagen vista en ese instante. Es el dato original: permite recalcular con otro algoritmo.

Notas para la composición generativa: cada estimación usa una ventana de hasta 10 s hacia atrás, igual a la duración de una imagen. Por eso casi todas las estimaciones mezclan la imagen actual con la anterior: `fraccion_ventana_en_imagen_actual` indica qué parte de la ventana corresponde a la imagen asociada (1 = toda). Las estimaciones más «limpias» por imagen son las de los últimos segundos de cada una; para un análisis fino por imagen usa la señal cruda (`…_senal-cruda.csv`), que sí está asociada fotograma a fotograma. No se calcula ni se descarga ningún «promedio de sesión».

## 5. Reemplazar el banco de imágenes

Las 20 imágenes incluidas son **marcadores de posición abstractos generados por código, no fotografías** (no pude descargar fotos desde mi entorno y no quise incluir material sin licencia). Para usar fotografías reales:

1. Copia tus archivos a `images/` (JPG/WebP, ideal vertical ~1080×1920, < 400 KB cada uno).
2. Edita `images/bank.json`: por cada entrada cambia `archivo` (y `credito`). Debe haber **exactamente 20 imágenes, 4 por cada una de las 5 categorías** (`amenaza_tension`, `caos_saturacion`, `extraneza_incomodidad`, `excitacion_positiva`, `neutralidad`); si no, la app lo avisa y no arranca.
3. Cambia `"marcador_de_posicion": true` a `false`.

Sugerencias: fuentes con licencia clara (Wikimedia Commons, Unsplash, Pexels), guardando autor y licencia en `credito`. Para fotografías perturbadoras, valora el aspecto ético con tu docente/comité y mantén el aviso previo y la opción de detener.

## 6. Limitaciones conocidas

- La PPG con cámara es una **estimación**; no sustituye un instrumento clínico y es sensible al movimiento, la presión, el frío y la luz.
- El navegador puede ajustar solo la exposición de la cámara y atenuar la señal; por eso se exige calidad estable antes de empezar.
- Si la pantalla se apaga o el navegador pasa a segundo plano, el sistema operativo puede detener la cámara; se registra como evento y la sesión se marca como interrumpida si la cámara se corta.
- Si se pierde el dedo durante el experimento, las imágenes siguen avanzando (para no alterar la duración de 10 s): esas estimaciones quedan sin BPM y con el evento `senal_perdida`.
- Los datos viven solo en la página: se pierden si la cierras antes de descargarlos.
- El navegador no confirma que el flash esté realmente encendido; el estado mostrado proviene de lo que informa el propio navegador.


## 7. Composición generativa (pantalla 5)

Al terminar una sesión, el botón **«Ver composición generativa»** (pantalla 4) dibuja los datos con p5.js. También puedes abrir cualquier `_sesion.json` ya descargado con **«Ya tengo una sesión: cargar JSON»** en la pantalla 1 (o arrastrándolo a la página). Descarga **PNG** (3000×3000) y **SVG** vectorial; **«Reproducir sesión»** la dibuja en orden temporal (12× más rápido que la sesión real).

Cómo se lee (todo es dato real, sin efectos añadidos):
- **Anillo completo** = la sesión, en sentido horario. Cada imagen ocupa el mismo ángulo (10 s). Las marcas de color del borde son etiquetas de categoría, **sin significado emocional**; las imágenes no vistas salen punteadas.
- **Anillo de onda** (gris claro): la señal cruda de la cámara, sin deriva. La altura es la amplitud medida; la opacidad refleja la calidad de lectura.
- **Anillo interior** (color): una ondulación por cada estimación de BPM. En cada segundo hay BPM÷60 ondas, el radio sitúa el BPM dentro del rango de esa sesión (escala **relativa**) y el contorno tiembla más cuanto más varió el BPM dentro de esa imagen.
- **Huecos**: donde no hay dedo, está estabilizando o la calidad es insuficiente no se dibuja nada. No se interpola ni se rellena. Las marcas radiales blancas indican pérdidas y recuperaciones de señal.

Reglas de diseño: determinista (misma sesión => misma imagen; la «firma» sale de un hash de participante + fecha), sin `Math.random()`, sin red, sin lenguaje emocional. El botón «Otra variación» (o `?seed=abc` en la dirección) solo cambia el temblor del contorno con otra semilla, nunca los datos. Todo el mapeo datos -> forma está en el objeto `MAPPING` de `generative.js` y se puede ajustar (`buildScene(json, { mapping: {...} })`).

Uso desde otro código: `GEN.buildScene(json)` es una función pura (sin p5 ni DOM) que devuelve la lista de primitivas; sirve para otras salidas (plotter, Processing, TouchDesigner). `GEN.renderComposition(json, elemento, opciones)` la dibuja con p5.

Detalles a tener en cuenta:
- Cada ondulación de BPM se ubica según el **instante real** de su último segundo, no según la etiqueta `imagen_orden`. Una estimación calculada justo al cambiar de imagen mira el segundo final de la anterior, y así queda donde corresponde.
- Si la sesión tiene menos de 30 % de lecturas válidas, la app avisa y dibuja solo lo medido.
- Pruebas: `node test/generative.test.js`. La sesión de `examples/` es **sintética**: la imagen que produce no es una medición.


## 8. Previsualizaciones abstractas (experimental, aún sin integrar a la app)

`abstract.js` genera un campo de color difuminado que cubre todo el cuadrado, con tres técnicas (`manchas`, `campo`, `particulas`). Los colores salen de las 20 imágenes del banco (k-means a 6 colores, igual para todos; `examples/paleta_marcadores.json`); el peso, la posición y el movimiento de cada color dependen de la señal registrada durante cada imagen. **Ningún color depende del BPM.**

```bash
node tools/preview_abstract.js examples/sesion_demo_SINTETICA.json examples/paleta_marcadores.json salida/ 800
node test/abstract.test.js
```
En el navegador, la paleta se calcula con `ABS.paletteFromBank('images/bank.json', 6)` (hay que recalcularla cuando cambies el banco por fotografías reales).

Limitación conocida, medida con sesiones sintéticas: la imagen es **muy sensible**. Cambiar una sola muestra de la señal en 0,01 ya altera el resultado, y dos sesiones con la misma fisiología (solo distinto ruido y orden) difieren tanto como dos sesiones de fisiologías distintas. Es decir, hoy cada imagen es única, pero todavía no es estable respecto del cuerpo (medir dos veces a la misma persona no daría imágenes parecidas). Antes de fijar el mapeo conviene probarlo con sesiones reales de piloto.

**Rayas (técnica B, `campo`).** Capa de rayas que sigue la deformación del campo, aparece por zonas y toma su color de otra región de la misma composición. Parámetros en `MAPPING.stripes` (`strength`, `widthFrac`, `countMin/Max`…); `render(modelo, 'campo-liso')` la dibuja sin rayas. Su cantidad sube con el BPM medio; el ángulo y la fase salen de la huella de la señal (arbitrarios pero reproducibles). Con deformación fuerte aparecen pliegues finos, como en el papel marmoleado; se pueden suavizar bajando `warp.ampMax`.
