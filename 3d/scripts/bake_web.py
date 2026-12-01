"""
Backt das Licht der Szene fuer die Website (Lichtkarten).

Statt einfacher Echtzeit-Beleuchtung zeigt der Browser dann das Licht aus Cycles: weiche Schatten,
dunklere Ecken, Licht, das zwischen den Waenden hin- und herfaellt, warmes Licht auf den Bildern der Halle.

Schritte (jeder in einem eigenen Blender-Lauf, damit keiner an ein Zeitlimit stoesst):
  prepare  Szene bauen, in Backobjekte aufteilen (gang, halle, huelle, steg, boden), UVs anlegen,
           speichern als 3d/blend/backen.blend
  bake     ein Objekt in einer Lichtebene backen -> 3d/bake/<objekt>-<ebene>.exr (Gleitkomma)
  export   entrauschen, als WebP fuer die Website verpacken, GLB und Szenendaten schreiben

Backobjekte:
  gang     Galerieband und Abschluss am Eingang (nah an der Kamera: feine Aufloesung)
  halle    runde Halle: Wand, Decke und Bildtafeln (eigene Karte, fein, hellere Werte unter den Bildlichtern)
  huelle   alle uebrigen Flaechen der beiden Blaetter
  steg     Steg mit runder Plattform und Steg ins Licht
  boden    Boden um das Zeichen (Schatten des Zeichens beim Start)

Lichtebenen:
  a  Himmel, Sonne, Bildlichter, Lichtlinien (immer an)
  b  nur der Strahler am Ende (die Website blendet das Himmelslicht mit dem Scrollen ein)

Aufruf (PowerShell, im Projektordner):
  $b = "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe"
  & $b --background --factory-startup --python-exit-code 1 --python 3d/scripts/bake_web.py -- --step prepare
  & $b --background --factory-startup --python-exit-code 1 3d/blend/backen.blend `
      --python 3d/scripts/bake_web.py -- --step bake --target gang --layer a
  & $b --background --factory-startup --python-exit-code 1 3d/blend/backen.blend `
      --python 3d/scripts/bake_web.py -- --step export
"""
import argparse
import json
import math
import os
import sys
import time

import bmesh
import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import szene  # noqa: E402  (baut beim Import nichts)
import export_web  # noqa: E402

COLORWAY = "umgebung"
BAKE_BLEND = os.path.join(szene.BLEND_DIR, "backen.blend")
BAKE_DIR = os.path.join(szene.ROOT, "3d", "bake")
WEB_DIR = os.path.join(szene.ROOT, "website", "assets")
TEX_DIR = os.path.join(WEB_DIR, "licht")

# Aufloesung der Lichtkarten, Rauheit fuer den Glanz im Browser, Samples je Lichtebene (danach entrauscht
# OpenImageDenoise). Die Halle hat eine eigene Karte: unter den Bildlichtern ist es viel heller als an den
# Gangwaenden, in einer gemeinsamen 8-Bit-Karte blieben fuer die Waende zu wenige Helligkeitsstufen.
TARGETS = {
    "gang": {"size": 4096, "rough": 0.45, "samples": {"a": 64, "b": 48}},
    "halle": {"size": 4096, "rough": 0.45, "samples": {"a": 128, "b": 48}},
    "huelle": {"size": 4096, "rough": 0.45, "samples": {"a": 64, "b": 48}},
    "steg": {"size": 2048, "rough": 0.3, "samples": {"a": 96, "b": 64}},
    "boden": {"size": 2048, "rough": 0.25, "samples": {"a": 64}},
}
# Lange Flaechen in Stuecke teilen, damit die UV-Inseln sich gut packen lassen (vor und hinter der Halle)
Y_CUTS = (18.0, 33.0, 51.0, 68.0, 85.0, 120.0)
# Gebackener Boden rund ums Zeichen (x halbe Breite, y von..bis); weiter draussen ist das Licht gleichmaessig
GROUND_NEAR = (130.0, -230.0, 230.0)
BAKE_MARGIN = 16         # Bildpunkte, um die jede Insel nach aussen erweitert wird (keine dunklen Naehte)
HEAVEN = ("Licht-Flaeche", "Licht-Strahler")


