// Strahlenkranz des Himmelslichts.
// Nur das Himmelslicht selbst wirft Strahlen: Es wird in halber Aufloesung als Maske gezeichnet,
// die Architektur verdeckt es schwarz (Nischen und Lichtlinien zaehlen also nicht mit). Die Maske
// wird radial zum Lichtzentrum verwischt und mit einem Muster rund um die Mitte als Strahlen aufs Bild gelegt.
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const BLACK = new THREE.Color(0x000000);

const vertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

// Radial verwischen: von jedem Pixel Richtung Licht abtasten. Ein Rauschversatz je Pixel
// verhindert die stufigen Kopien der Oeffnung, die bei wenigen Abtastungen entstehen.
const blurShader = {
  uniforms: {
    tMask: { value: null },
    lightPos: { value: new THREE.Vector2(0.5, 0.5) },
    reach: { value: 0.92 },
    decay: { value: 0.972 },
  },
  vertexShader,
  fragmentShader: /* glsl */ `
    uniform sampler2D tMask;
    uniform vec2 lightPos;
    uniform float reach;
    uniform float decay;
    varying vec2 vUv;
    #define SAMPLES 80
    float noise(vec2 p) {
      return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
    }
    void main() {
      vec2 delta = (vUv - lightPos) * (reach / float(SAMPLES));
      vec2 coord = vUv - delta * noise(gl_FragCoord.xy);
      vec3 acc = vec3(0.0);
      float w = 1.0;
      for (int i = 0; i < SAMPLES; i++) {
        acc += texture2D(tMask, coord).rgb * w;
        w *= decay;
        coord -= delta;
      }
      gl_FragColor = vec4(acc * (1.0 / float(SAMPLES)), 1.0);
    }`,
};

// Aufs Bild legen: das Muster rund ums Zentrum macht aus dem Schein einzelne Strahlen
// (gleiche Frequenzen wie in den Blender-Renders).
const compositeShader = {
  uniforms: {
    tDiffuse: { value: null },
    tRays: { value: null },
    lightPos: { value: new THREE.Vector2(0.5, 0.5) },
    strength: { value: 0 },
    aspect: { value: 1 },
    tint: { value: new THREE.Color(1, 1, 1) },
  },
  vertexShader,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform sampler2D tRays;
    uniform vec2 lightPos;
    uniform float strength;
    uniform float aspect;
    uniform vec3 tint;
    varying vec2 vUv;
    void main() {
      vec4 base = texture2D(tDiffuse, vUv);
      if (strength <= 0.0) { gl_FragColor = base; return; }
      vec3 rays = texture2D(tRays, vUv).rgb;
      vec2 d = vUv - lightPos;
      d.x *= aspect;
      float a = atan(d.y, d.x);
      float p = 0.9 * (0.5 + 0.5 * cos(7.0 * a + 11.9)) + 0.6 * (0.5 + 0.5 * cos(13.0 * a + 22.1))
              + 0.45 * (0.5 + 0.5 * cos(23.0 * a + 39.1)) + 0.3 * (0.5 + 0.5 * cos(41.0 * a + 69.7));
      p = pow(p / 2.25, 2.0);
      gl_FragColor = vec4(base.rgb + rays * tint * strength * (0.2 + 0.8 * p), base.a);
    }`,
};

export class HeavenRaysPass extends Pass {
  // source: die leuchtende Flaeche hinter dem Gang (ein Mesh direkt in der Szene)
  constructor(scene, camera, source) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.source = source;
    this.strength = 0;
    this.lightPos = new THREE.Vector2(0.5, 0.5);

    this.maskTarget = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    this.blurTarget = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    this.occluder = new THREE.MeshBasicMaterial({ color: 0x000000, fog: false });

    // Eigene Kopie der Lichtflaeche fuer die Maske: gleiche Form, volle Helligkeit
    this.sourceScene = new THREE.Scene();
    const glow = new THREE.Mesh(
      source.geometry,
      new THREE.MeshBasicMaterial({
        map: source.material.map,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        fog: false,
      }),
    );
    glow.position.copy(source.position);
    glow.quaternion.copy(source.quaternion);
    glow.scale.copy(source.scale);
    this.sourceScene.add(glow);
    this.sourceGlow = glow;

    this.blurMaterial = new THREE.ShaderMaterial({
      ...blurShader,
      uniforms: THREE.UniformsUtils.clone(blurShader.uniforms),
      depthTest: false,
      depthWrite: false,
    });
    this.blurQuad = new FullScreenQuad(this.blurMaterial);

    this.compositeMaterial = new THREE.ShaderMaterial({
      ...compositeShader,
      uniforms: THREE.UniformsUtils.clone(compositeShader.uniforms),
      depthTest: false,
      depthWrite: false,
    });
    this.compositeQuad = new FullScreenQuad(this.compositeMaterial);
  }

  setSize(width, height) {
    const w = Math.max(1, Math.round(width / 2));
    const h = Math.max(1, Math.round(height / 2));
    this.maskTarget.setSize(w, h);
    this.blurTarget.setSize(w, h);
    this.compositeMaterial.uniforms.aspect.value = width / height;
  }

  render(renderer, writeBuffer, readBuffer) {
    const active = this.strength > 0;
    if (active) {
      // 1) Maske: Architektur schwarz, dahinter nur das Himmelslicht
      const { scene } = this;
      const background = scene.background;
      scene.background = BLACK;
      scene.overrideMaterial = this.occluder;
      this.source.visible = false;
      renderer.setRenderTarget(this.maskTarget);
      renderer.clear();
      renderer.render(scene, this.camera);
      scene.overrideMaterial = null;
      scene.background = background;
      this.source.visible = true;

      const autoClear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.render(this.sourceScene, this.camera); // Tiefe der Architektur verdeckt das Licht
      renderer.autoClear = autoClear;

      // 2) radial zum Licht verwischen
      const bu = this.blurMaterial.uniforms;
      bu.tMask.value = this.maskTarget.texture;
      bu.lightPos.value.copy(this.lightPos);
      renderer.setRenderTarget(this.blurTarget);
      this.blurQuad.render(renderer);
    }

    // 3) Strahlen aufs Bild legen
    const cu = this.compositeMaterial.uniforms;
    cu.tDiffuse.value = readBuffer.texture;
    cu.tRays.value = this.blurTarget.texture;
    cu.lightPos.value.copy(this.lightPos);
    cu.strength.value = active ? this.strength : 0;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    if (this.clear) renderer.clear();
    this.compositeQuad.render(renderer);
  }

  dispose() {
    this.maskTarget.dispose();
    this.blurTarget.dispose();
    this.occluder.dispose();
    this.sourceGlow.material.dispose();
    this.blurMaterial.dispose();
    this.compositeMaterial.dispose();
    this.blurQuad.dispose();
    this.compositeQuad.dispose();
  }
}
