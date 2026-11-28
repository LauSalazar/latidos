#!/usr/bin/env python3
"""Genera el banco de imágenes MARCADOR DE POSICIÓN (SVG abstractos) y images/bank.json.

No son fotografías: sirven para que la aplicación funcione de inmediato.
Reemplázalas por fotografías reales (ver README, sección «Reemplazar el banco de imágenes»).
Uso:  python3 tools/make_placeholders.py
"""
import json, math, os, random

OUT = os.path.join(os.path.dirname(__file__), '..', 'images')
os.makedirs(OUT, exist_ok=True)
W, H = 1080, 1920

CATS = [
    ('amenaza_tension', 'Amenaza y tensión', 'amenaza'),
    ('caos_saturacion', 'Caos y saturación', 'caos'),
    ('extraneza_incomodidad', 'Extrañeza e incomodidad', 'extraneza'),
    ('excitacion_positiva', 'Excitación positiva', 'excitacion'),
    ('neutralidad', 'Neutralidad', 'neutralidad'),
]

def grain(i):
    return (f'<filter id="g{i}"><feTurbulence type="fractalNoise" baseFrequency=".8" numOctaves="2" seed="{i}"/>'
            f'<feColorMatrix values="0 0 0 0 .5  0 0 0 0 .5  0 0 0 0 .5  0 0 0 .18 0"/></filter>')

def wrap(body, defs, i, label):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}">'
            f'<defs>{defs}{grain(i)}</defs>{body}'
            f'<rect width="{W}" height="{H}" filter="url(#g{i})"/>'
            f'<text x="{W/2}" y="{H-40}" text-anchor="middle" font-family="monospace" font-size="22" fill="#fff" fill-opacity=".28">'
            f'marcador de posición · {label} · reemplazar por fotografía</text></svg>')

def amenaza(k, rnd):
    hue = rnd.choice([0, 355, 8, 350])
    defs = (f'<radialGradient id="v" cx=".5" cy=".62" r=".75"><stop offset="0" stop-color="hsl({hue},70%,{14+k*2}%)"/>'
            f'<stop offset="1" stop-color="#030203"/></radialGradient>')
    b = f'<rect width="{W}" height="{H}" fill="url(#v)"/>'
    hy = H * (0.55 + 0.05 * k)
    b += f'<rect y="{hy}" width="{W}" height="{H-hy}" fill="#050405"/>'
    for _ in range(14 + k * 3):
        x = rnd.uniform(-50, W + 50); w = rnd.uniform(40, 160); h = rnd.uniform(300, 1100)
        b += f'<polygon points="{x},{hy} {x+w/2+rnd.uniform(-30,30)},{hy-h} {x+w},{hy}" fill="#050304" fill-opacity=".92"/>'
    # figura alta y oscura + dos rendijas de luz
    fx = W * rnd.uniform(.3, .7)
    b += f'<path d="M{fx-90},{hy+10} Q{fx-60},{hy-520} {fx},{hy-640} Q{fx+60},{hy-520} {fx+90},{hy+10} Z" fill="#020102"/>'
    b += f'<rect x="{fx-34}" y="{hy-560}" width="26" height="7" fill="hsl({hue},90%,60%)" fill-opacity=".85"/>'
    b += f'<rect x="{fx+10}" y="{hy-560}" width="26" height="7" fill="hsl({hue},90%,60%)" fill-opacity=".85"/>'
    return b, defs

def caos(k, rnd):
    b = f'<rect width="{W}" height="{H}" fill="hsl({rnd.randint(0,360)},90%,50%)"/>'
    for _ in range(260 + k * 30):
        c = f'hsl({rnd.randint(0,360)},{rnd.randint(70,100)}%,{rnd.randint(35,65)}%)'
        t = rnd.random()
        x, y = rnd.uniform(0, W), rnd.uniform(0, H)
        if t < .35:
            b += f'<circle cx="{x}" cy="{y}" r="{rnd.uniform(8,160)}" fill="{c}" fill-opacity=".75"/>'
        elif t < .7:
            b += f'<rect x="{x}" y="{y}" width="{rnd.uniform(10,400)}" height="{rnd.uniform(6,90)}" fill="{c}" transform="rotate({rnd.uniform(-90,90)} {x} {y})"/>'
        else:
            b += f'<polygon points="{x},{y} {x+rnd.uniform(-200,200)},{y+rnd.uniform(-200,200)} {x+rnd.uniform(-200,200)},{y+rnd.uniform(-200,200)}" fill="{c}" fill-opacity=".8"/>'
    for _ in range(40):
        x = rnd.uniform(0, W)
        b += f'<line x1="{x}" y1="0" x2="{x+rnd.uniform(-300,300)}" y2="{H}" stroke="#000" stroke-opacity=".25" stroke-width="{rnd.uniform(1,8)}"/>'
    return b, ''

