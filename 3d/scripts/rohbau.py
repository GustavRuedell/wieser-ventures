"""
wieser.ventures - 3D-Raum, Rohbau v1 (graues Modell / Clay)
Zweck: Proportionen, Raumgefuehl und Kamerafahrt pruefen, bevor Materialien und Licht kommen.

Zwei Varianten, beide aus dem echten Logo (assets/logo/wieser-ventures-zeichen.svg):
  A "Schlucht"  - der Raum entsteht AUS dem Zeichen: die Blaetter werden zu riesigen Waenden,
                  die Kamera fliegt ins V hinein, Nischen liegen in den Waenden.
  B "Rotunde"   - das Zeichen steht als Skulptur IN einem runden Raum, Licht faellt von oben,
                  Nischen liegen ringsum in der Wand.

Aufruf (PowerShell, im Projektordner):
  & "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe" --background --factory-startup `
      --python-exit-code 1 --python 3d/scripts/rohbau.py -- --variant all --quality preview

Rohbau v2 (nur A): begehbarer Steg auf 7 m Hoehe und ein senkrechtes Galerieband in beiden Waenden,
  darin die Projekte als Nischen, als Grossbilder auf den Waenden oder als Vitrinen auf dem Steg.

Optionen nach "--":
  --variant A|B|all         welche Variante (Standard: all)
  --interior none|nischen|bilder|vitrinen|all   nur fuer A: Rohbau v2 statt v1 (Standard: none = v1)
  --ending none|wiese       nur mit --interior: Rohbau v3, die Schlucht oeffnet sich auf die Wiese
                            (Gregors Abendfoto) und die letzte Nische "Right now" leuchtet in Patina
  --quality preview|final   Vorschau 800x450 / 32 Samples, final 1600x900 / 192 Samples
  --views A1,B2             nur diese Ansichten rendern (Standard: alle)
  --no-render               nur Szene bauen und .blend speichern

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
from mathutils import Matrix, Vector

try:
    HERE = os.path.dirname(os.path.abspath(__file__))
except NameError:
    HERE = os.path.join(os.getcwd(), "3d", "scripts")
ROOT = os.path.normpath(os.path.join(HERE, "..", ".."))
SVG_PATH = os.path.join(ROOT, "assets", "logo", "wieser-ventures-zeichen.svg")
BLEND_DIR = os.path.join(ROOT, "3d", "blend")
RENDER_DIR = os.path.join(ROOT, "3d", "renders")

ARC_SEGMENTS = 72  # Stuetzpunkte pro Kreisbogen des Logos
Y_AXIS = Vector((0.0, 1.0, 0.0))
Z_AXIS = Vector((0.0, 0.0, 1.0))

# ------------------------------------------------------------------ Variante A: Schlucht
A_SCALE = 1.0      # 1 Logo-Einheit = 1 m -> Zeichen 80 m breit, 36 m hoch
A_DEPTH = 100.0    # Laenge der Schlucht
A_RING = 2.0       # Unterteilung der Waende entlang Y
A_BEVEL = 0.25
A_NICHE = {"w": 3.2, "h": 4.0, "d": 2.4, "zc": 10.5}
A_NICHES = [(20.0, "L", False), (34.0, "R", True), (48.0, "L", False), (62.0, "R", False), (76.0, "L", False)]
A_CAMERAS = {
    "A0-uebersicht": ((-62.0, -92.0, 52.0), (0.0, 38.0, 6.0), 30),
    "A1-zeichen": ((0.0, -150.0, 9.0), (0.0, 0.0, 17.0), 55),
    "A2-anflug": ((0.0, -26.0, 13.0), (0.0, 40.0, 12.5), 24),
    "A3-schlucht": ((0.0, 6.0, 11.5), (0.0, 80.0, 14.0), 20),
    # A4-nische wird aus der hervorgehobenen Nische berechnet
}

# ------------------------------------------------------------------ Variante B: Rotunde
B_R = 15.0          # Innenradius des Raums
B_WALL = 1.4        # Wandstaerke
B_H = 9.0           # Raumhoehe
B_OCULUS = 4.0      # Radius der Deckenoeffnung
B_SCALE = 0.09      # 1 Logo-Einheit = 9 cm -> Skulptur 7,2 m breit, 3,25 m hoch
B_DEPTH = 1.0       # Tiefe der Skulptur
B_BEVEL = 0.03
B_NICHE = {"w": 2.2, "z": (1.1, 4.1), "d": 0.9}
B_NICHES = [(-80.0, False), (-40.0, False), (0.0, False), (40.0, True), (80.0, False)]  # Winkel ab +Y
B_CAMERAS = {
    "B0-uebersicht": ((0.0, -14.2, 8.3), (0.0, 3.5, 0.0), 16),
    "B1-zeichen": ((0.0, -13.2, 2.0), (0.0, 4.0, 2.4), 24),
    "B2-rundgang": ((-8.5, -5.5, 3.2), (0.5, 3.0, 1.6), 26),
    # B3-nische wird aus der hervorgehobenen Nische berechnet
}

# ------------------------------------------------------------------ Rohbau v2 (Variante A): Steg und Galerieband
WALK_Z = 7.0       # Hoehe der Gehflaeche; der Spalt ist dort gut 4 m breit
WALK_Y0 = 0.5      # Steg beginnt knapp hinter der Front
BAND_Y0 = 2.0      # Galerieband beginnt hinter einer 2 m starken Kante, damit die Logo-Form vorn intakt bleibt
BAND_H = 3.6       # Hoehe der senkrechten Galeriewand ueber dem Steg
INTERIORS = {"nischen": "N", "bilder": "G", "vitrinen": "V"}  # Art, wie die Projekte erscheinen
GN_W, GN_H, GN_D, GN_Z = 2.0, 2.2, 1.0, 0.7  # Galerie-Nische: Breite, Hoehe, Tiefe, Unterkante ueber dem Steg

# ------------------------------------------------------------------ Rohbau v3 (Variante A): Ende "Die Wiese"
MEADOW_IMG = os.path.join(ROOT, "assets", "szene", "wiese-abend.jpg")  # Gregors Foto, auf 16:9 zugeschnitten
MEADOW_HORIZON = 0.086        # Hoehe des Horizonts im Foto (Anteil von unten)
MEADOW_SUN = (0.176, 0.221)   # Sonne im Foto (Anteil von links, Anteil von oben)
PANO_DIST = 350.0             # Abstand des Panoramas hinter dem Ende der Schlucht
PANO_W = 600.0                # Breite des Panoramas
RIGHT_NOW = (90.0, "R")       # letzte Nische "Right now", in Patina-Licht

# ------------------------------------------------------------------ Fassung "Logo": weisse Blaetter auf Petrol, Blattadern
LOGO_WHITE = (0.82, 0.83, 0.82)
VEIN_DEPTH = 0.14                 # Tiefe der eingravierten Blattadern
VEIN_MID_W = (0.55, 0.15)         # Mittelrippe: Breite am Ansatz, an der Spitze
VEIN_SIDE_W = (0.24, 0.06)        # Seitenadern: Breite am Ansatz, am Ende
VEIN_T = [0.14, 0.26, 0.38, 0.50, 0.62, 0.74]  # Ansatz der Seitenadern entlang der Mittelrippe (0 = Blattgrund)

QUALITY = {
    "preview": {"res": (800, 450), "samples": 32},
    "mid": {"res": (1280, 720), "samples": 64},
    "final": {"res": (1600, 900), "samples": 192},
}


def srgb(hexstr):
    """Hex-Farbe (sRGB) in lineares RGB umrechnen."""
    h = hexstr.lstrip("#")
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c)


def normalized(rgb):
    m = max(rgb)
    return tuple(c / m for c in rgb)


PETROL = srgb("#156082")
PATINA = srgb("#5fa894")
WARM = (1.0, 0.78, 0.55)


# ------------------------------------------------------------------ SVG lesen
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
            seg = arc_points(cur[0], cur[1], rx, ry, rot, int(large), int(sweep), x2, y2, ARC_SEGMENTS)
            pts.extend(seg[1:])
            cur = (x2, y2)
            i += 8
        elif t in "Zz":
            i += 1
        else:
            raise ValueError(f"Pfadbefehl {t!r} wird nicht unterstuetzt")
    if len(pts) > 1 and math.dist(pts[0], pts[-1]) < 1e-6:
        pts.pop()
    return pts


def read_leaves(scale):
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
    conv = [[((x - bx) * scale, (by - y) * scale) for x, y in leaf] for leaf in leaves]
    conv.sort(key=lambda leaf: sum(p[0] for p in leaf))
    return {"L": conv[0], "R": conv[1]}


def inner_x(poly, z):
    """X-Position der inneren Wand (zur Mitte hin) auf Hoehe z."""
    xs = []
    for (xa, za), (xb, zb) in zip(poly, poly[1:] + poly[:1]):
        if za != zb and min(za, zb) <= z <= max(za, zb):
            xs.append(xa + (z - za) / (zb - za) * (xb - xa))
    if not xs:
        raise ValueError(f"Hoehe {z} liegt ausserhalb des Blatts")
    return min(xs, key=abs)


def gap(leaves, z):
    return abs(inner_x(leaves["L"], z)) + abs(inner_x(leaves["R"], z))


def wall_frame(poly, zc):
    """Punkt auf der Innenwand bei Hoehe zc, Tangente t (nach oben) und Normale n (zum Spalt hin)."""
    a = Vector((inner_x(poly, zc - 0.5), 0.0, zc - 0.5))
    b = Vector((inner_x(poly, zc + 0.5), 0.0, zc + 0.5))
    q = Vector((inner_x(poly, zc), 0.0, zc))
    t = (b - a).normalized()
    n = Vector((-t.z, 0.0, t.x))
    if n.x * q.x > 0:
        n = -n
    return q, t, n


# ------------------------------------------------------------------ Bausteine
def clear_scene():
    for ob in list(bpy.data.objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.lights, bpy.data.cameras, bpy.data.collections):
        for block in list(coll):
            coll.remove(block)


def material(name, color, rough=0.5, metal=0.0, emission=None, strength=0.0):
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
    bsdf.inputs["Metallic"].default_value = metal
    if emission:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = strength
    m.diffuse_color = (*color, 1.0)
    return m


def link(ob, coll=None):
    (coll or bpy.context.scene.collection).objects.link(ob)
    return ob


def make_outward(bm):
    """Flaechen nach aussen ausrichten. Nach dem Verschieben von Punkten sind gespeicherte
    Normalen veraltet; ohne das schneidet der Boolean-Schnitt gespiegelte Koerper nicht."""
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


def oriented_box(name, origin, ax_u, ax_v, ax_w, u, v, w, mat=None, coll=None):
    """Quader origin + a*ax_u + b*ax_v + c*ax_w mit a in u=(min, max), b in v, c in w."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for vert in bm.verts:
        a = u[1] if vert.co.x > 0 else u[0]
        b = v[1] if vert.co.y > 0 else v[0]
        c = w[1] if vert.co.z > 0 else w[0]
        vert.co = origin + ax_u * a + ax_v * b + ax_w * c
    make_outward(bm)
    return mesh_object(name, bm, mat, coll)


