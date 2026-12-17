"""
wieser.ventures - 3D-Szene "Die Schlucht" (aktueller Stand)

Das Zeichen (assets/logo/wieser-ventures-zeichen.svg) steht 80 m breit im Raum. Die beiden Blaetter
sind zu langen Waenden hochgezogen; die Kamera fliegt ins V. Darin liegt auf 7 m Hoehe ein Steg mit
senkrechtem Galerieband, in dem die Projekte als beleuchtete Nischen sitzen. Die letzte Nische heisst
"Right now". Am Ende des Gangs faellt Himmelslicht frontal entgegen: eine unklare Zukunft, aber gross.

Farbfassungen (--colorway):
  blatt     Blaetter in Patina, Himmel und Boden in Petrol wie im Logo
  umgebung  Blaetter weiss, Himmel und Boden in Patina
  boden     Blaetter weiss, Himmel Petrol, Boden in Patina
  ton       graues Modell zum Pruefen der Formen

Aufruf (PowerShell, im Projektordner):
  & "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe" --background --factory-startup `
      --python-exit-code 1 --python 3d/scripts/szene.py -- --colorway all --quality preview

Optionen nach "--":
  --colorway blatt|umgebung|boden|ton|all
  --quality preview|mid|final   800x450/32, 1280x720/64, 1600x900/192 Samples
  --views A1-zeichen,E1-ende    nur diese Ansichten (Standard: alle)
  --out farben-v1               Name des Render-Ordners unter 3d/renders

Achsen: X nach rechts, Y in die Tiefe (Blickrichtung), Z nach oben. Masse in Metern.
"""
import argparse
import math
import os
import re
import sys
import time

import bmesh
import bpy
from mathutils import Vector

try:
    HERE = os.path.dirname(os.path.abspath(__file__))
except NameError:
    HERE = os.path.join(os.getcwd(), "3d", "scripts")
ROOT = os.path.normpath(os.path.join(HERE, "..", ".."))
SVG_PATH = os.path.join(ROOT, "assets", "logo", "wieser-ventures-zeichen.svg")
BLEND_DIR = os.path.join(ROOT, "3d", "blend")
RENDER_DIR = os.path.join(ROOT, "3d", "renders")

X_AXIS, Y_AXIS, Z_AXIS = Vector((1.0, 0.0, 0.0)), Vector((0.0, 1.0, 0.0)), Vector((0.0, 0.0, 1.0))
ORIGIN = Vector((0.0, 0.0, 0.0))

# ------------------------------------------------------------------ Masse
ARC_SEGMENTS = 72     # Stuetzpunkte pro Kreisbogen des Logos
DEPTH = 100.0         # Laenge der Schlucht (1 Logo-Einheit = 1 m, Zeichen 80 m breit, 36 m hoch)
RING = 2.0            # Unterteilung der Waende entlang Y (saubere Schattierung)
BEVEL = 0.25          # Kantenrundung
WALK_Z = 7.0          # Hoehe des Stegs; der Spalt ist dort gut 4 m breit
WALK_Y0 = 0.5         # Steg beginnt knapp hinter der Front
BAND_Y0 = 2.0         # Galerieband beginnt hinter 2 m starker Kante, damit die Logo-Form vorn intakt bleibt
BAND_H = 3.6          # Hoehe der senkrechten Galeriewand ueber dem Steg
FILL_Z = WALK_Z - 0.7  # Oberkante der Fuellung zwischen den Blaettern unter dem Steg (der Steg ist 0,5 m dick, die Schnittkoerper reichen 0,6 m unter ihn)
LIP_Y = WALK_Y0       # Tiefe der Lippe vorn: so weit reicht die Fuellung bis zur Stegoberkante, davor steht die Figur geschlossen
NICHE_MARGIN = (0.25, 0.25, 0.30)   # Rand zwischen Foto und Nischenoeffnung: seitlich, unten, oben
NICHE_REF_LAMP = 1.28               # Lampenflaeche der Standardnische (Tiefe 1,0 x 0,8, Breite 2,0 - 0,4) = 60 W


def _niche(y, side, pw, ph, d, sill, kind="project", color="warm", boost=1.0):
    """Eine Nische nach dem Format ihres Fotos: pw x ph Meter Foto, die Oeffnung ist das Foto plus Rand, d = Tiefe,
    sill = Unterkante ueber dem Steg. Die Lampe waechst mit ihrer Flaeche, damit grosse und kleine Nischen gleich
    hell wirken; hohe Fotos bekommen zusaetzlich eine schwache Lampe von unten (sonst bleibt ihr Fuss dunkel)."""
    mx, mb, mt = NICHE_MARGIN
    w, h = pw + 2 * mx, ph + mb + mt
    lamp = (d * 0.8) * (w - 0.4)
    return {"y": y, "side": side, "pw": pw, "ph": ph, "w": w, "h": h, "d": d, "sill": sill, "kind": kind,
            "color": color, "energy": round(60.0 * boost * lamp / NICHE_REF_LAMP, 1), "uplight": ph >= 2.0}


