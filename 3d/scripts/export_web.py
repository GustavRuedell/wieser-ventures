"""
Exportiert die Szene fuer die Website.

Baut die Szene aus szene.py (Farbfassung "umgebung": weisse Blaetter, Himmel und Boden in Patina) und schreibt
  website/assets/szene.glb   Geometrie und Materialien (ohne Lichter, Kameras, Dunst und Lichtflaeche -
                             die macht die Website selbst, damit sie mit dem Scrollen wachsen koennen)
  website/assets/szene.json  Kamerastationen, runde Halle mit Bildtafeln, Lichtpositionen und Farben (three.js)

Aufruf (PowerShell, im Projektordner):
  & "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe" --background --factory-startup `
      --python-exit-code 1 --python 3d/scripts/export_web.py

Koordinaten: Blender (x, y, z) mit Z nach oben wird zu three.js (x, z, -y) mit Y nach oben.
"""
import json
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import szene  # noqa: E402  (baut beim Import nichts, main() laeuft nur als Hauptskript)

COLORWAY = "umgebung"
OUT_DIR = os.path.join(szene.ROOT, "website", "assets")


def to_three(v):
    return [round(float(v[0]), 3), round(float(v[2]), 3), round(-float(v[1]), 3)]


def to_hex(rgb_linear):
    def enc(c):
        c = max(0.0, min(1.0, c))
        return 12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055
    return "#" + "".join(f"{round(enc(c) * 255):02x}" for c in rgb_linear)


def hall_data(leaves):
    """Runde Halle (gebogene Galerie) fuer die Website. Winkel theta in Grad im Uhrzeigersinn ab geradeaus (zum
    Licht); in three.js zeigt Richtung theta nach (sin theta, 0, -cos theta)."""
    xb = {side: abs(szene.inner_x(leaves[side], szene.WALK_Z + szene.BAND_H)) for side in leaves}
    r_panel = szene.HALL_R - szene.PANEL_GAP - 0.03   # Vorderseite der Tafeln
    hall = {
        "center": to_three((0.0, szene.HALL_Y, szene.WALK_Z)),
        "radius": szene.HALL_R,
        "height": szene.HALL_H,
        "opening": round(math.degrees(math.asin(max(xb.values()) / szene.HALL_R)), 2),  # halber Winkel des Durchgangs
        "panel": {
            "radius": round(r_panel, 3),
            "width": szene.PANEL_W,
            "half": round(math.degrees(szene.PANEL_W / 2 / r_panel), 3),  # halber Bogenwinkel einer Tafel
            "bottom": szene.WALK_Z + szene.PANEL_Z,
            "top": round(szene.WALK_Z + szene.PANEL_Z + szene.PANEL_H, 3),
        },
        "panels": [{"id": i, "kind": kind, "theta": theta} for i, (theta, kind) in enumerate(szene.PANELS, start=1)],
    }
    return hall, xb


def front_gap(leaves, depth=-0.05, margin=0.03, step=0.25):
    """Umriss der Luecke zwischen den Blaettern an der Vorderkante, fuer die Maske im Startbild (three.js:
    je Hoehe y die linke und rechte Kante). depth: Abstand hinter der Vorderkante - negativ, also knapp davor,
    weil die weisse Platte unter dem Steg buendig mit den Blaettern abschliesst und mit verdeckt werden muss.
    margin: die Maske reicht 3 cm in die Blaetter hinein, damit am Rand kein Spalt bleibt."""
    top = min(max(z for _, z in leaves[s]) for s in leaves) - 0.05
    rows = []
    n = int(top / step)
    for i in range(n + 1):
        z = min(i * step, top)
        rows.append([round(z, 3), round(szene.inner_x(leaves["L"], z) - margin, 3),
                     round(szene.inner_x(leaves["R"], z) + margin, 3)])
    if rows[-1][0] < top:
        rows.append([round(top, 3), round(szene.inner_x(leaves["L"], top) - margin, 3),
                     round(szene.inner_x(leaves["R"], top) + margin, 3)])
    return {"depth": -depth, "rows": rows}


def camera_data(cams):
    out = {}
    for name, ob in cams.items():
        cam = ob.data
        # Blickrichtung direkt aus der Drehung (matrix_world ist ohne Szenen-Update noch nicht gesetzt)
        target = ob.location + ob.rotation_euler.to_quaternion() @ szene.Vector((0.0, 0.0, -10.0))
        out[name] = {
            "position": to_three(ob.location),
            "target": to_three(target),
            "hfov": round(math.degrees(2 * math.atan(cam.sensor_width / 2 / cam.lens)), 2),
        }
    return out


def main():
    """Echtzeit-Fassung (ohne gebackenes Licht). Die gebackene Fassung schreibt bake_web.py."""
    cw = szene.COLORWAYS[COLORWAY]
    cam_data = camera_data(szene.build_scene(cw))
    for ob in list(bpy.data.objects):
        if ob.type in {"LIGHT", "CAMERA"} or ob.name in ("Licht-Dunst", "Licht-Flaeche"):
            bpy.data.objects.remove(ob, do_unlink=True)

    os.makedirs(OUT_DIR, exist_ok=True)
    glb = os.path.join(OUT_DIR, "szene.glb")
    bpy.ops.export_scene.gltf(filepath=glb, export_format="GLB", export_yup=True, export_apply=True)
    print(f"GLB: {glb} ({os.path.getsize(glb) / 1024:.0f} KB)", flush=True)
    write_json(cw, cam_data)


def write_json(cw, cam_data, extra=None):
    leaves = szene.read_leaves()
    hall, xb = hall_data(leaves)
    sun_rot = (math.radians(25), math.radians(12))
    a, b = sun_rot
    sun_dir = (-math.cos(a) * math.sin(b), math.sin(a), -math.cos(a) * math.cos(b))  # Richtung, in die das Licht faellt
    data = {
        "colorway": COLORWAY,
        "colors": {
            "sky": to_hex(cw["sky"]),
            "ground": to_hex(cw["ground"]),
            "leaf": to_hex(cw["leaf"]),
            "line": to_hex(cw["line"]),
            "warm": to_hex(szene.WARM),
            "patina": to_hex(szene.PATINA),
            "heaven": to_hex(szene.HEAVEN_LIGHT),
        },
        "walkHeight": szene.WALK_Z,
        "eyeHeight": szene.EYE,
        "depth": szene.DEPTH,
        "corridorHalfWidth": round(max(xb.values()), 3),
        "sunDirection": to_three(sun_dir),
        "lightWall": to_three((0.0, szene.LIGHT_WALL_Y, szene.WALK_Z + 6.0)),
        "lightSpot": to_three((0.0, szene.DEPTH + 16.0, szene.WALK_Z + 9.0)),
        "cameras": cam_data,
        "hall": hall,
        "frontGap": front_gap(leaves),
        **(extra or {}),
    }
    path = os.path.join(OUT_DIR, "szene.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2, ensure_ascii=False)
    print(f"JSON: {path}", flush=True)


if __name__ == "__main__":
    main()