def extraneza(k, rnd):
    base = rnd.choice([(200, 12, 80), (40, 14, 78), (160, 10, 76), (300, 10, 80)])
    b = f'<rect width="{W}" height="{H}" fill="hsl({base[0]},{base[1]}%,{base[2]}%)"/>'
    cols, rows = 6 + k, 10 + k
    for r in range(rows):
        for c in range(cols):
            x = (c + .5) * W / cols + math.sin(r * .9 + k) * 18
            y = (r + .5) * H / rows + math.cos(c * 1.1) * 14
            sz = W / cols * .36 * (1 + .25 * math.sin(r + c + k))
            dx, dy = rnd.uniform(-sz * .25, sz * .25), rnd.uniform(-sz * .2, sz * .2)
            b += f'<ellipse cx="{x}" cy="{y}" rx="{sz}" ry="{sz*.62}" fill="#f4f1ea" stroke="#222" stroke-width="2"/>'
            b += f'<circle cx="{x+dx}" cy="{y+dy}" r="{sz*.3}" fill="#1a1a1a"/><circle cx="{x+dx+sz*.08}" cy="{y+dy-sz*.08}" r="{sz*.07}" fill="#fff"/>'
    return b, ''

def excitacion(k, rnd):
    h = rnd.choice([20, 330, 45, 190])
    defs = (f'<radialGradient id="s" cx=".5" cy=".42" r=".8"><stop offset="0" stop-color="hsl({h},100%,78%)"/>'
            f'<stop offset=".5" stop-color="hsl({h+30},95%,58%)"/><stop offset="1" stop-color="hsl({h+80},80%,30%)"/></radialGradient>')
    b = f'<rect width="{W}" height="{H}" fill="url(#s)"/>'
    cx, cy = W * .5, H * .42
    n = 28 + k * 4
    for i in range(n):
        a = i * 2 * math.pi / n
        b += (f'<polygon points="{cx},{cy} {cx+math.cos(a-.05)*2000},{cy+math.sin(a-.05)*2000} {cx+math.cos(a+.05)*2000},{cy+math.sin(a+.05)*2000}" '
              f'fill="#fff" fill-opacity="{.10 if i%2 else .04}"/>')
    for _ in range(90):
        b += (f'<circle cx="{rnd.uniform(0,W)}" cy="{rnd.uniform(0,H)}" r="{rnd.uniform(4,26)}" '
              f'fill="hsl({rnd.randint(0,360)},100%,{rnd.randint(60,85)}%)" fill-opacity=".85"/>')
    b += f'<circle cx="{cx}" cy="{cy}" r="{150+k*20}" fill="#fff" fill-opacity=".35"/>'
    return b, defs

def neutralidad(k, rnd):
    g = 62 + k * 3
    b = f'<rect width="{W}" height="{H}" fill="hsl(40,6%,{g}%)"/>'
    b += f'<rect y="{H*.62}" width="{W}" height="{H*.38}" fill="hsl(40,6%,{g-8}%)"/>'
    b += f'<rect x="{W*.25}" y="{H*.34}" width="{W*.5}" height="{H*.28}" fill="hsl(40,5%,{g+10}%)"/>'
    b += f'<rect x="0" y="{H*.62}" width="{W}" height="2" fill="#000" fill-opacity=".12"/>'
    return b, ''

GEN = {'amenaza': amenaza, 'caos': caos, 'extraneza': extraneza, 'excitacion': excitacion, 'neutralidad': neutralidad}

bank = {
    'version': 1,
    'descripcion': 'Banco de imágenes MARCADOR DE POSICIÓN (abstractas, generadas por código). Sustituir por fotografías reales.',
    'marcador_de_posicion': True,
    'duracion_segundos': 10,
    'categorias': {c[0]: c[1] for c in CATS},
    'imagenes': []
}
for ci, (cid, cname, short) in enumerate(CATS):
    for k in range(1, 5):
        rnd = random.Random(1000 * (ci + 1) + k)
        body, defs = GEN[short](k, rnd)
        name = f'{short}_{k:02d}'
        with open(os.path.join(OUT, name + '.svg'), 'w', encoding='utf-8') as f:
            f.write(wrap(body, defs, ci * 10 + k, cname))
        bank['imagenes'].append({'id': name, 'categoria': cid, 'archivo': f'images/{name}.svg', 'credito': 'generada por código (marcador de posición)'})

with open(os.path.join(OUT, 'bank.json'), 'w', encoding='utf-8') as f:
    json.dump(bank, f, ensure_ascii=False, indent=2)
print('OK:', len(bank['imagenes']), 'imágenes en', os.path.abspath(OUT))