# Sieben Nischen (sechs Schritte aus Gregors freigegebenen Texten plus "Right now"), alle vor der Schlussstrecke
# ins Licht (ab y = 66 keine Nischen mehr): beim Vorbeigehen dreht sich die Kamera zu jeder Nische, das Ende bleibt
# ein ungestoerter Gang ins Licht. Mindestens 8 m von Mitte zu Mitte (sonst greifen die Kameradrehungen ineinander);
# die Backschnitte in bake_web.py (Y_CUTS) liegen zwischen den Nischen. Die Form folgt dem Inhalt: Schachbrett
# quadratisch, "Under 15 percent" ein schmaler Schlitz, das Studio breit, UNFILTERED gross und tief, "Day one" klein
# auf Augenhoehe, "Right now" hoch.
NICHES = [
    _niche(15.0, "L", 1.5, 1.5, 1.0, 0.80),                                       # 01  0 -> 90+
    _niche(23.0, "R", 0.7, 2.4, 1.0, 0.35),                                       # 02  Under 15 percent
    _niche(32.0, "L", 1.5, 1.65, 1.0, 0.70),                                      # 03  Giving first
    _niche(41.0, "R", 2.6, 1.5, 1.0, 0.90),                                       # 04  The studio
    _niche(50.0, "L", 3.2, 2.0, 1.4, 0.55),                                       # 05  UNFILTERED by UNHYDE
    _niche(58.0, "R", 1.0, 1.0, 1.2, 1.05),                                       # 06  Day one
    _niche(66.0, "L", 1.1, 2.4, 1.0, 0.30, kind="right-now", color="patina", boost=1.5),   # 07  Right now
]

# ------------------------------------------------------------------ Himmelslicht am Ende
LIGHT_WALL_Y = DEPTH + 40.0   # leuchtende Flaeche hinter dem Ende des Gangs
LIGHT_WALL_STRENGTH = 80.0     # so hell, dass die Oeffnung auch bei gesenkter Belichtung ueberstrahlt
LIGHT_SPOT_POWER = 4000.0     # Strahler, der frontal in den Gang leuchtet
FOG_Y0 = 70.0                 # Dunst erst im hinteren Teil des Gangs, vorn bleibt die Luft klar
FOG_DENSITY = 0.004           # macht das Licht als Schein sichtbar
FOG_ANISOTROPY = 0.7          # Vorwaertsstreuung: blickt man ins Licht, leuchtet der Dunst
# Lichtstrahlen und Schein als Bildeffekt (wie spaeter live auf der Website)
RAY_VIEWS = ("N1-gang", "E1-ende", "E2-licht")
RAY_EXPOSURE = -1.6           # Blick ins Licht: Belichtung runter wie beim Auge, nur die Oeffnung strahlt
RAY_THRESHOLD = 0.85          # nur die hellsten Bildteile erzeugen Strahlen
RAY_STEPS = 48
RAY_LENGTH = 0.85             # wie weit die Strahlen Richtung Lichtzentrum abgetastet werden
RAY_DECAY = 0.965
RAY_STRENGTH = 0.9
RAY_PATTERN = [(7, 0.9), (13, 0.6), (23, 0.45), (41, 0.3)]  # Strahlenkranz: Frequenz rund um die Mitte, Gewicht
BLOOM_STRENGTH = 0.35

EYE = WALK_Z + 1.7
CAMERAS = {  # Name: (Position, Zielpunkt, Brennweite in mm)
    "A1-zeichen": ((0.0, -150.0, 9.0), (0.0, 0.0, 17.0), 55),
    "A2-anflug": ((0.0, -26.0, 13.0), (0.0, 40.0, 12.5), 24),
    "S0-eingang": ((0.0, -22.0, WALK_Z + 2.5), (0.0, 30.0, WALK_Z + 2.0), 26),
    "N1-gang": ((0.0, 8.0, EYE), (0.0, 70.0, WALK_Z + 3.2), 22),
    "E1-ende": ((0.0, 66.0, EYE), (0.0, 200.0, EYE + 3.0), 24),
    "E2-licht": ((0.0, 90.0, EYE), (0.0, 200.0, EYE + 2.0), 24),
    # N2-nah wird aus der hervorgehobenen Nische berechnet
}

QUALITY = {
    "preview": {"res": (800, 450), "samples": 32},
    "mid": {"res": (1280, 720), "samples": 64},
    "final": {"res": (1600, 900), "samples": 192},
}


# ------------------------------------------------------------------ Farben
def srgb(hexstr):
    """Hex-Farbe (sRGB) in lineares RGB umrechnen."""
    h = hexstr.lstrip("#")
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c)


def normalized(rgb):
    m = max(rgb)
    return tuple(c / m for c in rgb)


def scaled(rgb, k):
    return tuple(c * k for c in rgb)


PETROL = srgb("#156082")
PATINA = srgb("#5fa894")
LOGO_WHITE = (0.82, 0.83, 0.82)
WARM = (1.0, 0.78, 0.55)
WHITE_LIGHT = (0.9, 0.97, 1.0)
HEAVEN_LIGHT = (1.0, 0.95, 0.85)
COOL_SUN = (5.5, (0.97, 0.98, 1.0))