def log(msg):
    print(msg, flush=True)


# ------------------------------------------------------------------ Vorbereiten
def cut_along(bm):
    """Flaechen quer zur Laufrichtung zerschneiden und an den Schnitten trennen."""
    for y in Y_CUTS:
        geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
        res = bmesh.ops.bisect_plane(bm, geom=geom, dist=1e-4, plane_co=(0.0, y, 0.0), plane_no=(0.0, 1.0, 0.0))
        edges = [e for e in res["geom_cut"] if isinstance(e, bmesh.types.BMEdge)]
        if edges:
            bmesh.ops.split_edges(bm, edges=edges)


def part_of(src, name, keep):
    """Kopie von src mit nur den Flaechen, fuer die keep(flaeche) gilt."""
    me = src.data.copy()
    me.name = name
    bm = bmesh.new()
    bm.from_mesh(me)
    cut_along(bm)
    bm.normal_update()
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if not keep(f)], context="FACES")
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def select_only(objs):
    bpy.context.view_layer.update()  # entfernte Objekte verschwinden sonst erst verzoegert aus der Ansicht
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]


def join(objs, name):
    select_only(objs)
    bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    ob.name = name
    ob.data.name = name
    return ob


def unwrap(ob, size, fill=False):
    """Lichtkarten-UVs: Flaechengruppen nach Winkel projizieren und dicht packen.
    fill: auf die ganze Karte strecken (fuer den Boden: weiches Licht vertraegt ungleiche Bildpunkte)."""
    if not ob.data.uv_layers:
        ob.data.uv_layers.new(name="Licht")
    select_only([ob])
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(45), margin_method="FRACTION",
                             island_margin=(BAKE_MARGIN * 1.5) / size, area_weight=0.0,
                             correct_aspect=True, scale_to_bounds=fill)
    bpy.ops.object.mode_set(mode="OBJECT")


def own_materials(ob, target):
    """Jedes Backobjekt bekommt eigene Materialkopien (jede Kopie schreibt in ihre eigene Lichtkarte).
    Leere Plaetze stammen von den Schnittkoerpern (Galerieband, Nischen): sie bekommen das Blattmaterial."""
    main = next(s.material for s in ob.material_slots if s.material)
    for slot in ob.material_slots:
        m = (slot.material or main).copy()
        m.name = f"{(slot.material or main).name}@{target}"
        slot.material = m


def split_ground():
    """Boden in einen gebackenen Bereich ums Zeichen und einen gleichmaessigen Rest teilen."""
    src = bpy.data.objects["Boden"]
    pts = [src.matrix_world @ szene.Vector(c) for c in src.bound_box]
    x0, x1 = min(p.x for p in pts), max(p.x for p in pts)
    y0, y1 = min(p.y for p in pts), max(p.y for p in pts)
    z = pts[0].z
    nx, ny0, ny1 = GROUND_NEAR
    mat = src.material_slots[0].material

    def rect(name, xa, xb, ya, yb):
        bm = bmesh.new()
        bm.faces.new([bm.verts.new((x, y, z)) for x, y in ((xa, ya), (xb, ya), (xb, yb), (xa, yb))])
        return szene.mesh_object(name, bm, mat)

    near = rect("boden", -nx, nx, ny0, ny1)
    far = [rect("Boden-fern-1", x0, -nx, y0, y1), rect("Boden-fern-2", nx, x1, y0, y1),
           rect("Boden-fern-3", -nx, nx, y0, ny0), rect("Boden-fern-4", -nx, nx, ny1, y1)]
    bpy.data.objects.remove(src, do_unlink=True)
    return near, join(far, "boden-fern")