def leaf_prism(name, poly, mat, y0, y1, ring_step, coll=None):
    """Blattform entlang Y hochziehen (mit Ringen fuer saubere Schattierung)."""
    bm = bmesh.new()
    steps = max(1, round((y1 - y0) / ring_step))
    rings = [[bm.verts.new((x, y0 + (y1 - y0) * k / steps, z)) for x, z in poly] for k in range(steps + 1)]
    bm.faces.new(rings[0])
    bm.faces.new(list(reversed(rings[-1])))
    n = len(poly)
    for a, b in zip(rings, rings[1:]):
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((a[i], a[j], b[j], b[i]))
    make_outward(bm)
    return mesh_object(name, bm, mat, coll)


def ring_solid(name, r_in, r_out, z0, z1, segs, mat):
    """Ringfoermiger Koerper (Rundwand oder Decke mit Oeffnung)."""
    bm = bmesh.new()

    def circle(r, z):
        return [bm.verts.new((r * math.sin(2 * math.pi * i / segs), r * math.cos(2 * math.pi * i / segs), z))
                for i in range(segs)]

    ib, it, ob_, ot = circle(r_in, z0), circle(r_in, z1), circle(r_out, z0), circle(r_out, z1)
    for i in range(segs):
        j = (i + 1) % segs
        bm.faces.new((ib[i], ib[j], it[j], it[i]))
        bm.faces.new((ob_[i], ot[i], ot[j], ob_[j]))
        bm.faces.new((it[i], it[j], ot[j], ot[i]))
        bm.faces.new((ib[i], ob_[i], ob_[j], ib[j]))
    make_outward(bm)
    return mesh_object(name, bm, mat)