COLORWAYS = {
    "blatt": {"leaf": PATINA, "sky": PETROL, "ground": scaled(PETROL, 0.22), "walk": (0.02, 0.03, 0.036),
              "line": WHITE_LIGHT, "sun": COOL_SUN},
    "umgebung": {"leaf": LOGO_WHITE, "sky": PATINA, "ground": scaled(PATINA, 0.3), "walk": scaled(PATINA, 0.12),
                 "line": WHITE_LIGHT, "sun": COOL_SUN},
    "boden": {"leaf": LOGO_WHITE, "sky": PETROL, "ground": scaled(PATINA, 0.45), "walk": scaled(PATINA, 0.12),
              "line": WHITE_LIGHT, "sun": COOL_SUN},
    "ton": {"leaf": (0.38, 0.36, 0.33), "sky": (0.012, 0.02, 0.024), "ground": (0.03, 0.03, 0.03),
            "walk": (0.03, 0.03, 0.03), "line": normalized(PATINA), "sun": (2.5, (1.0, 0.95, 0.88))},
}


# ------------------------------------------------------------------ Logo lesen
NUM = r"-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?"


def arc_points(x1, y1, rx, ry, rot, large, sweep, x2, y2, n):
    """SVG-Bogen (Endpunkt-Schreibweise) in Punkte umrechnen, nach SVG-Spezifikation F.6.5."""
    if abs(rx - ry) > 1e-9 or abs(rot) > 1e-9:
        raise ValueError("Nur Kreisboegen ohne Drehung werden unterstuetzt")
    r = rx
    dx, dy = (x1 - x2) / 2.0, (y1 - y2) / 2.0
    lam = (dx * dx + dy * dy) / (r * r)
    if lam > 1.0:
        r *= math.sqrt(lam)
    coef = math.sqrt(max(0.0, (r * r - dx * dx - dy * dy) / (dx * dx + dy * dy)))
    if large == sweep:
        coef = -coef
    cxp, cyp = coef * dy, -coef * dx
    cx, cy = cxp + (x1 + x2) / 2.0, cyp + (y1 + y2) / 2.0
    t1 = math.atan2((dy - cyp) / r, (dx - cxp) / r)
    t2 = math.atan2((-dy - cyp) / r, (-dx - cxp) / r)
    dt = t2 - t1
    if sweep and dt < 0:
        dt += 2 * math.pi
    elif not sweep and dt > 0:
        dt -= 2 * math.pi
    return [(cx + r * math.cos(t1 + dt * i / n), cy + r * math.sin(t1 + dt * i / n)) for i in range(n + 1)]


def parse_path(d):
    toks = re.findall(r"[A-Za-z]|" + NUM, d)
    pts, cur, i = [], None, 0
    while i < len(toks):
        t = toks[i]
        if t == "M":
            cur = (float(toks[i + 1]), float(toks[i + 2]))
            pts.append(cur)
            i += 3
        elif t == "A":
            rx, ry, rot, large, sweep, x2, y2 = (float(v) for v in toks[i + 1:i + 8])
            pts.extend(arc_points(cur[0], cur[1], rx, ry, rot, int(large), int(sweep), x2, y2, ARC_SEGMENTS)[1:])
            cur = (x2, y2)
            i += 8
        elif t in "Zz":
            i += 1
        else:
            raise ValueError(f"Pfadbefehl {t!r} wird nicht unterstuetzt")
    if len(pts) > 1 and math.dist(pts[0], pts[-1]) < 1e-6:
        pts.pop()
    return pts


def read_leaves():
    """Beide Blaetter als (x, z)-Polygone in Metern; der Treffpunkt unten liegt bei (0, 0)."""
    with open(SVG_PATH, encoding="utf-8") as fh:
        txt = fh.read()
    if "transform" in txt:
        raise RuntimeError("SVG enthaelt transform - Skript muss angepasst werden")
    leaves = [parse_path(d) for d in re.findall(r'<path\b[^>]*?\sd="([^"]+)"', txt)]
    if len(leaves) != 2:
        raise RuntimeError(f"Erwartet 2 Blaetter im SVG, gefunden: {len(leaves)}")
    by = max(y for leaf in leaves for _, y in leaf)
    low = [x for leaf in leaves for x, y in leaf if abs(y - by) < 1e-6]
    bx = sum(low) / len(low)
    conv = [[(x - bx, by - y) for x, y in leaf] for leaf in leaves]
    conv.sort(key=lambda leaf: sum(p[0] for p in leaf))
    return {"L": conv[0], "R": conv[1]}


def edge_xs(poly, z):
    xs = []
    for (xa, za), (xb, zb) in zip(poly, poly[1:] + poly[:1]):
        if za != zb and min(za, zb) <= z <= max(za, zb):
            xs.append(xa + (z - za) / (zb - za) * (xb - xa))
    if not xs:
        raise ValueError(f"Hoehe {z} liegt ausserhalb des Blatts")
    return xs


def inner_x(poly, z):
    """X-Position der inneren Wand (zur Mitte hin) auf Hoehe z."""
    return min(edge_xs(poly, z), key=abs)


def outer_x(poly, z):
    """X-Position der aeusseren Wand auf Hoehe z."""
    return max(edge_xs(poly, z), key=abs)


