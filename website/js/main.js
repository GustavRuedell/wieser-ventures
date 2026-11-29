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

const clamp = THREE.MathUtils.clamp;
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
const lerp = THREE.MathUtils.lerp;

// ---------------------------------------------------------------- Lichtdramaturgie
// Das Himmelslicht taucht auf, sobald man ins V fliegt, bleibt im Gang eine ruhige, klare Oeffnung
// und schwillt erst am Ende an. Werte je Paar: [im Gang, Zuwachs am Ende].
const LOOK = {
  appear: [0.12, 0.31], // Licht am Ende wird sichtbar (Fortschritt von..bis)
  swell: [0.82, 0.96], // Licht schwillt an
  aura: [8, 16], // Helligkeit der Oeffnung
  spot: [200, 700], // Strahler in den Gang
  spotZ: -150, // Strahler weit hinter dem Ende: Licht faellt gleichmaessig in den Gang
  rays: [4, 8], // Strahlenkranz
  bloom: [0.25, 0.5], // Nachleuchten
  bloomThreshold: 4.5, // erst darueber leuchtet etwas nach: nur das Himmelslicht (Lichtlinien haben Staerke 4)
  bloomRadius: 0.2,
  fog: 0.0045, // Dunst am Ende
  glowHaze: 3, // wie hell Dunst und Himmel am Ende werden
  hemi: [1, 0.72], // Licht von Himmel und Boden: draussen, im Gang
  exposure: [1, 0.56, 0.5], // Belichtung: draussen, im Gang, am Ende
  niche: [3.5, 6.3], // Nischenlicht: normal, hervorgehoben
};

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
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.toneMapping = THREE.AgXToneMapping; // wie in den Blender-Renders
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false; // die Szene steht still: Schatten nur einmal berechnen

  const scene = new THREE.Scene();
  const sky = new THREE.Color(data.colors.sky);
  const heaven = new THREE.Color(data.colors.heaven);
  scene.background = sky.clone();
  scene.fog = new THREE.FogExp2(heaven.clone(), 0);

  // Himmel und Boden in Patina beleuchten die Szene wie in Blender (Weltlicht mit Staerke 1).
  // Im Gang wird es etwas weniger: dort verdecken die Waende den Himmel.
  const hemi = new THREE.HemisphereLight(data.colors.sky, data.colors.ground, Math.PI);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xf7faff, 5.5);
  const sunCenter = new THREE.Vector3(0, 10, -55);
  sun.position.copy(sunCenter).addScaledVector(v3(data.sunDirection).normalize(), -240);
  sun.target.position.copy(sunCenter);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -110, right: 110, top: 110, bottom: -110, near: 10, far: 520 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.15; // gegen Schattenakne (Rautenmuster) auf den gebogenen Waenden
  sun.shadow.intensity = 0.75; // weicher wie in Blender, wo Licht von den weissen Blaettern in den Schatten faellt
  scene.add(sun, sun.target);

  // Nischenlichter: warm fuer die Projekte, Patina fuer "Right now"
  // Lampe mittig in der Nische, gut unter der Decke: so leuchtet sie gleichmaessig aus
  // (direkt unter der Decke wie in Blender gaebe die Punktleuchte dort einen grellen Fleck)
  const nicheLights = data.niches.map((n) => {
    const color = n.kind === 'right-now' ? data.colors.patina : data.colors.warm;
    const light = new THREE.PointLight(color, n.hot ? LOOK.niche[1] : LOOK.niche[0], 5, 2);
    light.position.set(n.center[0], n.center[1] + 0.4, n.center[2]);
    scene.add(light);
    return light;
  });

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

  const gltf = await new GLTFLoader().loadAsync('assets/szene.glb');
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    const glowing = o.material.emissive && o.material.emissive.getHex() !== 0;
    o.castShadow = !glowing;
    o.receiveShadow = !glowing;
  });
  scene.add(gltf.scene);
  renderer.shadowMap.needsUpdate = true;

  // -------------------------------------------------------------- Kamera und Fahrt
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 3000);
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
  function buildPath() {
    const aspect = camera.aspect;
    const portrait = smoothstep(1.2, 0.6, aspect);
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
      { t: 0.38, pos: cams['N1-gang'].position, look: [0, 10.2 + up, -70], hfov: 74 },
      { t: 0.8, pos: cams['E1-ende'].position, look: [0, 11.7 + up * 2, -200], hfov: 74 },
      { t: 0.92, pos: cams['E2-licht'].position, look: [0, 10.7 + up * 2, -200], hfov: 74 },
      { t: 1.0, pos: [0, 8.7, -114], look: [0, 10, -200], hfov: 80 },
    ];
    posCurve = new THREE.CatmullRomCurve3(KEYS.map((k) => v3(k.pos)), false, 'centripetal');
    lookCurve = new THREE.CatmullRomCurve3(KEYS.map((k) => v3(k.look)), false, 'centripetal');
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
    camera.position.copy(posCurve.getPoint(p));
    camera.lookAt(lookCurve.getPoint(p));
    applyFov(THREE.MathUtils.lerp(a.hfov, b.hfov, u * u * (3 - 2 * u)));
  }

  // -------------------------------------------------------------- Nachbearbeitung
  const composer = new EffectComposer(renderer);
  composer.setPixelRatio(renderer.getPixelRatio());
  composer.addPass(new RenderPass(scene, camera));
  const rays = new HeavenRaysPass(scene, camera, aura);
  composer.addPass(rays);
  // Schwelle ueber dem Weiss der Waende: nur Lichtlinien, Nischen und das Himmelslicht leuchten nach
  const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), LOOK.bloom[0], LOOK.bloomRadius, LOOK.bloomThreshold);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  // -------------------------------------------------------------- Zustand je Fortschritt
  const tmp = new THREE.Vector3();
  const tmpColor = new THREE.Color();
  function update(t) {
    placeCamera(t);

    const appear = smoothstep(LOOK.appear[0], LOOK.appear[1], t);
    const swell = smoothstep(LOOK.swell[0], LOOK.swell[1], t);
    const inside = smoothstep(0.22, 0.36, t);
    auraMat.color.copy(heaven).multiplyScalar(LOOK.aura[0] * appear + LOOK.aura[1] * swell);
    endLight.intensity = LOOK.spot[0] * appear + LOOK.spot[1] * swell;
    endLight.position.z = LOOK.spotZ;
    hemi.intensity = Math.PI * lerp(LOOK.hemi[0], LOOK.hemi[1], inside);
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
  }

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
    update(shown);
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
    update(shown);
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

  // Feinschliff: mit ?dev laesst sich jede Stelle der Fahrt direkt ansteuern und als Kontaktbogen speichern
  if (new URLSearchParams(location.search).has('dev')) {
    const { install } = await import('./dev.js');
    install({
      update,
      render: () => composer.render(),
      restore: () => {
        update(shown);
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
      sun,
      nicheLights,
      niches: data.niches,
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
