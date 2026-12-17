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
// Schilder der Nischen (Text neben der Nische) mit ihrem Foto; k = Nummer der Nische ab 0
const labels = [...document.querySelectorAll('.niche-label')].map((el) => ({
  el,
  k: Number(el.dataset.niche) - 1,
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

// Glatte Kurve durch Stuetzpunkte (monotone kubische Hermite-Interpolation nach Fritsch und Carlson): geht durch
// jeden Punkt, hat ueberall eine stetige Steigung und schwingt nicht ueber. flat: true = an beiden Enden waagerecht
// auslaufen, 'end' = nur am letzten Punkt.
function monotoneCubic(xs, ys, flat = false) {
  const n = xs.length;
  const h = [];
  const d = [];
  for (let i = 0; i < n - 1; i++) {
    h.push(xs[i + 1] - xs[i]);
    d.push((ys[i + 1] - ys[i]) / h[i]);
  }
  const m = new Array(n);
  m[0] = flat === true ? 0 : d[0];
  m[n - 1] = flat ? 0 : d[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) m[i] = 0;
    else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
    }
  }
  return (x) => {
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const s = clamp((x - xs[i]) / h[i], 0, 1);
    const s2 = s * s;
    const s3 = s2 * s;
    return (
      (2 * s3 - 3 * s2 + 1) * ys[i] + (s3 - 2 * s2 + s) * h[i] * m[i] + (-2 * s3 + 3 * s2) * ys[i + 1] + (s3 - s2) * h[i] * m[i + 1]
    );
  };
}

// ---------------------------------------------------------------- Tempo
// Alle Stationen sind in Erzaehlzeit t (0..1) angegeben. PACE legt fest, wie viel Scrollweg (in Bildschirmhoehen,
// vh) bis zu welcher Erzaehlzeit vergeht: Anflug bis in den Gang gut 1, Galeriegang mit sechs Nischen, Schluss ins Licht.
// Im Anflug (bis 0.38) ist t nicht linear im Scrollweg: Wie schnell die Kamera dort fliegt, steht in buildApproach.
const PACE = [
  [0, 0],
  [0.38, 135], // im Gang (Anflug vorher 198)
  [0.8, 788], // nach der letzten der sieben Nischen, das Licht beginnt
  [1, 1014],
];
const PACE_TOTAL = PACE[PACE.length - 1][1];
let approachTime = null; // Scrollweg (vh) im Anflug -> Erzaehlzeit, gesetzt von buildApproach
const storyTime = (s) => {
  const v = clamp(s, 0, 1) * PACE_TOTAL;
  if (approachTime && v <= PACE[1][1]) return approachTime(v);
  for (let i = 1; i < PACE.length; i++) {
    const [t0, v0] = PACE[i - 1];
    const [t1, v1] = PACE[i];
    if (v <= v1) return t0 + ((t1 - t0) * (v - v0)) / (v1 - v0);
  }
  return 1;
};
document.querySelector('.journey').style.height = `${PACE_TOTAL + 100}vh`;

// ---------------------------------------------------------------- Galeriegang
// Zwischen from und to geht die Kamera den Steg entlang wie ein Besucher: Vor jeder Nische wird sie langsamer
// (dwell), dreht sich so, dass die Nische mittig im Bild steht, rueckt dabei etwas zur Gegenwand (shift) und
// zoomt leicht heran (hfov), dann dreht sie sich wieder Richtung Licht. Abstaende in Metern vor/nach der Nische.
const GALLERY = {
  from: 0.38,
  to: 0.8,
  z0: -8, // Position am Anfang (wie Station N1-gang)
  z1: -70, // Position am Ende (Beginn der Schlussstrecke)
  // Werte fuer eine Nische von 2 m Breite; jede Nische passt sie ueber nicheFrame() an ihre Form an
  dwell: 2.6, // wie viel laenger die Kamera an einer Nische verweilt
  dwellAt: 0.6, // verweilt kurz vor der Nische
  dwellWidth: 1.8,
  turnIn: [5, 1.6], // Drehung zur Nische zwischen 5 m und 1,6 m davor
  turnOut: [-0.2, -3], // zurueck zum Licht zwischen 0,2 m und 3 m danach (sonst lange Blick auf leere Wand)
  shift: 0.5, // Schritt zur Gegenwand
  hfov: 58, // Blickfeld an der Nische, waechst nur, wenn die Nische sonst nicht ins Bild passt
  portraitDrop: 0.8, // Hochformat: Blick 0,8 m unter die Nischenmitte, die Nische rueckt nach oben, darunter steht der Text
};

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
// Die Beleuchtung kommt aus Cycles (3d/scripts/bake_web.py): Lichtkarte a = Himmel, Sonne, Nischen,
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
  const inCorridor = new Set(['gang', 'nischen', 'steg']); // nur hier glaenzt der Strahler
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
  const panels = []; // Bildflaechen der Nischen: eigenes Material im Modell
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

  // -------------------------------------------------------------- Fotos in den Nischen
  // Jede Bildtafel zeigt ihr Foto (aus dem Schild der Nische, data-photo) im gebackenen Nischenlicht: oben unter der
  // Lampe heller, unten weicher. Die Grundfarbe der grauen Tafel beim Backen ist 0.75 (szene.py, "Bildflaeche").
  // Die Fotos laden erst nach dem Startbild; bis dahin bleibt die Tafel grau wie vorher.
  const photoGain = { value: 1 / 0.75 };
  const photoMats = [];
  const blank = new THREE.DataTexture(new Uint8Array([225, 225, 223, 255]), 1, 1);
  blank.colorSpace = THREE.SRGBColorSpace;
  blank.channel = 1;
  blank.needsUpdate = true;
  const nb = data.baked.nischen;
  const photoMat = (k) => {
    photoMats[k] ??= bakedMaterial(
      textures[nb.a.file],
      nb.a.scale,
      nb.b && { tex: textures[nb.b.file], scale: nb.b.scale },
      Math.max(nb.rough, 0.6), // Fotoabzug: matt
      heavenGain,
      true,
      { tex: blank, gain: photoGain },
    );
    return photoMats[k];
  };
  // Die Vorderseiten der Tafeln (zum Gang hin) bekommen je Nische eigene Foto-UVs und ein eigenes Material;
  // Kanten und Rueckseite behalten das gebackene Grau.
  function setupPanels(mesh) {
    const geo = mesh.geometry;
    const pos = geo.getAttribute('position');
    const nor = geo.getAttribute('normal');
    const index = geo.index ? geo.index.array : Array.from({ length: pos.count }, (_, i) => i);
    mesh.updateWorldMatrix(true, false);
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
    const world = (i, v) => v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const n = new THREE.Vector3();
    const front = data.niches.map(() => []);
    const rest = [];
    for (let t = 0; t < index.length; t += 3) {
      const tri = [index[t], index[t + 1], index[t + 2]];
      world(tri[0], a);
      world(tri[1], b);
      world(tri[2], c);
      const cx = (a.x + b.x + c.x) / 3;
      const cz = (a.z + b.z + c.z) / 3;
      n.fromBufferAttribute(nor, tri[0]).applyMatrix3(normalMatrix).normalize();
      let k = -1;
      let best = Infinity;
      data.niches.forEach((ni, j) => {
        const d = Math.abs(ni.center[2] - cz);
        if (Math.sign(ni.center[0]) === Math.sign(cx) && d < best && d < ni.photo[0] / 2 + 0.5) {
          best = d;
          k = j;
        }
      });
      if (k >= 0 && n.x * Math.sign(cx) < -0.9) front[k].push(...tri);
      else rest.push(...tri);
    }
    const uv1 = new Float32Array(pos.count * 2);
    front.forEach((list, k) => {
      if (!list.length) return;
      const box = new THREE.Box3();
      for (const i of list) box.expandByPoint(world(i, a));
      const side = Math.sign(data.niches[k].center[0]);
      for (const i of list) {
        world(i, a);
        const u = (a.z - box.min.z) / (box.max.z - box.min.z);
        uv1[i * 2] = side > 0 ? u : 1 - u; // von vorn gesehen von links nach rechts
        uv1[i * 2 + 1] = (a.y - box.min.y) / (box.max.y - box.min.y);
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
    buildApproach();
  }

  // Anflug bis zum Galeriegang. Die Kamera fliegt in der Mitte (x = 0) von z = 205 bis in den Gang, s = Strecke seit dem
  // Start in m. Hoehe, Neigung und Blickfeld sind glatte Kurven ueber s (monotone kubische Interpolation durch
  // Stuetzpunkte: stetige Steigung, kein Ueberschwingen). Vorher lief jeder Abschnitt zwischen zwei Stationen mit eigenem
  // Tempo, die Hoehe stieg auf knapp 14 m und fiel dann in 30 m auf 8,7 m (Absturz in den Gang), und der Anflug dauerte
  // 198 Bildschirmhoehen Scroll, davon 87 im Schritttempo vor und nach der Vorderkante.
  //
  // Zwei Tempotabellen, beide als Vielfaches des Gehtempos am Anfang des Galeriegangs ueber dem Anteil des Scrollwegs:
  //  - APPROACH_SPEED: so schnell fliegt die Kamera beim Scrollen. Schnell in der Ferne, dann immer ruhiger; am Ende
  //    genau das Gehtempo des Gangs. Die Laenge des Scrollwegs steht in PACE.
  //  - APPROACH_PHASE: Zeitplan der Erzaehlzeit t. Licht, Belichtung, Maske und Titel haengen an t und bleiben an derselben
  //    Stelle der Bahn wie im ersten, laengeren Anflug (198 Bildschirmhoehen), egal wie schnell man hindurchscrollt.
  const APPROACH_SPEED = [
    // [Anteil des Scrollwegs, Tempo als Vielfaches des Gehtempos am Anfang des Galeriegangs]
    [0, 4.8],
    [0.1, 6.4],
    [0.22, 11],
    [0.38, 14.8],
    [0.52, 14],
    [0.66, 8.6],
    [0.8, 4.2],
    [0.9, 2.2],
    [1, 1],
  ];
  const APPROACH_PHASE = [
    [0, 5.5],
    [0.1, 6.2],
    [0.3, 14.5],
    [0.5, 6],
    [0.68, 2.8],
    [1, 1],
  ];
  const APPROACH_PHASE_VH = 198;
  // Hoehe der Kamera [z in m, Hoehe in m] zwischen Startbild (K0, K1) und Gang (Augenhoehe): sanft ueber dem Zeichen,
  // dann in einem Zug nach unten. Die Stuetzpunkte sind die Hoehen von K0, K1 und dem Galeriegang plus diese.
  const APPROACH_HEIGHT = [
    [110, 10.45],
    [60, 10.95],
    [30, 10.9],
    [14, 10.2],
    [3, 9.3],
  ];
  // Neigung des Blicks an K2 bis K4: etwas ueber der im Gang (Grad), so geht sie vom Startbild weich in sie ueber
  const APPROACH_PITCH_OVER = [0.35, 0.1, 0];
  let approach = {};
  function buildApproach() {
    const last = KEYS.findIndex((k) => k.t === GALLERY.from);
    const keys = KEYS.slice(0, last + 1);
    const z0 = keys[0].pos[2];
    const length = z0 - keys[last].pos[2]; // Strecke bis zum Galeriegang
    const N = 1500;
    // Gehtempo am Anfang des Galeriegangs in m je Bildschirmhoehe Scroll: dort muss der Anflug ankommen
    const galleryVh = (PACE[2][1] - PACE[1][1]) / (PACE[2][0] - PACE[1][0]);
    const walkSpeed = 0.05 / (walk.ts[1] - walk.ts[0]) / (GALLERY.to - GALLERY.from) / galleryVh;
    // Strecke ueber dem Anteil j/N eines Scrollwegs von vh Bildschirmhoehen; scale streckt alle Tempi ausser dem letzten
    // (= Gehtempo) so, dass die Strecke genau stimmt
    const profile = (table, vh) => {
      const xs = table.map(([x]) => x);
      const distance = (scale) => {
        const speed = monotoneCubic(
          xs,
          table.map(([, m], i) => walkSpeed * (i < table.length - 1 ? m * scale : m)),
          true,
        );
        const S = new Float32Array(N + 1);
        let before = speed(0);
        for (let j = 1; j <= N; j++) {
          const now = speed(j / N);
          S[j] = S[j - 1] + ((before + now) / 2) * (vh / N);
          before = now;
        }
        return S;
      };
      let lo = 0.05;
      let hi = 5;
      for (let i = 0; i < 30; i++) {
        const mid = (lo + hi) / 2;
        if (distance(mid)[N] > length) hi = mid;
        else lo = mid;
      }
      const S = distance((lo + hi) / 2);
      const fix = length / S[N];
      for (let j = 0; j <= N; j++) S[j] *= fix;
      return S;
    };
    const S = profile(APPROACH_PHASE, APPROACH_PHASE_VH); // Strecke ueber der Erzaehlzeit (Anteil j/N von GALLERY.from)
    const D = profile(APPROACH_SPEED, PACE[1][1]); // Strecke ueber dem Scrollweg
    const locate = (table, value) => {
      // Stelle (Bruchteil des Index) einer Strecke in einer wachsenden Tabelle
      let lo = 0;
      let hi = N;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (table[mid] <= value) lo = mid;
        else hi = mid;
      }
      return lo + clamp((value - table[lo]) / Math.max(table[hi] - table[lo], 1e-9), 0, 1);
    };
    approachTime = (v) => {
      const f = clamp(v / PACE[1][1], 0, 1) * N;
      const j = Math.min(Math.floor(f), N - 1);
      return (GALLERY.from * locate(S, lerp(D[j], D[j + 1], f - j))) / N;
    };
    // Hoehe, Neigung und Blickfeld ueber der Strecke; am Gang-Anfang laufen sie waagerecht aus, wie dort im Galeriegang
    const keyS = keys.map((k) => z0 - k.pos[2]);
    const pitchOf = (k) => Math.atan2(k.look[1] - k.pos[1], k.pos[2] - k.look[2]);
    const pitchEnd = pitchOf(keys[last]);
    const pitches = keys.map((k, i) =>
      i >= 2 && i < last ? pitchEnd + THREE.MathUtils.degToRad(APPROACH_PITCH_OVER[i - 2]) : pitchOf(k),
    );
    const heights = [
      [0, keys[0].pos[1]],
      [keyS[1], keys[1].pos[1]],
      ...APPROACH_HEIGHT.map(([z, y]) => [z0 - z, y]),
      [length, keys[last].pos[1]],
    ];
    approach = {
      N,
      S,
      z0,
      height: monotoneCubic(
        heights.map(([s]) => s),
        heights.map(([, y]) => y),
        'end',
      ),
      pitch: monotoneCubic(keyS, pitches, 'end'),
      fov: monotoneCubic(
        keyS,
        keys.map((k) => k.hfov),
        'end',
      ),
    };
  }
  function approachCamera(t) {
    const { N, S, z0 } = approach;
    const f = clamp(t / GALLERY.from, 0, 1) * N;
    const j = Math.min(Math.floor(f), N - 1);
    const s = lerp(S[j], S[j + 1], f - j); // Strecke seit dem Start in m
    camera.position.set(0, approach.height(s), z0 - s);
    camera.lookAt(approachLook.set(0, camera.position.y + Math.tan(approach.pitch(s)), camera.position.z - 1));
    applyFov(approach.fov(s));
  }
  const approachLook = new THREE.Vector3();

  // Galeriegang: Erzaehlzeit -> Position. An jeder Nische vergeht mehr Zeit pro Meter (die Kamera wird langsamer).
  const galleryFwd = [new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 0, -1)];
  // Kamera je Nische. Die Nischen haben verschiedene Formen (Szenendaten: size, photo, depth). Grosse Fotos bekommen
  // mehr Abstand zur Gegenwand (Schritt), kleine weniger; das Blickfeld bleibt bei GALLERY.hfov, damit kleine Nischen
  // klein und hohe gross im Bild stehen, und waechst nur, wenn das Foto sonst mehr als die halbe Bildbreite oder 80 %
  // der Hoehe fuellt oder die Oeffnung mehr als 70 % der Breite (16:9). Die Flaeche bestimmt die Verweilzeit. Fuellt die
  // Oeffnung mehr als die halbe Bildbreite, rueckt sie nach links: rechts bleibt Platz fuer das Schild.
  const REF_ASPECT = 16 / 9;
  function nicheFrame(n) {
    const [w, h] = n.size;
    const [pw, ph] = n.photo;
    const shift = clamp(GALLERY.shift + 0.45 * (Math.max(pw, 0.9 * ph) - 1.65), 0, 1.3);
    const plane = data.corridorHalfWidth + shift; // Abstand der Kamera zur Wand mit der Oeffnung
    const back = plane + n.depth; // ... zum Foto
    const tanMin = Math.tan(THREE.MathUtils.degToRad(GALLERY.hfov / 2));
    const tan = Math.max(tanMin, pw / (2 * back * 0.5), (ph * REF_ASPECT) / (2 * back * 0.8), w / (2 * plane * 0.7));
    const hfov = Math.min(THREE.MathUtils.radToDeg(2 * Math.atan(tan)), 76);
    const half = Math.tan(THREE.MathUtils.degToRad(hfov / 2)) * 2 * plane; // sichtbare Breite an der Wand, in m
    const open = w / half; // Anteil der Bildbreite, den die Oeffnung einnimmt
    const center = open > 0.55 ? open / 2 + 0.04 : 0.5; // Lage der Oeffnungsmitte im Bild (Anteil der Breite)
    const grow = Math.max(w - 2, 0); // Zeit und Drehung wachsen nur fuer breitere Nischen; schmale behalten das alte Tempo
    return {
      shift,
      hfov,
      aim: (0.5 - center) * half * Math.sign(n.center[0]), // Meter laengs der Wand, um die der Blick an der Mitte vorbeigeht
      dwell: GALLERY.dwell * clamp(Math.sqrt((w * h) / 4.4), 1, 1.45),
      dwellWidth: GALLERY.dwellWidth * clamp(w / 2, 1, 1.5),
      turnIn: [GALLERY.turnIn[0] + 0.6 * grow, GALLERY.turnIn[1] + 0.2 * grow],
      turnOut: [GALLERY.turnOut[0] - 0.35 * grow, GALLERY.turnOut[1] - 0.35 * grow],
    };
  }
  const gallery = data.niches.map((n) => ({ x: n.center[0], y: n.center[1], z: n.center[2], ...nicheFrame(n) }));
  const walk = (() => {
    const zs = [];
    const ts = [];
    let acc = 0;
    for (let z = GALLERY.z0; z >= GALLERY.z1 - 1e-6; z -= 0.05) {
      zs.push(z);
      ts.push(acc);
      let w = 1;
      for (const n of gallery) {
        const d = (z - (n.z + GALLERY.dwellAt)) / n.dwellWidth;
        w += n.dwell * Math.exp(-d * d);
      }
      acc += w * 0.05;
    }
    return { zs, ts: ts.map((v) => v / acc) };
  })();
  function walkZ(u) {
    const { zs, ts } = walk;
    let lo = 0;
    let hi = ts.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (ts[mid] <= u) lo = mid;
      else hi = mid;
    }
    const f = clamp((u - ts[lo]) / Math.max(ts[hi] - ts[lo], 1e-9), 0, 1);
    return lerp(zs[lo], zs[hi], f);
  }
  // Erzaehlzeit, zu der die Kamera an Nische k verweilt (fuer Pruefbilder: wv.at(wv.nicheTime(0)))
  function nicheTime(k) {
    const z = gallery[k].z + GALLERY.dwellAt;
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (walkZ(mid) > z) lo = mid;
      else hi = mid;
    }
    return GALLERY.from + ((lo + hi) / 2) * (GALLERY.to - GALLERY.from);
  }
  const fwd = new THREE.Vector3();
  const toNiche = new THREE.Vector3();
  const lookAt = new THREE.Vector3();
  const focus = { k: -1, h: 0 }; // welcher Nische die Kamera zugewandt ist und wie weit (fuer die Schilder)
  function galleryCamera(t) {
    const u = (t - GALLERY.from) / (GALLERY.to - GALLERY.from);
    const z = walkZ(u);
    let niche = null;
    let h = 0; // 0 = geradeaus, 1 = ganz zur Nische gedreht
    gallery.forEach((n, j) => {
      const d = z - n.z; // Meter vor der Nische (positiv) bzw. danach (negativ)
      const k = smoothstep(n.turnIn[0], n.turnIn[1], d) * (1 - smoothstep(n.turnOut[0], n.turnOut[1], d));
      if (k > h) {
        h = k;
        niche = n;
        focus.k = j;
      }
    });
    focus.h = h;
    camera.position.set(niche ? -Math.sign(niche.x) * niche.shift * h : 0, data.eyeHeight, z);
    fwd.copy(galleryFwd[0]).lerp(galleryFwd[1], u).normalize();
    if (niche) {
      // aim rueckt breite Nischen im Querformat nach links (Platz fuer das Schild rechts); im Hochformat steht das Schild
      // darunter, dort bleibt die Nische mittig, sonst waere sie am Rand abgeschnitten
      toNiche
        .set(niche.x, niche.y - GALLERY.portraitDrop * portrait, niche.z + niche.aim * (1 - portrait))
        .sub(camera.position)
        .normalize();
      fwd.lerp(toNiche, h).normalize();
    }
    camera.lookAt(lookAt.copy(camera.position).add(fwd));
    applyFov(lerp(74, niche ? niche.hfov : 74, h));
  }

  function applyFov(hfov) {
    let v = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(hfov) / 2) / camera.aspect);
    // Hochformat: nicht verzerren, lieber seitlich beschneiden. Die Obergrenze (vmax) setzt weich ein statt als harter
    // Anschlag: sonst waechst das Blickfeld im Anflug mit gut 1 Grad je Bildschirmhoehe Scroll und bleibt dann
    // ploetzlich stehen. Unter ca. 66 Grad (Startbild, Querformat) aendert sich dadurch nichts.
    const cap = THREE.MathUtils.degToRad(vmax);
    const soft = THREE.MathUtils.degToRad(4);
    v = -soft * Math.log(Math.exp(-v / soft) + Math.exp(-cap / soft));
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
    if (approach.S && t <= GALLERY.from) {
      approachCamera(t);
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
    focus.k = -1;
    focus.h = 0;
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

  // -------------------------------------------------------------- Schilder an den Nischen
  // Steht eine Nische im Blick, blendet ihr Text daneben ein wie ein Schild im Museum: rechts neben der Oeffnung,
  // wenn dort Platz ist, sonst darunter; reicht auch das nicht (flaches Fenster), liegt es mit hellem Grund ueber
  // dem unteren Rand der Nische. Die Lage folgt der Nische im Bild.
  const corner = new THREE.Vector3();
  const labelEdge = () => clamp(innerWidth * 0.025, 16, 40); // Abstand zum Bildrand
  const labelGap = () => clamp(innerWidth * 0.02, 16, 40); // Abstand zur Nische
  // Art und Breite je Schild einmal pro Fenstergroesse festlegen, an der Stelle, an der die Kamera vor der Nische
  // verweilt: So bricht der Text beim Vorbeigehen nicht neu um. Daneben (auf der Wand), wenn dort mindestens
  // 14rem Platz sind; sonst darunter als helles Schild, weil der Text dort ueber Lichtlinie und Steg laeuft.
  function layoutLabels() {
    const minSide = 14 * parseFloat(getComputedStyle(document.documentElement).fontSize);
    for (const l of labels) {
      l.el.style.width = '';
      placeCamera(nicheTime(l.k));
      camera.updateMatrixWorld();
      const r = nicheRect(data.niches[l.k]);
      const room = innerWidth - r.right - labelGap() - labelEdge();
      l.side = room >= minSide;
      if (l.side && room < l.el.offsetWidth) l.el.style.width = `${Math.floor(room)}px`;
      l.el.classList.toggle('is-card', !l.side);
      l.w = l.el.offsetWidth;
      l.h = l.el.offsetHeight;
    }
  }
  function nicheRect(n) {
    const [x, y, z] = n.opening;
    const [width, height] = n.size; // Oeffnung der Nische in m
    const r = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
    for (const dz of [-0.5, 0.5]) {
      for (const dy of [-0.5, 0.5]) {
        corner.set(x, y + dy * height, z + dz * width).project(camera);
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
      const a = l.k === focus.k ? smoothstep(0.55, 0.95, focus.h) : 0;
      l.el.style.opacity = a.toFixed(3);
      l.el.classList.toggle('is-on', a > 0.5);
      if (a <= 0) continue;
      const r = nicheRect(data.niches[l.k]);
      let x;
      let y;
      if (l.side) {
        x = r.right + gap; // haengt an der Nische, auch wenn sie noch halb ausserhalb des Bildes ist
        y = clamp((r.top + r.bottom) / 2 - l.h / 2, edge, innerHeight - edge - l.h);
      } else {
        x = clamp((r.left + r.right) / 2 - l.w / 2, edge, innerWidth - edge - l.w);
        y = Math.min(r.bottom + gap, innerHeight - edge - l.h); // reicht der Platz nicht, ueber dem Nischenrand
      }
      const lift = reduceMotion.matches ? 0 : (1 - a) * 12;
      l.el.style.transform = `translate3d(${x.toFixed(1)}px, ${(y + lift).toFixed(1)}px, 0)`;
    }
  }

  // -------------------------------------------------------------- Spiegelungen
  // Die Szene wird einmal rundum aufgenommen und weichgezeichnet (PMREM): im Gang mit der hellen Oeffnung,
  // vor dem Zeichen mit Himmel, Boden und Blaettern. Darin glaenzen Steg, Waende und Boden wie in Blender
  // (gebacken wird nur das diffuse Licht, Glanz haengt vom Blickwinkel ab).
  const glossInside = [bakedMats.steg, bakedMats.gang, bakedMats.nischen, ...photoMats].filter(Boolean);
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

  // Fotos der Nischen nach dem Startbild laden (gebraucht erst im Gang); steht die Seite still, neu zeichnen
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
      niches: data.niches,
      cams: data.cameras,
      composer,
      camera,
      gltf,
      gapMesh,
      nicheTime,
      photoGain,
      photoMats,
      timeAt: (vh) => storyTime(vh / PACE_TOTAL), // Scrollweg in Bildschirmhoehen -> Erzaehlzeit
      pace: PACE,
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