def flat_ring(name, r_in, r_out, z, segs, mat):
    bm = bmesh.new()
    inner = [bm.verts.new((r_in * math.sin(2 * math.pi * i / segs), r_in * math.cos(2 * math.pi * i / segs), z))
             for i in range(segs)]
    outer = [bm.verts.new((r_out * math.sin(2 * math.pi * i / segs), r_out * math.cos(2 * math.pi * i / segs), z))
             for i in range(segs)]
    for i in range(segs):
        j = (i + 1) % segs
        bm.faces.new((inner[i], inner[j], outer[j], outer[i]))
    return mesh_object(name, bm, mat)


def add_bevel(ob, width):
    bev = ob.modifiers.new("Kante", "BEVEL")
    bev.width = width
    bev.segments = 4
    bev.limit_method = "ANGLE"
    bev.angle_limit = math.radians(30)


def add_cut(ob, coll):
    b = ob.modifiers.new("Nischen", "BOOLEAN")
    b.operation = "DIFFERENCE"
    b.solver = "EXACT"
    b.operand_type = "COLLECTION"
    b.collection = coll


def apply_modifiers(ob):
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    old = ob.data
    ob.modifiers.clear()
    ob.data = me
    bpy.data.meshes.remove(old)


def smooth_by_angle(ob, angle_deg=35):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    limit = math.radians(angle_deg)
    for f in bm.faces:
        f.smooth = True
    for e in bm.edges:
        e.smooth = len(e.link_faces) == 2 and e.calc_face_angle(0.0) < limit
    bm.to_mesh(ob.data)
    bm.free()


def finish(obs, cut_coll=None):
    for ob in obs:
        apply_modifiers(ob)
        smooth_by_angle(ob)
    if cut_coll:
        for ob in list(cut_coll.objects):
            bpy.data.objects.remove(ob, do_unlink=True)
        bpy.data.collections.remove(cut_coll)


def cut_collection(name):
    c = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(c)
    return c


def basis_euler(x_axis, z_axis):
    x, z = x_axis.normalized(), z_axis.normalized()
    return Matrix((x, z.cross(x), z)).transposed().to_euler()


def add_light(name, kind, loc, rot, energy, color, **props):
    ld = bpy.data.lights.new(name, kind)
    ld.energy = energy
    ld.color = color
    for k, v in props.items():
        setattr(ld, k, v)
    ob = link(bpy.data.objects.new(name, ld))
    ob.location = loc
    ob.rotation_euler = rot
    try:
        ob.visible_camera = False
    except AttributeError:
        pass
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


def floor_plane(mat, size, center):
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=size)
    bmesh.ops.translate(bm, verts=bm.verts[:], vec=center)
    return mesh_object("Boden", bm, mat)


def base_materials(look="clay"):
    if look == "logo":
        return {
            "clay": material("Blatt-Weiss", LOGO_WHITE, rough=0.45),
            "floor": material("Boden-Petrol", tuple(c * 0.22 for c in PETROL), rough=0.25),
            "walk": material("Steg", (0.02, 0.03, 0.036), rough=0.3),
            "panel": material("Bildflaeche", (0.75, 0.75, 0.74), rough=0.8),
        }
    return {
        "clay": material("Ton", (0.38, 0.36, 0.33), rough=0.55),
        "floor": material("Boden", (0.03, 0.03, 0.03), rough=0.3),
        "walk": material("Steg", (0.03, 0.03, 0.03), rough=0.3),
        "panel": material("Bildflaeche", (0.75, 0.73, 0.70), rough=0.8),
    }


