// wieser.ventures - Kamerafahrt durch die Schlucht.
// Scrollen bewegt die Kamera: vom Zeichen ins V, durch den Galeriegang bis ins Himmelslicht.
// Das Licht am Ende waechst mit der Fahrt (Schein, Strahlen, Dunst), am Schluss wird alles hell.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { HeavenRaysPass } from './heaven-rays.js';

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const canvas = document.getElementById('scene');
const veil = document.querySelector('.veil');
const loader = document.querySelector('[data-loader]');
const overlays = [...document.querySelectorAll('[data-in]')].map((el) => ({
  el,
  from: Number(el.dataset.in),
  to: Number(el.dataset.out),
}));
// Schilder der Bilder in der Halle (Text neben dem Bild) mit ihrem Foto; k = Nummer des Bildes ab 0
const labels = [...document.querySelectorAll('.step-label')].map((el) => ({
  el,
  k: Number(el.dataset.step) - 1,
  w: 0,
  h: 0,
}));

const clamp = THREE.MathUtils.clamp;
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
const lerp = THREE.MathUtils.lerp;

// ---------------------------------------------------------------- Tempo
// Alle Stationen sind in Erzaehlzeit t (0..1) angegeben. PACE legt fest, wie viel Scrollweg (in Bildschirmhoehen,
// vh) bis zu welcher Erzaehlzeit vergeht: Anflug bis in den Gang knapp 2, gebogene Galerie, Schluss ins Licht.
const PACE = [
  [0, 0],
  [0.38, 198], // im Gang
  [0.8, 851], // aus der Halle zurueck im Gang, das Licht beginnt
  [1, 1077],
];
const PACE_TOTAL = PACE[PACE.length - 1][1];
const storyTime = (s) => {
  const v = clamp(s, 0, 1) * PACE_TOTAL;
  for (let i = 1; i < PACE.length; i++) {
    const [t0, v0] = PACE[i - 1];
    const [t1, v1] = PACE[i];
    if (v <= v1) return t0 + ((t1 - t0) * (v - v0)) / (v1 - v0);
  }
  return 1;
};
document.querySelector('.journey').style.height = `${PACE_TOTAL + 100}vh`;

// ---------------------------------------------------------------- Gebogene Galerie
// Zwischen from und to geht die Kamera den Steg entlang in die runde Halle, bleibt kurz vor der Mitte stehen und
// dreht sich einmal rechts herum: Bild fuer Bild gleitet die Rundung entlang vorbei, an jedem Bild dreht sich der
// Blick langsamer (dwell). Danach zeigt sie wieder zum Licht und geht weiter. Winkel in Grad im Uhrzeigersinn ab
// geradeaus (zum Licht), wie in szene.json (hall.panels[].theta).
const GALLERY = {
  from: 0.38,
  to: 0.8,
  z0: -8, // Position am Anfang (wie Station N1-gang)
  z1: -70, // Position am Ende (Beginn der Schlussstrecke)
  walkIn: 0.2, // Anteil der Zeit fuer den Weg in die Halle
  walkOut: 0.16, // Anteil fuer den Weg hinaus
  orbit: 2, // die Kamera steht 2 m vor der Hallenmitte, in Blickrichtung: so rueckt sie jedem Bild etwas naeher
  dwell: 4, // wie viel langsamer sich der Blick an einem Bild dreht
  dwellWidth: 7, // Grad
  ease: 2.5, // weicher Anfang und weiches Ende der Drehung
  easeWidth: 14, // Grad
  hfov: 60,
  portraitDrop: 0.8, // Hochformat: Blick 0,8 m unter die Bildmitte, das Bild rueckt nach oben, darunter steht der Text
};
const wrap180 = (deg) => ((((deg + 180) % 360) + 360) % 360) - 180;
const angleDist = (a, b) => Math.abs(wrap180(a - b));

// ---------------------------------------------------------------- Lichtdramaturgie
// Das Himmelslicht taucht auf, sobald man ins V fliegt, bleibt im Gang eine ruhige, klare Oeffnung
// und schwillt erst am Ende an. Werte je Paar: [im Gang, Zuwachs am Ende].
const LOOK = {
  reveal: [0.07, 0.12], // Startbild: nur das Zeichen; nach dem Titel kommt der Gang zum Vorschein, dann das Licht
  appear: [0.12, 0.31], // Licht am Ende wird sichtbar (Fortschritt von..bis)
  swell: [0.82, 0.96], // Licht schwillt an
  aura: [8, 16], // Helligkeit der Oeffnung
  heaven: [0.8, 2.5], // gebackenes Licht des Strahlers auf Waenden und Steg (Ebene b)
  spot: [200, 700], // Strahler in den Gang: nur noch fuer den Glanz auf dem Steg
  spotZ: -150, // Strahler weit hinter dem Ende: Licht faellt gleichmaessig in den Gang
  rays: [4, 8], // Strahlenkranz
  bloom: [0.25, 0.5], // Nachleuchten
  bloomThreshold: 4.5, // erst darueber leuchtet etwas nach: nur das Himmelslicht (Lichtlinien haben Staerke 4)
  bloomRadius: 0.2,
  fog: 0.0045, // Dunst am Ende
  glowHaze: 3, // wie hell Dunst und Himmel am Ende werden
  exposure: [1, 0.36, 0.32], // Belichtung: draussen, im Gang, am Ende (Blender-Renders im Gang: -1.6 Blenden)
  gloss: [1, 2.5], // Spiegelung im Gang (Steg, Galeriewand): im Gang, Zuwachs am Ende
};