def prepare():
    t0 = time.time()
    cw = szene.COLORWAYS[COLORWAY]
    szene.build_scene(cw)
    # Der Dunst wuerde das Backen nur verlangsamen und das Licht vernebeln; im Browser macht ihn die Website
    bpy.data.objects.remove(bpy.data.objects["Licht-Dunst"], do_unlink=True)
    log(f"Szene gebaut: {time.time() - t0:.1f} s")

    leaves = szene.read_leaves()
    xw = {s: abs(szene.inner_x(leaves[s], szene.WALK_Z + szene.BAND_H)) for s in leaves}  # Ebene der Galeriewand
    x_gang = max(xw.values()) + 0.3

    def in_hall(f):
        """Wand, Decke und Boden der runden Halle (alles innerhalb des Hallenzylinders)."""
        c = f.calc_center_median()
        return (math.hypot(c.x, c.y - szene.HALL_Y) <= szene.HALL_R + 0.05
                and szene.WALK_Z - 0.7 <= c.z <= szene.WALK_Z + szene.HALL_H + 0.05)

    def in_gang(f):
        c = f.calc_center_median()
        return (abs(c.x) <= x_gang and szene.WALK_Z - 1.0 <= c.z <= szene.WALK_Z + szene.BAND_H + 0.3
                and szene.BAND_Y0 - 0.3 <= c.y <= szene.DEPTH + 0.3 and not in_hall(f))

    gang, halle, huelle = [], [], []
    for side in ("L", "R"):
        src = bpy.data.objects[f"Blatt-{side}"]
        gang.append(part_of(src, f"Gang-{side}", in_gang))
        halle.append(part_of(src, f"Halle-{side}", in_hall))
        huelle.append(part_of(src, f"Huelle-{side}", lambda f: not in_gang(f) and not in_hall(f)))
        bpy.data.objects.remove(src, do_unlink=True)
    halle += [o for o in bpy.data.objects if o.name.startswith("Bild-")]
    gang.append(bpy.data.objects["Eingang-Abschluss"])

    # Die Unterseite des Stegs sieht man nie: weglassen spart die halbe Lichtkarte
    steg = []
    for name in ("Steg", "Licht-Steg"):
        src = bpy.data.objects[name]
        steg.append(part_of(src, f"{name}-teil", lambda f: f.normal.z > -0.5))
        bpy.data.objects.remove(src, do_unlink=True)

    # Weisse Platte vorn unter dem Steg: die Vorderseite backt mit der Huelle (gleiche Lichtkarte wie die Vorderseite
    # der Blaetter, keine sichtbare Naht), die Oberseite mit dem Steg (er reicht so bis zur Vorderkante)
    plate = bpy.data.objects["Front-Platte"]
    huelle.append(part_of(plate, "Platte-vorn", lambda f: f.normal.y < -0.9))
    steg.append(part_of(plate, "Platte-oben", lambda f: f.normal.y >= -0.9))
    bpy.data.objects.remove(plate, do_unlink=True)

    near, _far = split_ground()
    objs = {
        "gang": join(gang, "gang"),
        "halle": join(halle, "halle"),
        "huelle": join(huelle, "huelle"),
        "steg": join(steg, "steg"),
        "boden": near,
    }
    for target, ob in objs.items():
        t = time.time()
        own_materials(ob, target)
        unwrap(ob, TARGETS[target]["size"], fill=target == "boden")
        log(f"{target}: {len(ob.data.polygons)} Flaechen, UVs in {time.time() - t:.1f} s")

    os.makedirs(szene.BLEND_DIR, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=BAKE_BLEND, compress=True)
    log(f"Gespeichert: {BAKE_BLEND} (gesamt {time.time() - t0:.0f} s)")


# ------------------------------------------------------------------ Backen
def setup_cycles(samples):
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    cy = sc.cycles
    cy.device = "CPU"
    cy.samples = samples
    cy.max_bounces = 8
    cy.diffuse_bounces = 4
    cy.glossy_bounces = 2
    cy.transmission_bounces = 0
    cy.volume_bounces = 0
    cy.caustics_reflective = False
    cy.caustics_refractive = False