# ------------------------------------------------------------------ Blattadern
def ray_hit(poly, o, d):
    """Abstand von Punkt o in Richtung d bis zum Rand des Polygons (2D in x/z)."""
    best = None
    for (ax, az), (bx, bz) in zip(poly, poly[1:] + poly[:1]):
        ex, ez = bx - ax, bz - az
        den = d[0] * ez - d[1] * ex
        if abs(den) < 1e-12:
            continue
        wx, wz = ax - o[0], az - o[1]
        t = (wx * ez - wz * ex) / den
        u = (wx * d[1] - wz * d[0]) / den
        if t > 1e-6 and 0.0 <= u <= 1.0 and (best is None or t < best):
            best = t
    return best or 0.0


def strip_outline(points, w0, w1):
    """Umriss eines Streifens entlang einer Linie, der sich von Breite w0 auf w1 verjuengt."""
    n = len(points)
    left, right = [], []
    for i, (x, z) in enumerate(points):
        ax, az = points[max(i - 1, 0)]
        bx, bz = points[min(i + 1, n - 1)]
        tx, tz = bx - ax, bz - az
        ln = math.hypot(tx, tz) or 1.0
        nx, nz = -tz / ln, tx / ln
        hw = (w0 + (w1 - w0) * i / (n - 1)) / 2
        left.append((x + nx * hw, z + nz * hw))
        right.append((x - nx * hw, z - nz * hw))
    return left + right[::-1]


def leaf_veins(poly):
    """Blattadern im Umriss eines Blatts: leicht gebogene Mittelrippe vom Blattgrund zur Spitze,
    wechselstaendig links und rechts Seitenadern, die zur Spitze hin schwingen."""
    tip = max(poly, key=lambda p: math.hypot(*p))
    ax, az = tip[0] / math.hypot(*tip), tip[1] / math.hypot(*tip)
    nx, nz = -az, ax

    def at(t, off=0.0):
        return (tip[0] * t + nx * off, tip[1] * t + nz * off)

    def bow(t):
        return 0.8 * math.sin(math.pi * t)

    mid_t = [0.03 + 0.90 * k / 40 for k in range(41)]
    veins = [strip_outline([at(t, bow(t)) for t in mid_t], *VEIN_MID_W)]
    for tk in VEIN_T:
        for s in (1.0, -1.0):
            t0 = tk + (0.05 if s < 0 else 0.0)
            te = min(t0 + 0.16, 0.95)
            lat = 0.78 * ray_hit(poly, at(te), (s * nx, s * nz))
            S, C, E = at(t0, bow(t0)), at(t0 + 0.25 * (te - t0), s * 0.7 * lat), at(te, s * lat)
            pts = []
            for k in range(25):
                u = k / 24
                pts.append(((1 - u) ** 2 * S[0] + 2 * u * (1 - u) * C[0] + u * u * E[0],
                            (1 - u) ** 2 * S[1] + 2 * u * (1 - u) * C[1] + u * u * E[1]))
            veins.append(strip_outline(pts, *VEIN_SIDE_W))
    return veins


def add_veins(leaves, cuts):
    """Blattadern als flache Gravur in Vorder- und Rueckseite beider Blaetter."""
    for side, poly in leaves.items():
        for k, outline in enumerate(leaf_veins(poly)):
            for tag, y0, y1 in (("vorn", -1.0, VEIN_DEPTH), ("hinten", A_DEPTH - VEIN_DEPTH, A_DEPTH + 1.0)):
                leaf_prism(f"Ader-{side}-{tag}-{k}", outline, None, y0, y1, y1 - y0, coll=cuts[side])


# ------------------------------------------------------------------ Variante A
def wall_niches(leaves, mats, cuts, cams):
    """Rohbau v1: Nischen senkrecht zur schraegen Wand, damit die Oeffnung ein sauberes Rechteck bleibt."""
    w, h, d, zc = A_NICHE["w"], A_NICHE["h"], A_NICHE["d"], A_NICHE["zc"]
    for i, (yc, side, hot) in enumerate(A_NICHES, start=1):
        q, t, n = wall_frame(leaves[side], zc)
        q.y = yc
        oriented_box(f"Schnitt-{i}", q, n, Y_AXIS, t, (-d, 1.0), (-w / 2, w / 2), (-h / 2, h / 2), coll=cuts[side])
        oriented_box(f"Bild-{i}", q, n, Y_AXIS, t, (-d + 0.02, -d + 0.05), (-w / 2 + 0.35, w / 2 - 0.35),
                     (-h / 2 + 0.45, h / 2 - 0.55), mat=mats["panel"])
        add_area(f"Nischenlicht-{i}", q - n * (d / 2) + t * (h / 2 - 0.08), basis_euler(n, t),
                 600 if hot else 160, WARM, d * 0.8, w - 0.6)
        if hot:
            # Kamera an der gegenueberliegenden Wand (1 m Abstand), etwas davor, Blick in die Nische
            center = q - n * (d / 2)
            other = leaves["L" if side == "R" else "R"]
            x_cam = inner_x(other, 13.0)
            x_cam -= math.copysign(1.0, x_cam)
            cams["A4-nische"] = (Vector((x_cam, yc - 12.0, 13.0)), center, 28)


