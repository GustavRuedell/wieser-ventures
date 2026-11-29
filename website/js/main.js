// wieser.ventures - Kamerafahrt durch die Schlucht.
// Scrollen bewegt die Kamera: vom Zeichen ins V, durch den Galeriegang bis ins Himmelslicht.
// Das Licht am Ende waechst mit der Fahrt (Schein, Strahlen, Dunst), am Schluss wird alles hell.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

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

// ---------------------------------------------------------------- Lichtstrahlen (Strahlenkranz)
// Helle Bildteile werden Richtung Lichtzentrum abgetastet und mit Abklingen aufsummiert;
// ein Muster rund um die Mitte macht daraus einzelne Strahlen statt eines gleichmaessigen Scheins.
const GodRaysShader = {
  uniforms: {
    tDiffuse: { value: null },
    lightPos: { value: new THREE.Vector2(0.5, 0.5) },
    strength: { value: 0 },
    aspect: { value: 1 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 lightPos;
    uniform float strength;
    uniform float aspect;
    varying vec2 vUv;
    const int SAMPLES = 48;
    void main() {
      vec4 base = texture2D(tDiffuse, vUv);
      if (strength <= 0.0) { gl_FragColor = base; return; }
      vec2 delta = (vUv - lightPos) * (0.85 / float(SAMPLES));
      vec2 coord = vUv;
      vec3 acc = vec3(0.0);
      float w = 1.0;
      for (int i = 0; i < SAMPLES; i++) {
        coord -= delta;
        vec3 s = texture2D(tDiffuse, coord).rgb;
        float l = max(dot(s, vec3(0.2126, 0.7152, 0.0722)) - 2.5, 0.0);
        acc += s * min(l, 4.0) * w;
        w *= 0.965;
      }
      acc /= float(SAMPLES);
      vec2 d = vUv - lightPos;
      d.x *= aspect;
      float a = atan(d.y, d.x);
      float p = 0.9 * (0.5 + 0.5 * cos(7.0 * a + 11.9)) + 0.6 * (0.5 + 0.5 * cos(13.0 * a + 22.1))
              + 0.45 * (0.5 + 0.5 * cos(23.0 * a + 39.1)) + 0.3 * (0.5 + 0.5 * cos(41.0 * a + 69.7));
      p = pow(p / 2.25, 2.0);
      gl_FragColor = vec4(base.rgb + acc * strength * (0.3 + 0.7 * p), base.a);
    }`,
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
  scene.background = new THREE.Color(data.colors.sky);
  const heaven = new THREE.Color(data.colors.heaven);
  scene.fog = new THREE.FogExp2(heaven, 0);

  // Himmel und Boden in Patina beleuchten die Szene wie in Blender (Weltlicht mit Staerke 1)
  scene.add(new THREE.HemisphereLight(data.colors.sky, data.colors.ground, Math.PI));

  const sun = new THREE.DirectionalLight(0xf7faff, 5.5);
  const sunCenter = new THREE.Vector3(0, 10, -55);
  sun.position.copy(sunCenter).addScaledVector(v3(data.sunDirection).normalize(), -240);
  sun.target.position.copy(sunCenter);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -110, right: 110, top: 110, bottom: -110, near: 10, far: 520 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.05;
  sun.shadow.intensity = 0.75; // weicher wie in Blender, wo Licht von den weissen Blaettern in den Schatten faellt
  scene.add(sun, sun.target);

  // Nischenlichter: warm fuer die Projekte, Patina fuer "Right now"
  for (const n of data.niches) {
    const color = n.kind === 'right-now' ? data.colors.patina : data.colors.warm;
    const light = new THREE.PointLight(color, n.hot ? 28 : 12, 5, 2);
    light.position.copy(v3(n.light));
    scene.add(light);
  }

  // Himmelslicht am Ende: weich auslaufender Schein, Strahler in den Gang, Dunst
  const auraMat = new THREE.MeshBasicMaterial({
    map: auraTexture(),
    color: 0x000000,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  const aura = new THREE.Mesh(new THREE.PlaneGeometry(110, 64), auraMat);
  aura.position.copy(v3(data.lightWall));
  scene.add(aura);

  const endLight = new THREE.SpotLight(heaven, 0, 170, 0.85, 1, 1.2);
  endLight.position.copy(v3(data.lightSpot));
  endLight.target.position.set(0, data.walkHeight, -40);
  scene.add(endLight, endLight.target);
  const rayCenter = new THREE.Vector3(0, data.walkHeight + 6, -data.depth);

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
  const KEYS = [
    { t: 0.0, pos: [0, 10.5, 205], look: [0, 33, 0], hfov: 36 }, // Zeichen tiefer im Bild: oben Platz fuer die Ueberschrift
    { t: 0.06, pos: [0, 10, 165], look: [0, 24, 0], hfov: 38 },
    { t: 0.17, pos: cams['A2-anflug'].position, look: [0, 12.5, -40], hfov: 62 },
    { t: 0.25, pos: [0, 9.4, 15], look: [0, 9.6, -40], hfov: 66 },
    { t: 0.31, pos: [0, 8.7, 2], look: [0, 9.8, -60], hfov: 70 },
    { t: 0.38, pos: cams['N1-gang'].position, look: [0, 10.2, -70], hfov: 74 },
    { t: 0.8, pos: cams['E1-ende'].position, look: [0, 11.7, -200], hfov: 74 },
    { t: 0.92, pos: cams['E2-licht'].position, look: [0, 10.7, -200], hfov: 74 },
    { t: 1.0, pos: [0, 8.7, -114], look: [0, 10, -200], hfov: 80 },
  ];
  const posCurve = new THREE.CatmullRomCurve3(KEYS.map((k) => v3(k.pos)), false, 'centripetal');
  const lookCurve = new THREE.CatmullRomCurve3(KEYS.map((k) => v3(k.look)), false, 'centripetal');

  function applyFov(hfov) {
    let v = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(hfov) / 2) / camera.aspect);
    v = Math.min(v, THREE.MathUtils.degToRad(72)); // Hochformat: nicht verzerren, lieber seitlich beschneiden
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
  const rays = new ShaderPass(GodRaysShader);
  composer.addPass(rays);
  // Schwelle ueber dem Weiss der Waende: nur Lichtlinien, Nischen und das Himmelslicht leuchten nach
  const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.35, 0.65, 2.0);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  // -------------------------------------------------------------- Zustand je Fortschritt
  const tmp = new THREE.Vector3();
  function update(t) {
    placeCamera(t);

    // Das Licht waechst mit der Fahrt. Im Gang sinkt die Belichtung wie beim Auge, das ins Helle blickt;
    // so bleiben die Waende ruhig und nur die Oeffnung strahlt. Ganz am Ende uebernimmt der Schleier.
    const glow = smoothstep(0.3, 0.97, t);
    auraMat.color.copy(heaven).multiplyScalar(12 * glow);
    endLight.intensity = 200 * glow;
    scene.fog.density = 0.003 * smoothstep(0.8, 1.0, t);
    renderer.toneMappingExposure = 1 - 0.45 * smoothstep(0.3, 0.45, t) - 0.15 * smoothstep(0.75, 0.95, t);

    camera.updateMatrixWorld();
    tmp.copy(rayCenter).project(camera);
    const visible = tmp.z < 1 && Math.abs(tmp.x) < 1.6 && Math.abs(tmp.y) < 1.6;
    rays.uniforms.lightPos.value.set((tmp.x + 1) / 2, (tmp.y + 1) / 2);
    rays.uniforms.strength.value = visible ? 0.4 * glow : 0;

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
    rays.uniforms.aspect.value = w / h;
    update(shown);
    composer.render();
  }

  addEventListener('scroll', () => {
    readScroll();
    wake();
  }, { passive: true });
  addEventListener('resize', resize);

  readScroll();
  shown = target;
  resize();
  loader.classList.add('is-done');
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