def set_layer(layer):
    """Ebene a: Himmel, Sonne, Bildlichter, Lichtlinien. Ebene b: nur der Strahler am Ende."""
    base = [o for o in bpy.data.objects if o.name == "Sonne" or o.name.startswith(("Nischenlicht", "Bildlicht"))]
    for o in base:
        o.hide_render = layer != "a"
    for name in HEAVEN:
        ob = bpy.data.objects.get(name)
        if ob:
            # Die leuchtende Flaeche beleuchtet die Waende nicht (wie in den Renders), nur der Strahler
            ob.hide_render = layer != "b" or name == "Licht-Flaeche"
    bg = next(n for n in bpy.context.scene.world.node_tree.nodes if n.type == "BACKGROUND")
    bg.inputs["Strength"].default_value = 1.0 if layer == "a" else 0.0
    line = bpy.data.materials["Lichtlinie"].node_tree.nodes["Principled BSDF"]
    line.inputs["Emission Strength"].default_value = 4.0 if layer == "a" else 0.0


def bake(target, layer, samples, size):
    setup_cycles(samples)
    set_layer(layer)
    if target == "boden":
        # Kein Schatten des Zeichens auf dem Boden (Wunsch des Users): fuer die Bodenkarte ist das Zeichen samt Steg
        # unsichtbar - kein Schatten, keine Abdunklung durch verdeckten Himmel. Im Gang bleiben alle Schatten.
        for other in bpy.data.objects:
            if other.name in ("gang", "halle", "nischen", "huelle", "steg") or other.name.startswith(("Lichtband",
                                                                                                    "Lichtring")):
                other.hide_render = True
    ob = bpy.data.objects[target]
    img = bpy.data.images.new(f"{target}-{layer}", size, size, alpha=False, float_buffer=True)
    # Als Daten markieren: sonst kodiert Blender 5.3 das lineare Licht beim Speichern als EXR in sRGB um
    img.colorspace_settings.is_data = True
    for slot in ob.material_slots:
        nt = slot.material.node_tree
        node = nt.nodes.new("ShaderNodeTexImage")
        node.image = img
        nt.nodes.active = node
    select_only([ob])
    t = time.time()
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT", "INDIRECT", "COLOR"}, margin=BAKE_MARGIN,
                        margin_type="EXTEND", use_clear=True, target="IMAGE_TEXTURES")
    log(f"BAKE {target}-{layer}: {size}x{size}, {samples} Samples, {time.time() - t:.0f} s")
    os.makedirs(BAKE_DIR, exist_ok=True)
    path = os.path.join(BAKE_DIR, f"{target}-{layer}.exr")
    img.filepath_raw = path
    img.file_format = "OPEN_EXR"
    img.save()
    log(f"Gespeichert: {path}")


# ------------------------------------------------------------------ Export
def load_linear(path):
    """EXR laden und linear lesen. Die Markierung in der Datei entscheidet: 'Non-Color' sind rohe lineare
    Werte; aeltere Backdateien sind als sRGB gespeichert und werden von Blender beim Laden zurueckgerechnet."""
    img = bpy.data.images.load(path, check_existing=False)
    img.colorspace_settings.name  # Kopf lesen, damit die Markierung aus der Datei feststeht
    return img


def read_pixels(img):
    import numpy as np
    w, h = img.size
    px = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    return px.reshape(h, w, 4)