# ------------------------------------------------------------------ Bausteine
def clear_scene():
    for ob in list(bpy.data.objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.lights, bpy.data.cameras, bpy.data.collections):
        for block in list(coll):
            coll.remove(block)


def material(name, color, rough=0.5, emission=None, strength=0.0):
    m = bpy.data.materials.new(name)
    if m.node_tree is None:
        m.use_nodes = True
    nt = m.node_tree
    bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Roughness"].default_value = rough
    if emission:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = strength
    m.diffuse_color = (*color, 1.0)
    return m


def volume_material(name, density, anisotropy):
    m = bpy.data.materials.new(name)
    if m.node_tree is None:
        m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    vol = nt.nodes.new("ShaderNodeVolumePrincipled")
    vol.inputs["Density"].default_value = density
    vol.inputs["Anisotropy"].default_value = anisotropy
    nt.links.new(vol.outputs["Volume"], out.inputs["Volume"])
    return m


def aura_material(name, color, strength):
    """Leuchtet in der Mitte am staerksten und laeuft zu den Raendern weich aus (keine harte Kante)."""
    m = bpy.data.materials.new(name)
    if m.node_tree is None:
        m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = (*color, 1.0)
    coord = nt.nodes.new("ShaderNodeTexCoord")
    center = nt.nodes.new("ShaderNodeVectorMath")
    center.operation = "SUBTRACT"
    center.inputs[1].default_value = (0.5, 0.5, 0.5)
    flat = nt.nodes.new("ShaderNodeVectorMath")
    flat.operation = "MULTIPLY"
    flat.inputs[1].default_value = (1.0, 0.0, 1.0)   # die flache Achse (Y) nicht mitzaehlen
    dist = nt.nodes.new("ShaderNodeVectorMath")
    dist.operation = "LENGTH"
    fall = nt.nodes.new("ShaderNodeMapRange")
    fall.inputs["From Min"].default_value = 0.0
    fall.inputs["From Max"].default_value = 0.5
    fall.inputs["To Min"].default_value = 1.0
    fall.inputs["To Max"].default_value = 0.0
    soft = nt.nodes.new("ShaderNodeMath")
    soft.operation = "POWER"
    soft.inputs[1].default_value = 2.0
    gain = nt.nodes.new("ShaderNodeMath")
    gain.operation = "MULTIPLY"
    gain.inputs[1].default_value = strength
    nt.links.new(coord.outputs["Generated"], center.inputs[0])
    nt.links.new(center.outputs["Vector"], flat.inputs[0])
    nt.links.new(flat.outputs["Vector"], dist.inputs[0])
    nt.links.new(dist.outputs["Value"], fall.inputs["Value"])
    nt.links.new(fall.outputs["Result"], soft.inputs[0])
    nt.links.new(soft.outputs["Value"], gain.inputs[0])
    nt.links.new(gain.outputs["Value"], em.inputs["Strength"])
    nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
    return m


def link(ob, coll=None):
    (coll or bpy.context.scene.collection).objects.link(ob)
    return ob


def make_outward(bm):
    """Flaechen nach aussen ausrichten (sonst ignoriert der Boolean-Schnitt gespiegelte Koerper)."""
    bm.normal_update()
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.normal_update()
    if bm.calc_volume(signed=True) < 0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces[:])
        bm.normal_update()


def mesh_object(name, bm, mat=None, coll=None):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    if mat:
        me.materials.append(mat)
    return link(bpy.data.objects.new(name, me), coll)