def crease_line(leaves):
    """Patina-Lichtlinie in der Kerbe, wo sich die Blaetter treffen."""
    glow = material("Patina-Licht", (0.0, 0.0, 0.0), rough=1.0, emission=normalized(PATINA), strength=3.0)
    zt = next(z / 10 for z in range(5, 80) if gap(leaves, z / 10) >= 0.5)
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=16, radius1=0.12, radius2=0.12, depth=A_DEPTH,
                          matrix=Matrix.Translation((0.0, A_DEPTH / 2, zt)) @ Matrix.Rotation(math.radians(90), 4, "X"))
    mesh_object("Patina-Linie", bm, glow)


def glass_material():
    """Vitrinenglas fuer den Rohbau: ueber Alpha durchsichtig statt echter Brechung,
    sonst blockiert Cycles (ohne Kaustiken) das Licht und das Objekt darin bleibt schwarz."""
    m = material("Glas", (0.9, 0.95, 0.95), rough=0.02)
    bsdf = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Alpha"].default_value = 0.12
    return m


def gallery_niche(i, yc, side, xw, mats, cuts, energy, color):
    """Rechteckige Nische in der senkrechten Galeriewand, mit Bildflaeche und Licht. Gibt die Unterkante zurueck."""
    X, o = Vector((1.0, 0.0, 0.0)), Vector((0.0, 0.0, 0.0))
    s = 1.0 if side == "R" else -1.0
    nz = WALK_Z + GN_Z
    oriented_box(f"Nische-{i}", o, X, Y_AXIS, Z_AXIS, tuple(sorted((s * (xw - 1.0), s * (xw + GN_D)))),
                 (yc - GN_W / 2, yc + GN_W / 2), (nz, nz + GN_H), coll=cuts[side])
    oriented_box(f"Bild-{i}", o, X, Y_AXIS, Z_AXIS, tuple(sorted((s * (xw + GN_D - 0.05), s * (xw + GN_D - 0.02)))),
                 (yc - GN_W / 2 + 0.25, yc + GN_W / 2 - 0.25), (nz + 0.25, nz + GN_H - 0.3), mat=mats["panel"])
    add_area(f"Nischenlicht-{i}", (s * (xw + GN_D / 2), yc, nz + GN_H - 0.04), (0.0, 0.0, 0.0),
             energy, color, GN_D * 0.8, GN_W - 0.4)
    return nz


def image_material(name, path, strength):
    """Selbstleuchtendes Bild (Panorama), damit es unabhaengig vom Szenenlicht wie das Foto aussieht."""
    m = bpy.data.materials.new(name)
    if m.node_tree is None:
        m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    em = nt.nodes.new("ShaderNodeEmission")
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = bpy.data.images.load(path, check_existing=True)
    tex.extension = "EXTEND"
    em.inputs["Strength"].default_value = strength
    nt.links.new(tex.outputs["Color"], em.inputs["Color"])
    nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
    return m


def textured_quad(name, x0, x1, y, z0, z1, mat):
    """Senkrechtes Rechteck bei y, zur Kamera (-Y) gewandt, mit UVs fuer ein aufrechtes Bild."""
    bm = bmesh.new()
    uv = bm.loops.layers.uv.verify()
    verts = [bm.verts.new(c) for c in ((x0, y, z0), (x1, y, z0), (x1, y, z1), (x0, y, z1))]
    face = bm.faces.new(verts)
    for loop, co in zip(face.loops, ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0))):
        loop[uv].uv = co
    return mesh_object(name, bm, mat)