// ---------------------------------------------------------------- Gebackenes Licht
// Die Beleuchtung kommt aus Cycles (3d/scripts/bake_web.py): Lichtkarte a = Himmel, Sonne, Bildlichter,
// Lichtlinien; Lichtkarte b = Strahler am Ende, mit dem Scrollen eingeblendet. Die Karten sind in 8 Bit
// verpackt (durch scale geteilt, sRGB-Kurve); die Grafikkarte entpackt sRGB, scale stellt die Helligkeit her.
// Grundfarbe schwarz: Echtzeit-Licht fuegt nur noch Glanz hinzu, kein zweites Mal diffuses Licht.
// photo { tex, gain }: Bildflaeche mit Foto (zweiter UV-Satz). Die Lichtkarte enthaelt Licht mal Grundfarbe der
// grauen Flaeche; mal gain (= 1 / Grundfarbe) und mal Foto steht das Foto im selben gebackenen Licht.
function bakedMaterial(texA, scaleA, layerB, roughness, heavenGain, spotGloss, photo) {
  const m = new THREE.MeshStandardMaterial({
    color: 0x000000,
    metalness: 0,
    roughness,
    emissive: 0xffffff,
    emissiveIntensity: scaleA,
    emissiveMap: texA,
    map: photo ? photo.tex : null,
  });
  m.onBeforeCompile = (shader) => {
    if (layerB) {
      shader.uniforms.heavenMap = { value: layerB.tex };
      shader.uniforms.heavenScale = { value: layerB.scale };
      shader.uniforms.heavenGain = heavenGain;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D heavenMap;\nuniform float heavenScale;\nuniform float heavenGain;')
        .replace(
          '#include <emissivemap_fragment>',
          '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += texture2D( heavenMap, vEmissiveMapUv ).rgb * heavenScale * heavenGain;',
        );
    }
    if (photo) {
      // nach beiden Lichtkarten (a und b), vor der Lichtberechnung
      shader.uniforms.photoGain = photo.gain;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float photoGain;')
        .replace(
          '#include <lights_physical_fragment>',
          '\ttotalEmissiveRadiance *= texture2D( map, vMapUv ).rgb * photoGain;\n#include <lights_physical_fragment>',
        );
    }
    if (!spotGloss) ignoreDirectLight(shader);
  };
  m.customProgramCacheKey = () => `gebacken-${layerB ? 'b' : 'a'}-${spotGloss ? 'glanz' : 'ohne'}${photo ? '-foto' : ''}`;
  return m;
}

// Der Strahler am Ende ist nur fuer den Glanz im Gang da. Ohne Schatten schiene er durch die Blaetter auch
// auf Boden und Aussenhaut: diese Flaechen nehmen deshalb kein direktes Licht an (nur Lichtkarte und Umgebung).
function ignoreDirectLight(shader) {
  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <lights_fragment_end>',
    '#include <lights_fragment_end>\n\treflectedLight.directDiffuse = vec3( 0.0 );\n\treflectedLight.directSpecular = vec3( 0.0 );',
  );
}

function auraTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(256, 256, 0, 256, 256, 256);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,255,255,0.85)');
  grad.addColorStop(0.6, 'rgba(255,255,255,0.25)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 512, 512);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

async function start() {
  const data = await (await fetch('assets/szene.json')).json();

  // -------------------------------------------------------------- Renderer und Szene
  // Kantenglaettung passiert im Zwischenspeicher der Nachbearbeitung (siehe composer), nicht im Canvas
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.toneMapping = THREE.AgXToneMapping; // wie in den Blender-Renders

  const scene = new THREE.Scene();
  const sky = new THREE.Color(data.colors.sky);
  const heaven = new THREE.Color(data.colors.heaven);
  scene.background = sky.clone();
  scene.fog = new THREE.FogExp2(heaven.clone(), 0);

  // Himmelslicht am Ende: weich auslaufender Schein, Strahler in den Gang, Dunst
  const auraMat = new THREE.MeshBasicMaterial({
    map: auraTexture(),
    color: 0x000000,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  // Flach und tief: der hellste Teil liegt hinter dem Steg und fuellt die Oeffnung,
  // nach oben laeuft der Schein aus, statt das ganze V wie eine Wolke zu fuellen.
  const aura = new THREE.Mesh(new THREE.PlaneGeometry(110, 40), auraMat);
  aura.position.set(0, data.walkHeight + 2, data.lightWall[2]);
  scene.add(aura);

  const endLight = new THREE.SpotLight(heaven, 0, 220, 0.6, 1, 1.2);
  endLight.position.set(0, data.lightSpot[1], LOOK.spotZ);
  endLight.target.position.set(0, data.walkHeight, -40);
  scene.add(endLight, endLight.target);
  const rayCenter = aura.position.clone();

  // Szene und Lichtkarten parallel laden
  const texLoader = new THREE.TextureLoader();
  const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy()); // scharf auch im flachen Blick
  const loadTex = (url) =>
    texLoader.loadAsync(url).then((tex) => {
      tex.flipY = false; // UVs aus glTF
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = anisotropy;
      return tex;
    });
  const files = Object.values(data.baked).flatMap((b) => [b.a?.file, b.b?.file]).filter(Boolean);
  const [gltf, ...texList] = await Promise.all([new GLTFLoader().loadAsync('assets/szene.glb'), ...files.map(loadTex)]);
  const textures = Object.fromEntries(files.map((f, i) => [f, texList[i]]));

  const heavenGain = { value: 0 };
  const bakedMats = {};
  const inCorridor = new Set(['gang', 'halle', 'steg']); // nur hier glaenzt der Strahler
  for (const [name, b] of Object.entries(data.baked)) {
    if (b.color) {
      // Der ferne Boden ist gleichmaessig hell: feste Farbe, aber derselbe Glanz wie der gebackene Boden
      const far = new THREE.MeshStandardMaterial({
        color: 0x000000,
        roughness: data.baked.boden?.rough ?? 0.25,
        emissive: new THREE.Color().setRGB(...b.color, THREE.LinearSRGBColorSpace),
      });
      far.onBeforeCompile = ignoreDirectLight;
      bakedMats[name] = far;
      continue;
    }
    bakedMats[name] = bakedMaterial(
      textures[b.a.file],
      b.a.scale,
      b.b && { tex: textures[b.b.file], scale: b.b.scale },
      b.rough,
      heavenGain,
      inCorridor.has(name),
    );
  }
  const panels = []; // Bildtafeln der Halle: eigenes Material im Modell
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    if (o.material?.name?.startsWith('Bildflaeche')) panels.push(o);
    for (let n = o; n; n = n.parent) {
      if (bakedMats[n.name]) {
        o.material = bakedMats[n.name];
        break;
      }
    }
  });

  // -------------------------------------------------------------- Fotos in der Halle
  // Jede gebogene Bildtafel zeigt ihr Foto (aus ihrem Schild, data-photo) im gebackenen Licht der Halle: oben unter
  // dem Bildlicht heller, unten weicher. Die Grundfarbe der grauen Tafel beim Backen ist 0.75 (szene.py,
  // "Bildflaeche"). Die Fotos laden erst nach dem Startbild; bis dahin bleibt die Tafel grau.
  const hall = data.hall;
  const hallCenter = v3(hall.center); // Mitte der Halle auf Steghoehe
  const yawOf = (v) => (THREE.MathUtils.radToDeg(Math.atan2(v.x - hallCenter.x, -(v.z - hallCenter.z))) + 360) % 360;
  const photoGain = { value: 1 / 0.75 };
  const photoMats = [];
  const blank = new THREE.DataTexture(new Uint8Array([225, 225, 223, 255]), 1, 1);
  blank.colorSpace = THREE.SRGBColorSpace;
  blank.channel = 1;
  blank.needsUpdate = true;
  const hb = data.baked.halle;
  const photoMat = (k) => {
    photoMats[k] ??= bakedMaterial(
      textures[hb.a.file],
      hb.a.scale,
      hb.b && { tex: textures[hb.b.file], scale: hb.b.scale },
      Math.max(hb.rough, 0.6), // Fotoabzug: matt
      heavenGain,
      true,
      { tex: blank, gain: photoGain },
    );
    return photoMats[k];
  };
  // Die Vorderseiten der Tafeln (zur Hallenmitte) bekommen je Bild eigene Foto-UVs und ein eigenes Material:
  // u laeuft mit dem Winkel um die Halle (im Uhrzeigersinn = fuer den Betrachter nach rechts), v mit der Hoehe.
  // Kanten und Rueckseite behalten das gebackene Grau.
  function setupPanels(mesh) {
    const geo = mesh.geometry;
    const pos = geo.getAttribute('position');
    const nor = geo.getAttribute('normal');
    const index = geo.index ? geo.index.array : Array.from({ length: pos.count }, (_, i) => i);
    mesh.updateWorldMatrix(true, false);
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
    const world = (i, v) => v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    const p = new THREE.Vector3();
    const c = new THREE.Vector3();
    const n = new THREE.Vector3();
    const radial = new THREE.Vector3();
    const front = hall.panels.map(() => []);
    const rest = [];
    for (let t = 0; t < index.length; t += 3) {
      const tri = [index[t], index[t + 1], index[t + 2]];
      c.set(0, 0, 0);
      for (const i of tri) c.add(world(i, p));
      c.divideScalar(3);
      n.fromBufferAttribute(nor, tri[0]).applyMatrix3(normalMatrix).normalize();
      radial.set(c.x - hallCenter.x, 0, c.z - hallCenter.z).normalize();
      const yaw = yawOf(c);
      let k = -1;
      let best = hall.panel.half + 2;
      hall.panels.forEach((panel, j) => {
        const d = angleDist(yaw, panel.theta);
        if (d < best) {
          best = d;
          k = j;
        }
      });
      if (k >= 0 && n.dot(radial) < -0.9) front[k].push(...tri);
      else rest.push(...tri);
    }
    const uv1 = new Float32Array(pos.count * 2);
    const { half, bottom, top } = hall.panel;
    front.forEach((list, k) => {
      for (const i of list) {
        world(i, p);
        uv1[i * 2] = (wrap180(yawOf(p) - hall.panels[k].theta) + half) / (2 * half);
        uv1[i * 2 + 1] = (p.y - bottom) / (top - bottom);
      }
    });
    geo.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2));
    geo.setIndex([...front.flat(), ...rest]);
    geo.clearGroups();
    const mats = [];
    let start = 0;
    front.forEach((list, k) => {
      if (!list.length) return;
      geo.addGroup(start, list.length, mats.length);
      mats.push(photoMat(k));
      start += list.length;
    });
    geo.addGroup(start, rest.length, mats.length);
    mats.push(mesh.material);
    mesh.material = mats;
  }
  panels.forEach(setupPanels);
  scene.add(gltf.scene);

  // -------------------------------------------------------------- Kamera und Fahrt
  // Nahgrenze 0,5 m (die Kamera kommt nie naeher an eine Flaeche): genauere Tiefe fuer dicht liegende Flaechen
  const camera = new THREE.PerspectiveCamera(40, 1, 0.5, 3000);
  const cams = data.cameras;
  const hero = document.querySelector('.station--hero');
  const hint = document.querySelector('.scroll-hint');
  const LOGO = { halfWidth: 40.1, bottom: 0, top: 36.1 }; // das Zeichen von vorn, Vorderkante bei z = 0

  // Kamera bei pos so ausrichten, dass das Zeichen das Band zwischen top und bottom (Anteile der
  // Bildhoehe von oben) genau fuellt. Waere es dann breiter als maxWidth, wird es kleiner und mittig ins Band gesetzt.
  function frameLogo(pos, top, bottom, maxWidth, aspect) {
    const d = pos[2];
    const aTop = Math.atan((LOGO.top - pos[1]) / d);
    const aBot = Math.atan((LOGO.bottom - pos[1]) / d);
    const yTop = 1 - 2 * top;
    const yBot = 1 - 2 * bottom;
    let lo = 1e-3;
    let hi = 10; // tan(halbes senkrechtes Sichtfeld)
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (Math.atan(yTop * mid) - Math.atan(yBot * mid) > aTop - aBot) hi = mid;
      else lo = mid;
    }
    let tanV = (lo + hi) / 2;
    let pitch = aTop - Math.atan(yTop * tanV);
    const tanFitWidth = LOGO.halfWidth / d / (maxWidth * aspect);
    if (tanFitWidth > tanV) {
      tanV = tanFitWidth;
      pitch = (aTop + aBot) / 2 - Math.atan(((yTop + yBot) / 2) * tanV);
    }
    const hfov = THREE.MathUtils.radToDeg(2 * Math.atan(tanV * aspect));
    return { pos, look: [0, pos[1] + d * Math.tan(pitch), 0], hfov };
  }

  // Stationen der Fahrt. Die ersten beiden richten sich nach dem Bildschirm: das Zeichen steht
  // unter der Ueberschrift und ueber dem Scroll-Hinweis, auf dem Handy so breit wie moeglich.
  // Im Hochformat blickt die Kamera im Gang etwas hoeher: mehr Licht und Strahlen, weniger Boden.
  let KEYS = [];
  let posCurve;
  let lookCurve;
  let vmax = 72;
  let portrait = 0; // 0 = Querformat, 1 = Hochformat
  function buildPath() {
    const aspect = camera.aspect;
    portrait = smoothstep(1.2, 0.6, aspect);
    const textBottom = hero.getBoundingClientRect().bottom / innerHeight;
    const hintTop = getComputedStyle(hint).display === 'none' ? 1 : hint.getBoundingClientRect().top / innerHeight;
    const bottom = Math.min(hintTop - 0.03, 0.94); // ueber dem Scroll-Hinweis
    const top = Math.min(textBottom + 0.05, bottom - 0.3);
    const up = 1.6 * portrait;
    vmax = lerp(72, 78, portrait);
    KEYS = [
      { t: 0.0, ...frameLogo([0, 10.5, 205], top, bottom, 0.84, aspect) },
      { t: 0.06, ...frameLogo([0, 10, 165], 0.22, 0.86, lerp(0.8, 1, portrait), aspect) },
      { t: 0.17, pos: cams['A2-anflug'].position, look: [0, 12.5 + up, -40], hfov: 62 },
      { t: 0.25, pos: [0, 9.4, 15], look: [0, 9.6 + up, -40], hfov: 66 },
      { t: 0.31, pos: [0, 8.7, 2], look: [0, 9.8 + up, -60], hfov: 70 },
      { t: GALLERY.from, pos: [0, data.eyeHeight, GALLERY.z0], look: [0, 10.2 + up, -70], hfov: 74 },
      { t: GALLERY.to, pos: [0, data.eyeHeight, GALLERY.z1], look: [0, 11.7 + up * 2, -200], hfov: 74 },
      { t: 0.92, pos: cams['E2-licht'].position, look: [0, 10.7 + up * 2, -200], hfov: 74 },
      { t: 1.0, pos: [0, 8.7, -114], look: [0, 10, -200], hfov: 80 },
    ];
    posCurve = new THREE.CatmullRomCurve3(KEYS.map((k) => v3(k.pos)), false, 'centripetal');
    lookCurve = new THREE.CatmullRomCurve3(KEYS.map((k) => v3(k.look)), false, 'centripetal');
    // Blickrichtung geradeaus am Anfang und Ende des Galeriegangs (wie die Stationen dort)
    const dirOf = (k) => v3(k.look).sub(v3(k.pos)).normalize();
    galleryFwd[0] = dirOf(KEYS.find((k) => k.t === GALLERY.from));
    galleryFwd[1] = dirOf(KEYS.find((k) => k.t === GALLERY.to));
  }

  // Gebogene Galerie: Erzaehlzeit -> Weg hinein, eine Drehung, Weg hinaus. Die Drehung laeuft ueber eine Tabelle:
  // an jedem Bild und am Anfang/Ende vergeht mehr Zeit pro Grad, der Blick wird dort langsamer.
  const galleryFwd = [new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 0, -1)];
  const panelHeight = (hall.panel.bottom + hall.panel.top) / 2;
  const standZ = hallCenter.z - GALLERY.orbit; // hier beginnt und endet die Drehung (vor der Mitte, Blick zum Licht)
  const turn = (() => {
    const step = 0.25;
    const as = [];
    const ts = [];
    let acc = 0;
    for (let a = 0; a <= 360 + 1e-6; a += step) {
      as.push(a);
      ts.push(acc);
      let w = 1 + GALLERY.ease * (Math.exp(-((a / GALLERY.easeWidth) ** 2)) + Math.exp(-(((a - 360) / GALLERY.easeWidth) ** 2)));
      for (const p of hall.panels) w += GALLERY.dwell * Math.exp(-(((a - p.theta) / GALLERY.dwellWidth) ** 2));
      acc += w * step;
    }
    return { as, ts: ts.map((v) => v / acc) };
  })();
  function turnAngle(s) {
    const { as, ts } = turn;
    let lo = 0;
    let hi = ts.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (ts[mid] <= s) lo = mid;
      else hi = mid;
    }
    const f = clamp((s - ts[lo]) / Math.max(ts[hi] - ts[lo], 1e-9), 0, 1);
    return lerp(as[lo], as[hi], f);
  }
  // Erzaehlzeit, zu der der Blick auf Bild k ruht (fuer Pruefbilder: wv.at(wv.panelTime(0)))
  function panelTime(k) {
    const { as, ts } = turn;
    const i = Math.round((hall.panels[k].theta / 360) * (as.length - 1));
    const u = GALLERY.walkIn + ts[i] * (1 - GALLERY.walkIn - GALLERY.walkOut);
    return GALLERY.from + u * (GALLERY.to - GALLERY.from);
  }
  const fwd = new THREE.Vector3();
  const lookAt = new THREE.Vector3();
  const yawDir = new THREE.Vector3();
  const hallDir = new THREE.Vector3();
  const focus = { yaw: null }; // Blickrichtung in der Halle (Grad) oder null (fuer die Schilder)
  // Blick aus der Drehposition zur Wand in Richtung yaw, auf Bildhoehe (im Hochformat etwas tiefer)
  function hallLook(yaw) {
    const r = THREE.MathUtils.degToRad(yaw);
    const d = hall.radius - GALLERY.orbit;
    const y = panelHeight - GALLERY.portraitDrop * portrait - data.eyeHeight;
    return hallDir.set(Math.sin(r) * d, y, -Math.cos(r) * d).normalize();
  }
  function galleryCamera(t) {
    const u = (t - GALLERY.from) / (GALLERY.to - GALLERY.from);
    const a = GALLERY.walkIn;
    const b = 1 - GALLERY.walkOut;
    if (u < a) {
      // hinein: bremst bis zum Stehen vor der Hallenmitte, der Blick senkt sich auf Bildhoehe
      const s = u / a;
      camera.position.set(0, data.eyeHeight, lerp(GALLERY.z0, standZ, 1 - (1 - s) * (1 - s)));
      fwd.copy(galleryFwd[0]).lerp(hallLook(0), smoothstep(0.5, 1, s)).normalize();
      applyFov(lerp(74, GALLERY.hfov, smoothstep(0.5, 1, s)));
    } else if (u <= b) {
      // einmal herum: die Kamera kreist dabei eng um die Mitte und rueckt so jedem Bild naeher
      const yaw = turnAngle((u - a) / (b - a));
      const r = THREE.MathUtils.degToRad(yaw);
      yawDir.set(Math.sin(r), 0, -Math.cos(r));
      camera.position.set(hallCenter.x + yawDir.x * GALLERY.orbit, data.eyeHeight, hallCenter.z + yawDir.z * GALLERY.orbit);
      fwd.copy(hallLook(yaw));
      applyFov(GALLERY.hfov);
      focus.yaw = yaw;
    } else {
      // hinaus: faehrt langsam an und blickt wieder zum Licht
      const s = (u - b) / (1 - b);
      camera.position.set(0, data.eyeHeight, lerp(standZ, GALLERY.z1, s * s));
      fwd.copy(hallLook(0)).lerp(galleryFwd[1], smoothstep(0, 0.5, s)).normalize();
      applyFov(lerp(GALLERY.hfov, 74, smoothstep(0, 0.5, s)));
    }
    camera.lookAt(lookAt.copy(camera.position).add(fwd));
  }

  function applyFov(hfov) {
    let v = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(hfov) / 2) / camera.aspect);
    v = Math.min(v, THREE.MathUtils.degToRad(vmax)); // Hochformat: nicht verzerren, lieber seitlich beschneiden
    camera.fov = THREE.MathUtils.radToDeg(v);
    camera.updateProjectionMatrix();
  }

  function placeCamera(t) {
    let i = KEYS.length - 2;
    for (let j = 0; j < KEYS.length - 1; j++) {
      if (t <= KEYS[j + 1].t) {
        i = j;
        break;
      }
    }
    const a = KEYS[i];
    const b = KEYS[i + 1];
    const u = clamp((t - a.t) / (b.t - a.t), 0, 1);
    const p = (i + u) / (KEYS.length - 1);
    if (t > GALLERY.from && t < GALLERY.to) {
      galleryCamera(t);
      return;
    }
    camera.position.copy(posCurve.getPoint(p));
    camera.lookAt(lookCurve.getPoint(p));
    applyFov(THREE.MathUtils.lerp(a.hfov, b.hfov, u * u * (3 - 2 * u)));
  }

  // -------------------------------------------------------------- Nachbearbeitung
  const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType }));
  composer.setPixelRatio(renderer.getPixelRatio());
  composer.addPass(new RenderPass(scene, camera));
  const rays = new HeavenRaysPass(scene, camera, aura);
  composer.addPass(rays);
  // Hohe Schwelle: nur das Himmelslicht leuchtet nach, Waende und Lichtlinien bleiben klar
  const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), LOOK.bloom[0], LOOK.bloomRadius, LOOK.bloomThreshold);
  composer.addPass(bloom);
  // Am Schluss ein feines Rauschen unter der Wahrnehmungsschwelle: keine Farbstufen in weichen Verlaeufen
  const output = new OutputPass();
  output.material.fragmentShader = output.material.fragmentShader.replace(
    /}\s*$/,
    '\tgl_FragColor.rgb += ( fract( sin( dot( gl_FragCoord.xy, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ) - 0.5 ) / 255.0;\n}',
  );
  output.material.needsUpdate = true;
  composer.addPass(output);
  // Kantenglaettung (MSAA) nur im Zwischenspeicher, in den die Szene gezeichnet wird: das ist der readBuffer,
  // weil pro Bild genau zweimal getauscht wird (Strahlen, Ausgabe). 2-fach: auf der Laptop-Grafik kostet
  // 4-fach rund 6 ms, 2-fach rund 1 ms, sichtbar ist kaum ein Unterschied.
  if (renderer.extensions.has('EXT_color_buffer_float')) composer.readBuffer.samples = 2;

  // -------------------------------------------------------------- Zustand je Fortschritt
  const tmp = new THREE.Vector3();
  const tmpColor = new THREE.Color();
  let gapMesh = null; // Maske fuer das Startbild, entsteht nach den Spiegelungen (siehe unten)
  // view: feste Kamera {position, target, hfov} statt der Fahrt (zum Vergleich mit den Blender-Renders)
  function update(t, view) {
    focus.yaw = null;
    if (view) {
      camera.position.copy(v3(view.position));
      camera.lookAt(v3(view.target));
      applyFov(view.hfov);
    } else {
      placeCamera(t);
    }

    const appear = smoothstep(LOOK.appear[0], LOOK.appear[1], t);
    const swell = smoothstep(LOOK.swell[0], LOOK.swell[1], t);
    const inside = smoothstep(0.22, 0.36, t);
    if (gapMesh) {
      gapMesh.material.opacity = 1 - smoothstep(LOOK.reveal[0], LOOK.reveal[1], t);
      gapMesh.visible = gapMesh.material.opacity > 0.001;
    }
    auraMat.color.copy(heaven).multiplyScalar(LOOK.aura[0] * appear + LOOK.aura[1] * swell);
    endLight.intensity = LOOK.spot[0] * appear + LOOK.spot[1] * swell;
    endLight.position.z = LOOK.spotZ;
    heavenGain.value = LOOK.heaven[0] * appear + LOOK.heaven[1] * swell;
    for (const m of glossInside) m.envMapIntensity = LOOK.gloss[0] + LOOK.gloss[1] * swell;
    bloom.strength = LOOK.bloom[0] + LOOK.bloom[1] * swell;
    bloom.threshold = LOOK.bloomThreshold;
    bloom.radius = LOOK.bloomRadius;
    // Am Ende gehen Dunst und Himmel mit ins Licht ueber (Werte ueber 1: leuchtend statt grau)
    scene.fog.density = LOOK.fog * swell;
    scene.fog.color.copy(heaven).multiplyScalar(1 + LOOK.glowHaze * swell);
    scene.background.copy(sky).lerp(tmpColor.copy(heaven).multiplyScalar(LOOK.glowHaze), swell * swell);
    renderer.toneMappingExposure =
      lerp(LOOK.exposure[0], LOOK.exposure[1], inside) + (LOOK.exposure[2] - LOOK.exposure[1]) * swell;

    camera.updateMatrixWorld();
    tmp.copy(rayCenter).project(camera);
    const visible = tmp.z < 1 && Math.abs(tmp.x) < 1.6 && Math.abs(tmp.y) < 1.6;
    rays.lightPos.set((tmp.x + 1) / 2, (tmp.y + 1) / 2);
    rays.strength = visible ? LOOK.rays[0] * appear + LOOK.rays[1] * swell : 0;

    const end = smoothstep(0.93, 0.995, t);
    veil.style.opacity = end.toFixed(3);
    document.body.classList.toggle('is-bright', end > 0.5);

    for (const o of overlays) {
      const a = smoothstep(o.from, o.from + 0.025, t) * (1 - smoothstep(o.to - 0.025, o.to, t));
      o.el.style.opacity = a.toFixed(3);
      o.el.style.transform = reduceMotion.matches ? '' : `translateY(${((1 - a) * 14).toFixed(1)}px)`;
      o.el.classList.toggle('is-on', a > 0.5);
    }
    placeLabels();
  }

  // -------------------------------------------------------------- Schilder an den Bildern
  // Ruht der Blick auf einem Bild, blendet sein Text daneben ein wie ein Schild im Museum: rechts neben dem Bild auf
  // der Wand, wenn dort Platz ist, sonst darunter; reicht auch das nicht (flaches Fenster), liegt es mit hellem Grund
  // ueber dem unteren Bildrand. Die Lage folgt dem Bild, waehrend es vorbeigleitet.
  const LABEL_FADE = [14, 6]; // Grad zwischen Blick und Bild: ab 14 blendet der Text ein, ab 6 ist er ganz da
  const corner = new THREE.Vector3();
  const labelEdge = () => clamp(innerWidth * 0.025, 16, 40); // Abstand zum Bildrand
  const labelGap = () => clamp(innerWidth * 0.02, 16, 40); // Abstand zum Bild
  // Art und Breite je Schild einmal pro Fenstergroesse festlegen, an der Stelle, an der der Blick auf dem Bild
  // ruht: So bricht der Text beim Vorbeigleiten nicht neu um. Daneben (auf der Wand), wenn dort mindestens
  // 14rem Platz sind; sonst darunter als helles Schild, weil der Text dort ueber Lichtlinie und Steg laeuft.
  function layoutLabels() {
    const minSide = 14 * parseFloat(getComputedStyle(document.documentElement).fontSize);
    for (const l of labels) {
      l.el.style.width = '';
      if (!hall.panels[l.k]) continue;
      placeCamera(panelTime(l.k));
      camera.updateMatrixWorld();
      const r = panelRect(hall.panels[l.k]);
      const room = innerWidth - r.right - labelGap() - labelEdge();
      l.side = room >= minSide;
      if (l.side && room < l.el.offsetWidth) l.el.style.width = `${Math.floor(room)}px`;
      l.el.classList.toggle('is-card', !l.side);
      l.w = l.el.offsetWidth;
      l.h = l.el.offsetHeight;
    }
  }
  // Bildschirm-Rechteck einer gebogenen Tafel: Ecken und Mitte oben und unten
  function panelRect(panel) {
    const { radius, half, bottom, top } = hall.panel;
    const r = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
    for (const da of [-half, 0, half]) {
      const ang = THREE.MathUtils.degToRad(panel.theta + da);
      for (const y of [bottom, top]) {
        corner.set(hallCenter.x + Math.sin(ang) * radius, y, hallCenter.z - Math.cos(ang) * radius).project(camera);
        const sx = ((corner.x + 1) / 2) * innerWidth;
        const sy = ((1 - corner.y) / 2) * innerHeight;
        r.left = Math.min(r.left, sx);
        r.right = Math.max(r.right, sx);
        r.top = Math.min(r.top, sy);
        r.bottom = Math.max(r.bottom, sy);
      }
    }
    return r;
  }
  function placeLabels() {
    const edge = labelEdge();
    const gap = labelGap();
    for (const l of labels) {
      const panel = hall.panels[l.k];
      const a = focus.yaw === null || !panel ? 0 : smoothstep(LABEL_FADE[0], LABEL_FADE[1], angleDist(focus.yaw, panel.theta));
      l.el.style.opacity = a.toFixed(3);
      l.el.classList.toggle('is-on', a > 0.5);
      if (a <= 0) continue;
      const r = panelRect(panel);
      let x;
      let y;
      if (l.side) {
        x = r.right + gap; // haengt am Bild, auch wenn es noch halb ausserhalb des Bildschirms ist
        y = clamp((r.top + r.bottom) / 2 - l.h / 2, edge, innerHeight - edge - l.h);
      } else {
        x = clamp((r.left + r.right) / 2 - l.w / 2, edge, innerWidth - edge - l.w);
        y = Math.min(r.bottom + gap, innerHeight - edge - l.h); // reicht der Platz nicht, ueber dem Bildrand
      }
      const lift = reduceMotion.matches ? 0 : (1 - a) * 12;
      l.el.style.transform = `translate3d(${x.toFixed(1)}px, ${(y + lift).toFixed(1)}px, 0)`;
    }
  }

  // -------------------------------------------------------------- Spiegelungen
  // Die Szene wird einmal rundum aufgenommen und weichgezeichnet (PMREM): im Gang mit der hellen Oeffnung,
  // vor dem Zeichen mit Himmel, Boden und Blaettern. Darin glaenzen Steg, Waende und Boden wie in Blender
  // (gebacken wird nur das diffuse Licht, Glanz haengt vom Blickwinkel ab).
  const glossInside = [bakedMats.steg, bakedMats.gang, bakedMats.halle, ...photoMats].filter(Boolean);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const capture = (t, position) => {
    update(t, data.cameras['A1-zeichen']); // nur der Lichtzustand zaehlt, die Fahrt ist noch nicht aufgebaut
    return pmrem.fromScene(scene, 0, 0.1, 1000, { size: 256, position }).texture;
  };
  const envInside = capture(0.5, new THREE.Vector3(0, data.eyeHeight, -50));
  const envOutside = capture(0, new THREE.Vector3(0, 12, 80));
  pmrem.dispose();
  for (const m of [...Object.values(bakedMats), ...photoMats].filter(Boolean)) {
    m.envMap = glossInside.includes(m) ? envInside : envOutside;
    m.needsUpdate = true;
  }

  // -------------------------------------------------------------- Startbild ohne Gang
  // Im Startbild steht nur das Zeichen. Dicht hinter der Vorderkante fuellt eine Maske die Luecke zwischen den
  // Blaettern (Umriss aus dem Logo, siehe export_web.front_gap) und zeigt, was ohne Gang dahinter laege: Der
  // Blickstrahl wird bis zum Boden verlaengert; trifft er ihn, wird genau wie der echte Boden schattiert (gleiches
  // Grundlicht, gleiche Spiegelung), sonst steht dort die Himmelsfarbe. So laeuft der Horizont nahtlos durch.
  // Beim Anflug blendet die Maske aus: aus dem flachen Zeichen wird ein Raum. Den Hohlraum unter dem Steg schliesst
  // eine weisse Platte im Modell, buendig mit den Blaettern (die Maske liegt deshalb knapp vor der Vorderkante).
  const makeGapMesh = (rows) => {
    const { depth } = data.frontGap;
    const pos = [];
    const idx = [];
    rows.forEach(([y, xl, xr], i) => {
      pos.push(xl, y, depth, xr, y, depth);
      if (i > 0) {
        const a = (i - 1) * 2;
        idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
      }
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);

    const ground = new THREE.Box3();
    for (const name of ['boden', 'boden-fern']) {
      const o = gltf.scene.getObjectByName(name);
      if (o) ground.expandByObject(o);
    }
    const far = bakedMats['boden-fern'];
    const mat = new THREE.MeshStandardMaterial({
      color: 0x000000,
      roughness: far.roughness,
      emissive: far.emissive.clone(),
      envMap: envOutside,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.skyColor = { value: scene.background }; // dieselbe Farbe wie der Hintergrund, auch spaeter
      shader.uniforms.groundMin = { value: new THREE.Vector2(ground.min.x, ground.min.z) };
      shader.uniforms.groundMax = { value: new THREE.Vector2(ground.max.x, ground.max.z) };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vGapWorld;')
        .replace('#include <project_vertex>', '#include <project_vertex>\n\tvGapWorld = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vGapWorld;\nuniform vec3 skyColor;\nuniform vec2 groundMin;\nuniform vec2 groundMax;')
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
	vec3 gapDir = normalize( vGapWorld - cameraPosition );
	float gapT = gapDir.y < -1e-5 ? - cameraPosition.y / gapDir.y : -1.0;
	vec2 gapHit = cameraPosition.xz + gapDir.xz * gapT;
	if ( gapT <= 0.0 || any( lessThan( gapHit, groundMin ) ) || any( greaterThan( gapHit, groundMax ) ) ) {
		gl_FragColor = vec4( skyColor, opacity );
		return;
	}
	normal = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz ); // wie der Boden: nach oben`,
        );
      ignoreDirectLight(shader); // wie der echte Boden: kein Glanz vom Strahler
    };
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 1; // nach dem Gang zeichnen, damit die Maske ihn beim Ausblenden ueberdeckt
    scene.add(mesh);
    return mesh;
  };
  gapMesh = makeGapMesh(data.frontGap.rows);

  // -------------------------------------------------------------- Scrollen und Zeichnen (nur bei Bewegung)
  let target = 0;
  let shown = 0;
  let raf = 0;
  let last = 0;

  function readScroll() {
    const max = document.documentElement.scrollHeight - innerHeight;
    target = max > 0 ? clamp(scrollY / max, 0, 1) : 0;
  }

  function frame(now) {
    raf = 0;
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    const k = reduceMotion.matches ? 1 : 1 - Math.exp(-dt * 5);
    shown += (target - shown) * k;
    if (Math.abs(target - shown) < 0.00005) shown = target;
    update(storyTime(shown));
    composer.render();
    if (shown !== target) raf = requestAnimationFrame(frame);
  }

  function wake() {
    if (!raf) {
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }
  }

  function resize() {
    const w = innerWidth;
    const h = innerHeight;
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    camera.aspect = w / h;
    buildPath();
    layoutLabels();
    update(storyTime(shown));
    composer.render();
  }

  addEventListener('scroll', () => {
    readScroll();
    wake();
  }, { passive: true });
  addEventListener('resize', resize);
  document.fonts?.ready.then(resize); // die Ueberschrift ist erst mit geladener Schrift endgueltig hoch

  readScroll();
  shown = target;
  resize();
  loader.classList.add('is-done');

  // Fotos der Halle nach dem Startbild laden (gebraucht erst im Gang); steht die Seite still, neu zeichnen
  for (const l of labels) {
    const mat = photoMats[l.k];
    if (!mat || !l.el.dataset.photo) continue;
    texLoader.loadAsync(l.el.dataset.photo).then((tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.channel = 1; // Foto-UVs der Tafel
      tex.anisotropy = anisotropy;
      mat.map = tex;
      if (!raf) composer.render();
    });
  }

  // Feinschliff: mit ?dev laesst sich jede Stelle der Fahrt direkt ansteuern und als Kontaktbogen speichern
  if (new URLSearchParams(location.search).has('dev')) {
    const { install } = await import('./dev.js');
    install({
      update,
      render: () => composer.render(),
      restore: () => {
        update(storyTime(shown));
        composer.render();
      },
      renderer,
      veil,
      look: LOOK,
      rays,
      bloom,
      endLight,
      aura,
      scene,
      heavenGain,
      hall,
      cams: data.cameras,
      composer,
      camera,
      gltf,
      gapMesh,
      panelTime,
      photoGain,
      photoMats,
    });
  }
}

// Kontakt: E-Mail-Adresse kopieren
document.querySelector('[data-copy]')?.addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  try {
    await navigator.clipboard.writeText(btn.dataset.copy);
    btn.textContent = 'Copied';
  } catch {
    btn.textContent = 'Select it above';
  }
  setTimeout(() => {
    btn.textContent = 'Copy';
  }, 1800);
});

start().catch((err) => {
  console.error(err);
  loader.querySelector('span').textContent = 'The 3D scene could not be shown in this browser.';
  document.body.classList.add('no-webgl');
});