def box(name, xr, yr, zr, mat=None, coll=None):
    """Achsparalleler Quader mit xr=(min, max), yr, zr."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector((xr[1] if v.co.x > 0 else xr[0], yr[1] if v.co.y > 0 else yr[0], zr[1] if v.co.z > 0 else zr[0]))
    make_outward(bm)
    return mesh_object(name, bm, mat, coll)


def quad(name, x0, x1, y, z0, z1, mat):
    """Senkrechtes Rechteck bei y, zur Kamera (-Y) gewandt."""
    bm = bmesh.new()
    bm.faces.new([bm.verts.new(c) for c in ((x0, y, z0), (x1, y, z0), (x1, y, z1), (x0, y, z1))])
    return mesh_object(name, bm, mat)


def leaf_chains(leaves):
    """Die Umrisse beider Blaetter als vier Ketten von der gemeinsamen Spitze (0, 0) nach oben: aussen und innen je Blatt.
    Der Umriss des linken Blatts laeuft von der Spitze erst aussen hoch, der des rechten erst innen."""
    left, right = leaves["L"], leaves["R"]
    top = max(range(len(left)), key=lambda i: left[i][1])
    if (max(range(len(right)), key=lambda i: right[i][1]) != top or math.hypot(*left[0]) > 1e-6
            or math.hypot(*right[0]) > 1e-6):
        raise RuntimeError("Die Blattumrisse haben nicht die erwartete Form (Spitze in Punkt 0, gleicher oberster Punkt)")
    l_out = left[:top + 1]
    l_in = list(reversed(left[top:] + [left[0]]))
    r_in = right[:top + 1]
    r_out = list(reversed(right[top:] + [right[0]]))
    return l_out, l_in, r_in, r_out


def with_points_at(chain, heights):
    """Kette (von unten nach oben) mit zusaetzlichen Punkten genau auf den Kanten bei den Hoehen heights."""
    out = [chain[0]]
    for a, b in zip(chain, chain[1:]):
        for z in sorted(heights):
            if a[1] + 1e-9 < z < b[1] - 1e-9:
                t = (z - a[1]) / (b[1] - a[1])
                out.append((a[0] + t * (b[0] - a[0]), z))
        out.append(b)
    return out


def height_index(chain, z):
    return next(i for i, p in enumerate(chain) if abs(p[1] - z) < 1e-9)


def body_outline(chains, z_notch):
    """Umriss der ganzen Figur (im Uhrzeigersinn, ab der Spitze): beide Blaetter, zwischen ihnen auf Hoehe z_notch
    durch eine waagrechte Strecke verbunden. Darunter ist die Figur voll, darueber liegt das V."""
    l_out, l_in, r_in, r_out = chains
    il = height_index(l_in, z_notch)
    ir = height_index(r_in, z_notch)
    return l_out + l_in[il:-1][::-1] + r_in[ir:-1] + [r_in[-1]] + r_out[1:-1][::-1]


def figure_prism(name, leaves, mat):
    """Beide Blaetter und die Fuellung zwischen ihnen unter dem Steg als EIN geschlossener Koerper, entlang Y hochgezogen
    (mit Ringen fuer saubere Schattierung). Von vorn ist es eine einzige Figur ohne Naht, Platte oder Spalt: Unter dem
    Steg fuellt die Figur das V bis FILL_Z, in den ersten LIP_Y Metern bis zur Stegoberkante (die Lippe vorn). Die
    Kantenrundung sitzt nur dort, wo die Figur aussen eine Kante hat (Rand der Vorderseite und Rueckseite, oberste Spitzen)."""
    l_out, l_in, r_in, r_out = leaf_chains(leaves)
    heights = (FILL_Z, WALK_Z)
    chains = (l_out, with_points_at(l_in, heights), with_points_at(r_in, heights), r_out)
    lip = body_outline(chains, WALK_Z)
    fill = body_outline(chains, FILL_Z)
    bm = bmesh.new()
    cache = {}

    def ring(y, outline):
        verts = []
        for x, z in outline:
            key = (round(y, 6), round(x, 6), round(z, 6))
            if key not in cache:
                cache[key] = bm.verts.new((x, y, z))
            verts.append(cache[key])
        return verts

    def sweep(a, b):
        for i in range(len(a)):
            j = (i + 1) % len(a)
            bm.faces.new((a[i], a[j], b[j], b[i]))

    steps = max(1, round(DEPTH / RING))
    front = ring(0.0, lip)
    lip_end = ring(LIP_Y, lip)
    bm.faces.new(front)
    sweep(front, lip_end)
    # Rueckwand der Lippe: die Flaeche zwischen Lippen- und Fuellumriss (der Steg liegt davor und verdeckt sie)
    il_f, il_l = height_index(chains[1], FILL_Z), height_index(chains[1], WALK_Z)
    ir_f, ir_l = height_index(chains[2], FILL_Z), height_index(chains[2], WALK_Z)
    bm.faces.new(ring(LIP_Y, chains[1][il_f:il_l + 1] + chains[2][ir_f:ir_l + 1][::-1]))
    prev = ring(LIP_Y, fill)
    for k in range(1, steps + 1):
        cur = ring(DEPTH * k / steps, fill)
        sweep(prev, cur)
        prev = cur
    bm.faces.new(list(reversed(prev)))
    make_outward(bm)

    tops = {(round(p[0], 6), round(p[1], 6)) for p in (l_out[-1], r_in[-1])}

    def weight(e):
        a, b = e.verts
        if abs(a.co.y) < 1e-9 and abs(b.co.y) < 1e-9:
            return 1.0  # Rand der Vorderseite
        if abs(a.co.y - DEPTH) < 1e-9 and abs(b.co.y - DEPTH) < 1e-9:
            return 1.0  # Rand der Rueckseite
        ka, kb = (round(a.co.x, 6), round(a.co.z, 6)), (round(b.co.x, 6), round(b.co.z, 6))
        return 1.0 if ka == kb and ka in tops else 0.0  # oberste Spitze jedes Blatts

    weights = [weight(e) for e in bm.edges]
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.attributes.new("bevel_weight_edge", "FLOAT", "EDGE").data.foreach_set("value", weights)
    me.materials.append(mat)
    ob = link(bpy.data.objects.new(name, me))
    bev = ob.modifiers.new("Kante", "BEVEL")
    bev.width = BEVEL
    bev.segments = 4
    bev.limit_method = "WEIGHT"
    return ob


def cut_with(ob, coll):
    b = ob.modifiers.new("Schnitte", "BOOLEAN")
    b.operation = "DIFFERENCE"
    b.solver = "EXACT"
    b.operand_type = "COLLECTION"
    b.collection = coll


def apply_and_smooth(ob, angle_deg=35, flat_walls=()):
    """Modifier anwenden und weich schattieren. flat_walls: X-Lagen senkrechter Wandebenen (Galeriewand), die flach
    schattiert werden: Sonst verlaufen die Normalen vom verrundeten Rand hinten ueber die ganze lange Wandflaeche, und der
    Strahler im Browser spiegelt sich dort breit und hell statt nur am Rand."""
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    old = ob.data
    ob.modifiers.clear()
    ob.data = me
    bpy.data.meshes.remove(old)
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    limit = math.radians(angle_deg)
    for f in bm.faces:
        f.smooth = True
    for e in bm.edges:
        e.smooth = len(e.link_faces) == 2 and e.calc_face_angle(0.0) < limit
    for f in bm.faces:
        if abs(f.normal.x) > 0.9999 and any(abs(abs(f.calc_center_median().x) - x) < 1e-3 for x in flat_walls):
            f.smooth = False
    bm.to_mesh(ob.data)
    bm.free()


def add_light(name, kind, loc, rot, energy, color, **props):
    ld = bpy.data.lights.new(name, kind)
    ld.energy = energy
    ld.color = color
    for k, v in props.items():
        setattr(ld, k, v)
    ob = link(bpy.data.objects.new(name, ld))
    ob.location = loc
    ob.rotation_euler = rot
    ob.visible_camera = False
    return ob


def add_area(name, loc, rot, energy, color, size_x, size_y):
    return add_light(name, "AREA", loc, rot, energy, color, shape="RECTANGLE", size=size_x, size_y=size_y)


def set_world(color, strength):
    w = bpy.data.worlds.new("Welt")
    bpy.context.scene.world = w
    if w.node_tree is None:
        w.use_nodes = True
    nt = w.node_tree
    bg = next((n for n in nt.nodes if n.type == "BACKGROUND"), None)
    if bg is None:
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputWorld")
        bg = nt.nodes.new("ShaderNodeBackground")
        nt.links.new(bg.outputs["Background"], out.inputs["Surface"])
    bg.inputs["Color"].default_value = (*color, 1.0)
    bg.inputs["Strength"].default_value = strength


def add_camera(name, loc, target, lens):
    cd = bpy.data.cameras.new(name)
    cd.lens = lens
    cd.sensor_width = 36.0
    cd.sensor_fit = "HORIZONTAL"
    cd.clip_start = 0.05
    cd.clip_end = 5000.0
    ob = link(bpy.data.objects.new(name, cd))
    ob.location = Vector(loc)
    ob.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    return ob


# ------------------------------------------------------------------ Szene
def niche(i, n, xw, cut_coll, panel_mat):
    """Rechteckige Nische in der senkrechten Galeriewand, mit Bildflaeche und Licht. n: Eintrag aus NICHES."""
    s = 1.0 if n["side"] == "R" else -1.0
    yc, w, h, d = n["y"], n["w"], n["h"], n["d"]
    nz = WALK_Z + n["sill"]
    color = normalized(PATINA) if n["color"] == "patina" else WARM
    box(f"Nische-{i}", sorted((s * (xw - 1.0), s * (xw + d))), (yc - w / 2, yc + w / 2), (nz, nz + h), coll=cut_coll)
    box(f"Bild-{i}", sorted((s * (xw + d - 0.05), s * (xw + d - 0.02))), (yc - n["pw"] / 2, yc + n["pw"] / 2),
        (nz + NICHE_MARGIN[1], nz + NICHE_MARGIN[1] + n["ph"]), mat=panel_mat)
    add_area(f"Nischenlicht-{i}", (s * (xw + d / 2), yc, nz + h - 0.04), (0.0, 0.0, 0.0),
             n["energy"], color, d * 0.8, w - 0.4)
    if n["uplight"]:
        add_area(f"Nischenlicht-{i}-unten", (s * (xw + d / 2), yc, nz + 0.04), (math.pi, 0.0, 0.0),
                 round(n["energy"] * 0.3, 1), color, d * 0.8, w - 0.4)
    return Vector((s * (xw + 0.6), yc, nz + h / 2))


def heaven_light(walk_mat):
    """Himmelslicht am Ende des Gangs, frontal von vorn: eine leuchtende Flaeche hinter der Oeffnung,
    ein starker Strahler in den Gang und Dunst, der das Licht sichtbar macht. Der Steg fuehrt ins Licht."""
    width = 4.0
    box("Licht-Steg", (-width, width), (DEPTH - 0.01, LIGHT_WALL_Y - 0.5), (WALK_Z - 0.5, WALK_Z), mat=walk_mat)
    glow = aura_material("Licht-Flaeche", HEAVEN_LIGHT, LIGHT_WALL_STRENGTH)
    # Lichtquelle mit weichem Auslauf, Mitte knapp ueber dem Steg: darueber bleibt der Himmel farbig,
    # die Strahlen heben sich davor ab
    wall = quad("Licht-Flaeche", -45.0, 45.0, LIGHT_WALL_Y, WALK_Z - 20.0, WALK_Z + 32.0, glow)
    # Sichtbar und im Dunst wirksam, aber ohne die Waende zu ueberstrahlen
    wall.visible_diffuse = False
    d = Vector((0.0, -1.0, -0.12)).normalized()
    add_area("Licht-Strahler", (0.0, DEPTH + 16.0, WALK_Z + 9.0), d.to_track_quat("-Z", "Y").to_euler(),
             LIGHT_SPOT_POWER, HEAVEN_LIGHT, 22.0, 22.0)
    box("Licht-Dunst", (-60.0, 60.0), (FOG_Y0, LIGHT_WALL_Y - 1.0), (WALK_Z - 0.5, WALK_Z + 120.0),
        mat=volume_material("Licht-Dunst", FOG_DENSITY, FOG_ANISOTROPY))


def box_blur(a, r):
    """Kastenunschaerfe (Radius r) ueber die ersten beiden Achsen, per kumulierter Summe."""
    import numpy as np
    p = np.pad(a, ((r + 1, r), (0, 0), (0, 0)), mode="edge")
    c = np.cumsum(p, axis=0)
    a = (c[2 * r + 1:] - c[:-2 * r - 1]) / (2 * r + 1)
    p = np.pad(a, ((0, 0), (r + 1, r), (0, 0)), mode="edge")
    c = np.cumsum(p, axis=1)
    return (c[:, 2 * r + 1:] - c[:, :-2 * r - 1]) / (2 * r + 1)


def heavenly_post(path, cam):
    """Lichtstrahlen und Schein aus der hellen Oeffnung am Ende, frontal zum Betrachter.
    Bildschirm-Verfahren wie bei 'God Rays': helle Bildteile werden Richtung Lichtzentrum
    abgetastet und mit Abklingen aufsummiert; dazu ein weicher Schein um die hellen Flaechen."""
    import numpy as np
    from bpy_extras.object_utils import world_to_camera_view

    img = bpy.data.images.load(path, check_existing=False)
    w, h = img.size
    px = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    px = px.reshape(h, w, 4)
    rgb = px[..., :3]
    lum = rgb @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    bright = np.clip((lum - RAY_THRESHOLD) / (1.0 - RAY_THRESHOLD), 0.0, 1.0)[..., None] * rgb

    c = world_to_camera_view(bpy.context.scene, cam, Vector((0.0, DEPTH, WALK_Z + 6.0)))
    cx, cy = c.x * w, c.y * h
    ys, xs = np.mgrid[0:h, 0:w].astype(np.float32)
    rays = np.zeros_like(rgb)
    weight = 1.0
    for k in range(RAY_STEPS):
        t = RAY_LENGTH * k / RAY_STEPS
        qx = np.clip((xs + (cx - xs) * t).astype(np.int32), 0, w - 1)
        qy = np.clip((ys + (cy - ys) * t).astype(np.int32), 0, h - 1)
        rays += bright[qy, qx] * weight
        weight *= RAY_DECAY
    rays /= RAY_STEPS
    # Strahlenkranz: einzelne Strahlen statt gleichmaessigem Schein, je nach Winkel um das Lichtzentrum
    ang = np.arctan2(ys - cy, xs - cx)
    pattern = sum(wgt * (0.5 + 0.5 * np.cos(freq * ang + 1.7 * freq)) for freq, wgt in RAY_PATTERN)
    pattern = (pattern / sum(wgt for _, wgt in RAY_PATTERN)) ** 2
    rays *= (0.3 + 0.7 * pattern)[..., None]

    f = 8
    small = bright[: h // f * f, : w // f * f].reshape(h // f, f, w // f, f, 3).mean(axis=(1, 3))
    for _ in range(3):
        small = box_blur(small, 6)
    bloom = np.zeros_like(rgb)
    bloom[: h // f * f, : w // f * f] = np.repeat(np.repeat(small, f, axis=0), f, axis=1)

    tint = np.array(HEAVEN_LIGHT, dtype=np.float32)
    px[..., :3] = np.clip(rgb + rays * RAY_STRENGTH * tint + bloom * BLOOM_STRENGTH, 0.0, 1.0)
    img.pixels.foreach_set(px.ravel())
    img.filepath_raw = path
    img.file_format = "PNG"
    img.save()
    bpy.data.images.remove(img)


def build_scene(cw):
    clear_scene()
    leaves = read_leaves()
    leaf_mat = material("Blatt", cw["leaf"], rough=0.45)
    walk_mat = material("Steg", cw["walk"], rough=0.3)
    panel_mat = material("Bildflaeche", (0.75, 0.75, 0.74), rough=0.8)
    line_mat = material("Lichtlinie", (0.0, 0.0, 0.0), rough=1.0, emission=cw["line"], strength=4.0)

    # Beide Blaetter und die Fuellung unter dem Steg sind ein einziger Koerper: von vorn eine Figur ohne Naht
    body = figure_prism("Blatt", leaves, leaf_mat)
    cuts = {}
    for side in leaves:
        c = bpy.data.collections.new(f"Schnitt-{side}")
        bpy.context.scene.collection.children.link(c)
        cuts[side] = c

    # Senkrechtes Galerieband, Lichtlinien am Wandfuss, Steg
    xb = {side: abs(inner_x(leaves[side], WALK_Z + BAND_H)) for side in leaves}
    for side in leaves:
        s = 1.0 if side == "R" else -1.0
        x_in = abs(inner_x(leaves[side], WALK_Z - 0.6)) - 1.0
        box(f"Band-{side}", sorted((s * x_in, s * xb[side])), (BAND_Y0, DEPTH + 1.0), (WALK_Z - 0.6, WALK_Z + BAND_H),
            coll=cuts[side])
        box(f"Lichtband-{side}", sorted((s * (xb[side] - 0.12), s * (xb[side] - 0.02))), (BAND_Y0, DEPTH),
            (WALK_Z, WALK_Z + 0.05), mat=line_mat)
    width = max(xb.values()) + 0.6
    ground_mat = material("Boden", cw["ground"], rough=0.25)
    box("Steg", (-width, width), (WALK_Y0, DEPTH), (WALK_Z - 0.5, WALK_Z), mat=walk_mat)

    # Nischen: sechs Schritte, dann "Right now" in Patina-Licht (Form, Lage und Lampenstaerke stehen in NICHES)
    cams = dict(CAMERAS)
    for i, n in enumerate(NICHES, start=1):
        niche(i, n, xb[n["side"]], cuts[n["side"]], panel_mat)

    for side in leaves:
        cut_with(body, cuts[side])
    apply_and_smooth(body, flat_walls=list(xb.values()))
    for c in cuts.values():
        for ob in list(c.objects):
            bpy.data.objects.remove(ob, do_unlink=True)
        bpy.data.collections.remove(c)

    # Boden, Licht am Ende, Himmel und Sonne
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=600.0)
    bmesh.ops.translate(bm, verts=bm.verts[:], vec=(0.0, DEPTH, 0.0))
    mesh_object("Boden", bm, ground_mat)
    heaven_light(walk_mat)
    set_world(cw["sky"], 1.0)
    strength, color = cw["sun"]
    add_light("Sonne", "SUN", (0.0, 0.0, 80.0), (math.radians(25), math.radians(12), 0.0), strength, color,
              angle=math.radians(4))
    return {name: add_camera(name, *spec) for name, spec in cams.items()}


# ------------------------------------------------------------------ Rendern
def setup_render(quality):
    q = QUALITY[quality]
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    cy = sc.cycles
    cy.device = "CPU"
    cy.samples = q["samples"]
    cy.use_adaptive_sampling = True
    cy.use_denoising = True
    try:
        cy.denoiser = "OPENIMAGEDENOISE"
    except TypeError:
        pass
    cy.max_bounces = 8
    cy.diffuse_bounces = 4
    cy.glossy_bounces = 4
    cy.transmission_bounces = 2
    cy.volume_bounces = 0
    cy.caustics_reflective = False
    cy.caustics_refractive = False
    cy.blur_glossy = 1.0
    sc.render.resolution_x, sc.render.resolution_y = q["res"]
    sc.render.resolution_percentage = 100
    sc.render.use_persistent_data = True
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGB"
    sc.view_settings.view_transform = "AgX"
    sc.view_settings.exposure = 0.0


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--colorway", choices=[*COLORWAYS, "all"], default="all")
    p.add_argument("--quality", choices=sorted(QUALITY), default="preview")
    p.add_argument("--views", default="all")
    p.add_argument("--out", default="farben-v1")
    return p.parse_args(argv)


def main():
    args = parse_args()
    ways = [c for c in COLORWAYS if c != "ton"] if args.colorway == "all" else [args.colorway]
    wanted = None if args.views == "all" else set(args.views.split(","))
    os.makedirs(BLEND_DIR, exist_ok=True)
    t_all = time.time()
    for way in ways:
        t0 = time.time()
        cams = build_scene(COLORWAYS[way])
        setup_render(args.quality)
        blend = os.path.join(BLEND_DIR, f"{args.out}-{way}.blend")
        bpy.ops.wm.save_as_mainfile(filepath=blend, compress=True)
        print(f"[{way}] Szene gebaut und gespeichert in {time.time() - t0:.1f} s: {blend}", flush=True)
        out_dir = os.path.join(RENDER_DIR, args.out + ("-vorschau" if args.quality == "preview" else ""), way)
        os.makedirs(out_dir, exist_ok=True)
        sc = bpy.context.scene
        # Das Licht waechst mit der Fahrt: Start und Eingang (A, S) bleiben ohne das Licht am Ende,
        # auf der Website blendet das Scrollen es ein.
        ending = [ob for ob in bpy.data.objects if ob.name.startswith("Licht-")]
        for name, cam in cams.items():
            if wanted and name not in wanted:
                continue
            for ob in ending:
                ob.hide_render = name.startswith(("A", "S"))
            sc.view_settings.exposure = RAY_EXPOSURE if name in RAY_VIEWS else 0.0
            t = time.time()
            sc.camera = cam
            sc.render.filepath = os.path.join(out_dir, name + ".png")
            bpy.ops.render.render(write_still=True)
            if name in RAY_VIEWS:
                heavenly_post(sc.render.filepath, cam)
            print(f"RENDER {way}/{name}: {time.time() - t:.0f} s", flush=True)
    print(f"FERTIG nach {time.time() - t_all:.0f} s", flush=True)


if __name__ == "__main__":
    main()