def meadow_ending(cams, ground=(0.03, 0.035, 0.022)):
    """Rohbau v3: am Ende oeffnet sich die Schlucht auf die Wiese im Abendlicht (Gregors Foto).
    Das Foto steht als Panorama weit hinter dem Ende, sein Horizont auf Augenhoehe; davor liegt
    eine dunkle Wiese auf Steg-Hoehe. Die Abendsonne kommt aus der Richtung der Sonne im Foto."""
    eye = WALK_Z + 1.7
    y_pano = A_DEPTH + PANO_DIST
    h = PANO_W * 9.0 / 16.0
    z0 = eye - MEADOW_HORIZON * h
    pano = textured_quad("Wiese-Panorama", -PANO_W / 2, PANO_W / 2, y_pano, z0, z0 + h,
                         image_material("Abendfoto", MEADOW_IMG, 1.2))
    pano.visible_shadow = False  # das Foto darf die Abendsonne nicht verdecken
    bm = bmesh.new()
    corners = [(-PANO_W / 2, A_DEPTH), (PANO_W / 2, A_DEPTH), (PANO_W / 2, y_pano - 0.5), (-PANO_W / 2, y_pano - 0.5)]
    bm.faces.new([bm.verts.new((x, y, WALK_Z - 0.01)) for x, y in corners])
    meadow = material("Wiese-Boden", ground, rough=1.0)
    # Gras spiegelt nicht: ohne Glanz wird die Wiese bei flachem Blick nicht grau vom Himmel
    next(n for n in meadow.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs["Specular IOR Level"].default_value = 0.0
    mesh_object("Wiese-Boden", bm, meadow)
    sx, sy = MEADOW_SUN
    sun_pos = Vector(((sx - 0.5) * PANO_W, y_pano, z0 + (1.0 - sy) * h))
    d = (Vector((0.0, A_DEPTH, eye)) - sun_pos).normalized()
    add_light("Abendsonne", "SUN", sun_pos, d.to_track_quat("-Z", "Y").to_euler(), 3.0, (1.0, 0.62, 0.36),
              angle=math.radians(2.0))
    cams["E1-ende"] = ((0.0, 66.0, eye), (0.0, 200.0, eye + 3.0), 24)
    cams["E2-wiese"] = ((0.0, A_DEPTH + 4.0, eye), (0.0, A_DEPTH + 304.0, eye + 69.0), 24)
    cams["E3-rueckblick"] = ((30.0, A_DEPTH + 75.0, WALK_Z + 2.0), (0.0, A_DEPTH, 18.0), 28)


def gallery(leaves, mats, cuts, cams, interior, right_now=False):
    """Rohbau v2: begehbarer Steg, senkrechtes Galerieband in beiden Waenden, Projekte als
    Nischen (N), Grossbilder auf den Waenden (G) oder Vitrinen auf dem Steg (V)."""
    X, o = Vector((1.0, 0.0, 0.0)), Vector((0.0, 0.0, 0.0))
    xb = {side: abs(inner_x(leaves[side], WALK_Z + BAND_H)) for side in leaves}
    print(f"[A] Steg auf {WALK_Z} m Hoehe, Galeriegang {xb['L'] + xb['R']:.2f} m breit, Band {BAND_H} m hoch")
    patina = material("Patina-Licht", (0.0, 0.0, 0.0), rough=1.0, emission=normalized(PATINA), strength=4.0)

    for side in leaves:
        s = 1.0 if side == "R" else -1.0
        x_in = abs(inner_x(leaves[side], WALK_Z - 0.6)) - 1.0
        # Senkrechte Galeriewand: schneidet die schraege Wand bis zur Bandhoehe weg
        oriented_box(f"Band-{side}", o, X, Y_AXIS, Z_AXIS, tuple(sorted((s * x_in, s * xb[side]))),
                     (BAND_Y0, A_DEPTH + 1.0), (WALK_Z - 0.6, WALK_Z + BAND_H), coll=cuts[side])
        # Patina-Lichtband am Fuss der Galeriewand
        oriented_box(f"Lichtband-{side}", o, X, Y_AXIS, Z_AXIS, tuple(sorted((s * (xb[side] - 0.12), s * (xb[side] - 0.02)))),
                     (BAND_Y0, A_DEPTH), (WALK_Z, WALK_Z + 0.05), mat=patina)
    width = max(xb.values()) + 0.6
    oriented_box("Steg", o, X, Y_AXIS, Z_AXIS, (-width, width), (WALK_Y0, A_DEPTH), (WALK_Z - 0.5, WALK_Z), mat=mats["walk"])

    eye = WALK_Z + 1.7
    p = INTERIORS[interior]
    cams[f"{p}1-gang"] = ((0.0, 8.0, eye), (0.0, 70.0, WALK_Z + 3.2), 22)
    if interior == "nischen":
        cams["S0-eingang"] = ((0.0, -22.0, WALK_Z + 2.5), (0.0, 30.0, WALK_Z + 2.0), 26)
    if interior == "bilder":
        image = material("Grossbild", (0.0, 0.0, 0.0), rough=1.0, emission=(1.0, 0.97, 0.92), strength=1.0)
        image_hot = material("Grossbild-aktiv", (0.0, 0.0, 0.0), rough=1.0, emission=(1.0, 0.97, 0.92), strength=1.6)
    if interior == "vitrinen":
        glass = glass_material()

    for i, (yc, side, hot) in enumerate(A_NICHES, start=1):
        s = 1.0 if side == "R" else -1.0
        xw = xb[side]
        if interior == "nischen":
            nz = gallery_niche(i, yc, side, xw, mats, cuts, 180 if hot else 60, WARM)
            if hot:
                cams[f"{p}2-nah"] = ((-s * (xw - 1.4), yc - 6.5, eye - 0.05), (s * (xw + 0.6), yc, nz + GN_H / 2), 30)
        elif interior == "bilder":
            # Grosses Lichtbild, das der Kruemmung der Wand oberhalb des Galeriebands folgt
            za, zb, half = WALK_Z + BAND_H + 0.8, WALK_Z + BAND_H + 8.8, 5.0
            bm = bmesh.new()
            rows = []
            for k in range(25):
                q, _, n = wall_frame(leaves[side], za + (zb - za) * k / 24)
                pt = q + n * 0.06
                rows.append((bm.verts.new((pt.x, yc - half, pt.z)), bm.verts.new((pt.x, yc + half, pt.z))))
            for (a0, a1), (b0, b1) in zip(rows, rows[1:]):
                bm.faces.new((a0, a1, b1, b0))
            mesh_object(f"Grossbild-{i}", bm, image_hot if hot else image)
            if hot:
                # Kamera schwebt frontal vor das Bild (entlang der Wandnormale), leicht davor
                q, _, n = wall_frame(leaves[side], (za + zb) / 2)
                q.y = yc
                cams[f"{p}2-nah"] = (q + n * 22.0 - Y_AXIS * 3.0, q, 28)
        else:
            vx = s * (xw - 1.5)
            oriented_box(f"Sockel-{i}", o, X, Y_AXIS, Z_AXIS, (vx - 0.55, vx + 0.55), (yc - 0.55, yc + 0.55),
                         (WALK_Z, WALK_Z + 1.0), mat=mats["clay"])
            oriented_box(f"Vitrine-{i}", o, X, Y_AXIS, Z_AXIS, (vx - 0.5, vx + 0.5), (yc - 0.5, yc + 0.5),
                         (WALK_Z + 1.0, WALK_Z + 2.0), mat=glass)
            bm = bmesh.new()
            bmesh.ops.create_uvsphere(bm, u_segments=32, v_segments=16, radius=0.26,
                                      matrix=Matrix.Translation((vx, yc, WALK_Z + 1.26)))
            for f in bm.faces:
                f.smooth = True
            mesh_object(f"Objekt-{i}", bm, mats["panel"])
            add_area(f"Spot-{i}", (vx, yc, WALK_Z + 4.4), (0.0, 0.0, 0.0), 420 if hot else 160, WARM, 1.2, 1.2)
            if hot:
                cams[f"{p}2-nah"] = ((-s * (xw - 1.6), yc - 6.0, eye + 0.1), (vx, yc, WALK_Z + 1.4), 32)
    if right_now and interior == "nischen":
        # "Right now": die letzte Nische leuchtet in Patina - hier waechst noch etwas
        yc, side = RIGHT_NOW
        gallery_niche(len(A_NICHES) + 1, yc, side, xb[side], mats, cuts, 90, normalized(PATINA))


def build_schlucht(interior="none", ending="none", look="clay"):
    clear_scene()
    leaves = read_leaves(A_SCALE)
    xs = [x for p in leaves.values() for x, _ in p]
    zs = [z for p in leaves.values() for _, z in p]
    print(f"[A] Zeichen {max(xs) - min(xs):.1f} m breit, {max(zs):.1f} m hoch, Schlucht {A_DEPTH:.0f} m lang")
    for z in (2, 5, 8, 11.5, 15, 20, 30):
        print(f"    Spalt auf {z:5.1f} m Hoehe: {gap(leaves, z):6.2f} m")
    mats = base_materials(look)

    walls = {}
    for side, poly in leaves.items():
        ob = leaf_prism(f"Blatt-{side}", poly, mats["clay"], 0.0, A_DEPTH, A_RING)
        add_bevel(ob, A_BEVEL)
        walls[side] = ob

    cuts = {side: cut_collection(f"Schnitt-{side}") for side in walls}
    if interior == "none":
        cams = dict(A_CAMERAS)
        wall_niches(leaves, mats, cuts, cams)
    else:
        cams = {"A1-zeichen": A_CAMERAS["A1-zeichen"]} if ending != "none" else {}
        gallery(leaves, mats, cuts, cams, interior, right_now=ending != "none")
    if look == "logo":
        add_veins(leaves, cuts)
        cams["A2-anflug"] = A_CAMERAS["A2-anflug"]
    for side, ob in walls.items():
        add_cut(ob, cuts[side])
    finish(walls.values())
    for c in cuts.values():
        finish([], c)

    floor_plane(mats["floor"], 600.0, (0.0, A_DEPTH, 0.0))
    if interior == "none":
        crease_line(leaves)
    if ending == "wiese":
        meadow_ending(cams, ground=(0.004, 0.008, 0.006) if look == "logo" else (0.03, 0.035, 0.022))

    if look == "logo":
        # Wie im Logo: weisse Blaetter vor Petrol. Streiflicht von oben laesst die Blattadern erscheinen.
        set_world(PETROL, 1.0)
        add_light("Sonne", "SUN", (0.0, 0.0, 80.0), (math.radians(25), math.radians(12), 0.0), 5.5,
                  (0.97, 0.98, 1.0), angle=math.radians(4))
    else:
        set_world((0.012, 0.02, 0.024), 1.0)
        add_light("Sonne", "SUN", (0.0, 0.0, 80.0), (math.radians(25), math.radians(12), 0.0), 2.5,
                  (1.0, 0.95, 0.88), angle=math.radians(6))
    if ending == "none":
        add_area("Ende", (0.0, A_DEPTH + 6.0, 18.0), (math.radians(-90), 0.0, 0.0), 15000, normalized(PETROL), 26.0, 30.0)
    return {name: add_camera(name, *spec) for name, spec in cams.items()}


# ------------------------------------------------------------------ Variante B
def build_rotunde():
    clear_scene()
    leaves = read_leaves(B_SCALE)
    xs = [x for p in leaves.values() for x, _ in p]
    zs = [z for p in leaves.values() for _, z in p]
    print(f"[B] Skulptur {max(xs) - min(xs):.1f} m breit, {max(zs):.2f} m hoch; Raum {2 * B_R:.0f} m Durchmesser, {B_H:.0f} m hoch")
    mats = base_materials()

    sculpture = []
    for side, poly in leaves.items():
        ob = leaf_prism(f"Skulptur-{side}", poly, mats["clay"], -B_DEPTH / 2, B_DEPTH / 2, B_DEPTH)
        add_bevel(ob, B_BEVEL)
        sculpture.append(ob)
    finish(sculpture)

    wall = ring_solid("Rundwand", B_R, B_R + B_WALL, 0.0, B_H, 192, mats["clay"])
    ceiling = ring_solid("Decke", B_OCULUS, B_R + B_WALL, B_H, B_H + 0.6, 192, mats["clay"])
    w, (z0, z1), d = B_NICHE["w"], B_NICHE["z"], B_NICHE["d"]
    cuts = cut_collection("Schnitt-Wand")
    cams = dict(B_CAMERAS)
    for i, (phi, hot) in enumerate(B_NICHES, start=1):
        a = math.radians(phi)
        r_hat = Vector((math.sin(a), math.cos(a), 0.0))      # nach aussen
        s_hat = Vector((math.cos(a), -math.sin(a), 0.0))     # entlang der Wand
        q = r_hat * B_R
        oriented_box(f"Schnitt-{i}", q, r_hat, s_hat, Z_AXIS, (-1.0, d), (-w / 2, w / 2), (z0, z1), coll=cuts)
        oriented_box(f"Bild-{i}", q, r_hat, s_hat, Z_AXIS, (d - 0.05, d - 0.02), (-w / 2 + 0.25, w / 2 - 0.25),
                     (z0 + 0.35, z1 - 0.45), mat=mats["panel"])
        add_area(f"Nischenlicht-{i}", q + r_hat * (d / 2) + Z_AXIS * (z1 - 0.06), basis_euler(r_hat, Z_AXIS),
                 300 if hot else 110, WARM, d * 0.8, w - 0.5)
        if hot:
            center = q + r_hat * (d / 2) + Z_AXIS * ((z0 + z1) / 2)
            cams["B3-nische"] = (q - r_hat * 9.0 - s_hat * 3.5 + Z_AXIS * 1.9, center, 28)
    add_cut(wall, cuts)
    finish([wall, ceiling], cuts)

    floor_plane(mats["floor"], 60.0, (0.0, 0.0, 0.0))
    ring_mat = material("Petrol-Licht", (0.0, 0.0, 0.0), rough=1.0, emission=normalized(PETROL), strength=6.0)
    flat_ring("Petrol-Ring", B_R - 0.35, B_R - 0.15, 0.01, 192, ring_mat)

    set_world((0.008, 0.012, 0.015), 1.0)
    add_light("Sonne", "SUN", (0.0, 0.0, 40.0), (math.radians(6), math.radians(-4), 0.0), 5.0,
              (1.0, 0.95, 0.88), angle=math.radians(1.0))
    add_light("Himmel", "AREA", (0.0, 0.0, B_H + 0.3), (0.0, 0.0, 0.0), 1500, (0.85, 0.92, 1.0),
              shape="DISK", size=2 * B_OCULUS)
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
    p.add_argument("--variant", choices=["A", "B", "all"], default="all")
    p.add_argument("--interior", choices=["none", "all", *INTERIORS], default="none",
                   help="nur Variante A: Steg + Galerieband mit Nischen, Grossbildern oder Vitrinen (Rohbau v2)")
    p.add_argument("--ending", choices=["none", "wiese"], default="none",
                   help="nur Variante A mit Galerie: Ende der Schlucht (Rohbau v3)")
    p.add_argument("--look", choices=["clay", "logo"], default="clay",
                   help="clay = graues Modell; logo = weisse Blaetter auf Petrol mit Blattadern (look-v1)")
    p.add_argument("--quality", choices=sorted(QUALITY), default="preview")
    p.add_argument("--views", default="all")
    p.add_argument("--no-render", action="store_true")
    return p.parse_args(argv)


def main():
    args = parse_args()
    jobs = []  # (Variante, Bezeichnung, Bau-Funktion, Rohbau-Version)
    if args.variant in ("A", "all"):
        for it in (list(INTERIORS) if args.interior == "all" else [args.interior]):
            if it == "none":
                jobs.append(("A", "schlucht", build_schlucht, "rohbau-v1"))
            elif args.ending != "none":
                version = "look-v1" if args.look == "logo" else "rohbau-v3"
                label = f"schlucht-{it}-{args.ending}" + ("-logo" if args.look == "logo" else "")
                jobs.append(("A", label, lambda it=it: build_schlucht(it, args.ending, args.look), version))
            else:
                jobs.append(("A", f"schlucht-{it}", lambda it=it: build_schlucht(it), "rohbau-v2"))
    if args.variant in ("B", "all"):
        jobs.append(("B", "rotunde", build_rotunde, "rohbau-v1"))
    wanted = None if args.views == "all" else set(args.views.split(","))
    os.makedirs(BLEND_DIR, exist_ok=True)
    t_all = time.time()
    for v, label, build, version in jobs:
        out_dir = os.path.join(RENDER_DIR, version if args.quality != "preview" else version + "-vorschau")
        os.makedirs(out_dir, exist_ok=True)
        t0 = time.time()
        cams = build()
        setup_render(args.quality)
        blend = os.path.join(BLEND_DIR, f"{version}-{v}-{label}.blend")
        bpy.ops.wm.save_as_mainfile(filepath=blend, compress=True)
        print(f"[{v}] Szene gebaut und gespeichert in {time.time() - t0:.1f} s: {blend}", flush=True)
        if args.no_render:
            continue
        sc = bpy.context.scene
        # Das Licht waechst mit der Fahrt: Start und Eingang (A, S) bleiben dunkel, Wiese und
        # Abendsonne erscheinen erst im Galeriegang. Auf der Website blendet das Scrollen sie ein.
        evening = [ob for ob in bpy.data.objects if ob.name.startswith(("Wiese-", "Abendsonne"))]
        for name, cam in cams.items():
            if wanted and name not in wanted:
                continue
            for ob in evening:
                ob.hide_render = name.startswith(("A", "S"))
            t = time.time()
            sc.camera = cam
            sc.render.filepath = os.path.join(out_dir, name + ".png")
            bpy.ops.render.render(write_still=True)
            print(f"RENDER {name}: {time.time() - t:.0f} s -> {sc.render.filepath}", flush=True)
    print(f"FERTIG nach {time.time() - t_all:.0f} s", flush=True)


main()