def fill_empty(px):
    """Leere Bildpunkte zwischen den UV-Inseln aus der Umgebung auffuellen (Push-Pull), damit der
    Entrauscher an den Inselraendern nicht ins Schwarze greift."""
    import numpy as np
    rgb = px[..., :3]
    mask = (rgb.max(axis=2) > 1e-6).astype(np.float32)
    levels = []
    c, m = rgb * mask[..., None], mask
    while min(c.shape[:2]) > 1:
        levels.append((c, m))
        h, w = c.shape[0] // 2 * 2, c.shape[1] // 2 * 2
        c = c[:h, :w].reshape(h // 2, 2, w // 2, 2, 3).sum(axis=(1, 3))
        m = m[:h, :w].reshape(h // 2, 2, w // 2, 2).sum(axis=(1, 3))
    est = c / np.maximum(m, 1e-9)[..., None]
    for c_l, m_l in reversed(levels):
        up = np.repeat(np.repeat(est, 2, axis=0), 2, axis=1)[:c_l.shape[0], :c_l.shape[1]]
        est = np.where((m_l > 0)[..., None], c_l / np.maximum(m_l, 1e-9)[..., None], up)
    out = px.copy()
    out[..., :3] = est
    out[..., 3] = 1.0
    return out, mask > 0


def denoise(px, tag):
    """Entrauschen mit OpenImageDenoise ueber den Compositor (nur das Bild, keine Szene rendern)."""
    sc = bpy.context.scene
    h, w = px.shape[:2]
    src_img = bpy.data.images.new(f"roh-{tag}", w, h, alpha=True, float_buffer=True)
    src_img.colorspace_settings.is_data = True  # rohe Werte, keine Farbumrechnung im Compositor
    src_img.pixels.foreach_set(px.ravel())
    tree = bpy.data.node_groups.new("Entrauschen", "CompositorNodeTree")
    sc.compositing_node_group = tree
    src = tree.nodes.new("CompositorNodeImage")
    src.image = src_img
    dn = tree.nodes.new("CompositorNodeDenoise")
    dn.inputs["HDR"].default_value = True
    tree.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
    out = tree.nodes.new("NodeGroupOutput")
    tree.links.new(src.outputs["Image"], dn.inputs["Image"])
    tree.links.new(dn.outputs["Image"], out.inputs[0])
    if sc.camera is None:
        sc.camera = next((o for o in bpy.data.objects if o.type == "CAMERA"), None)
    sc.render.resolution_x, sc.render.resolution_y = w, h
    sc.render.resolution_percentage = 100
    st = sc.render.image_settings
    st.file_format = "OPEN_EXR"
    st.color_depth = "32"
    tmp = os.path.join(BAKE_DIR, f"_entrauscht-{tag}.exr")
    sc.render.filepath = tmp
    bpy.ops.render.render(write_still=True)
    res = load_linear(tmp)
    clean = read_pixels(res)
    for img in (src_img, res):
        bpy.data.images.remove(img)
    bpy.data.node_groups.remove(tree)
    os.remove(tmp)
    return clean


def encode(px, path, quality):
    """Lineares Licht (Gleitkomma) in 8 Bit: durch scale teilen, sRGB-Kurve, als WebP speichern.
    Im Browser: Textur als sRGB laden (Grafikkarte macht daraus wieder linear) und mit scale multiplizieren."""
    import numpy as np
    rgb = np.maximum(px[..., :3], 0.0)
    peak = rgb.max(axis=2)
    covered = peak > 1e-6
    scale = float(np.percentile(peak[covered], 99.95)) if covered.any() else 1.0
    scale = math.ceil(max(scale, 1e-3) * 8) / 8
    v = np.clip(rgb / scale, 0.0, 1.0)
    enc = np.where(v <= 0.0031308, 12.92 * v, 1.055 * np.power(v, 1 / 2.4) - 0.055)
    h, w = peak.shape
    out = np.ones((h, w, 4), dtype=np.float32)
    out[..., :3] = np.round(enc * 255.0) / 255.0
    img = bpy.data.images.new(os.path.basename(path), w, h, alpha=False, float_buffer=False)
    img.colorspace_settings.name = "Non-Color"
    img.pixels.foreach_set(out.ravel())
    img.filepath_raw = path
    img.file_format = "WEBP"
    img.save(quality=quality)
    bpy.data.images.remove(img)
    return round(scale, 3)


def export(quality, use_denoise, only=None, textures_only=False):
    import numpy as np
    os.makedirs(TEX_DIR, exist_ok=True)
    baked = {}
    if only:
        # nur einzelne Karten neu: die uebrigen Angaben aus den bisherigen Szenendaten uebernehmen
        try:
            with open(os.path.join(WEB_DIR, "szene.json"), encoding="utf-8") as fh:
                baked = json.load(fh).get("baked", {})
        except FileNotFoundError:
            pass
        # Karten von Backobjekten, die es nicht mehr gibt (z. B. die frueheren Nischen), nicht weitertragen
        baked = {k: v for k, v in baked.items() if k in TARGETS or k == "boden-fern"}
    for target, cfg in TARGETS.items():
        entry = dict(baked.get(target, {}), rough=cfg["rough"])
        for layer in cfg["samples"]:
            if only and f"{target}-{layer}" not in only:
                continue
            path = os.path.join(BAKE_DIR, f"{target}-{layer}.exr")
            if not os.path.exists(path):
                log(f"FEHLT: {path}")
                continue
            img = load_linear(path)
            t = time.time()
            px, _covered = fill_empty(read_pixels(img))
            bpy.data.images.remove(img)
            if use_denoise:
                px = denoise(px, f"{target}-{layer}")
            if target == "boden":
                # Der Rest des Bodens ist gleichmaessig beleuchtet: Wert vom Rand des gebackenen Bereichs
                h, w = px.shape[:2]
                ring = np.concatenate([px[int(h * 0.02):int(h * 0.04), :, :3].reshape(-1, 3),
                                       px[-int(h * 0.04):-int(h * 0.02), :, :3].reshape(-1, 3),
                                       px[:, int(w * 0.02):int(w * 0.04), :3].reshape(-1, 3),
                                       px[:, -int(w * 0.04):-int(w * 0.02), :3].reshape(-1, 3)])
                baked["boden-fern"] = {"color": [round(float(c), 5) for c in np.median(ring, axis=0)]}
            name = f"{target}-{layer}.webp"
            scale = encode(px, os.path.join(TEX_DIR, name), quality)
            size_kb = os.path.getsize(os.path.join(TEX_DIR, name)) / 1024
            log(f"{name}: scale {scale}, {size_kb:.0f} KB, {time.time() - t:.0f} s")
            entry[layer] = {"file": f"assets/licht/{name}", "scale": scale}
        baked[target] = entry
    if textures_only:
        return

    # Kameradaten fuer die Website, dann alles entfernen, was nicht in die GLB gehoert
    cams = {o.name: o for o in bpy.data.objects if o.type == "CAMERA"}
    cam_data = export_web.camera_data(cams)
    for ob in list(bpy.data.objects):
        if ob.type in {"LIGHT", "CAMERA"} or ob.name in HEAVEN:
            bpy.data.objects.remove(ob, do_unlink=True)
    glb = os.path.join(WEB_DIR, "szene.glb")
    bpy.ops.export_scene.gltf(filepath=glb, export_format="GLB", export_yup=True, export_apply=True,
                              export_texcoords=True, export_normals=True, export_materials="EXPORT")
    log(f"GLB: {glb} ({os.path.getsize(glb) / 1024:.0f} KB)")
    export_web.write_json(szene.COLORWAYS[COLORWAY], cam_data, extra={"baked": baked})


# ------------------------------------------------------------------ Aufruf
def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--step", choices=("prepare", "bake", "export"), required=True)
    p.add_argument("--target", choices=sorted(TARGETS))
    p.add_argument("--layer", choices=("a", "b"))
    p.add_argument("--samples", type=int)
    p.add_argument("--size", type=int)
    p.add_argument("--quality", type=int, default=90)
    p.add_argument("--no-denoise", action="store_true")
    p.add_argument("--only", help="nur diese Karten verpacken, z. B. gang-a,steg-b")
    p.add_argument("--textures-only", action="store_true", help="keine GLB und keine Szenendaten schreiben")
    return p.parse_args(argv)


def main():
    args = parse_args()
    if args.step == "prepare":
        prepare()
    elif args.step == "bake":
        cfg = TARGETS[args.target]
        bake(args.target, args.layer, args.samples or cfg["samples"][args.layer], args.size or cfg["size"])
    else:
        only = set(args.only.split(",")) if args.only else None
        export(args.quality, not args.no_denoise, only, args.textures_only)


main()
