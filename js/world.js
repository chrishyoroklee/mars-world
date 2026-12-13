// The stage: renderer, sky, light, terrain, rocks, dust, and the shared particle and tracer pools.

import * as T from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { clamp, lerp, smooth, fbm, rand } from './util.js';

export const canvas = document.getElementById('scene');

export let renderer = null;
try {
  renderer = new T.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
} catch (e) {
  document.getElementById('menu-error').hidden = false;
  document.getElementById('btn-start').hidden = true;
  throw e;
}
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = T.PCFShadowMap;
renderer.toneMapping = T.ACESFilmicToneMapping;

export const scene = new T.Scene();
export const camera = new T.PerspectiveCamera(62, 1, 0.1, 1600);
scene.fog = new T.FogExp2(0x000000, 0.0046);
scene.add(camera);

// ---------------------------------------------------------------- terrain

export const WORLD_RADIUS = 135; // how far the player may walk from the hub
const TSIZE = 720;
const TSEG = 240;
const CELL = TSIZE / TSEG;

const CRATERS = [
  { x: 58, z: -44, r: 17, d: 3.6 },
  { x: -72, z: 30, r: 23, d: 5.0 },
  { x: 22, z: 96, r: 14, d: 3.0 },
  { x: -46, z: -88, r: 19, d: 4.2 },
  { x: 104, z: 42, r: 21, d: 4.6 },
];

function terrainGen(x, z) {
  const d = Math.hypot(x, z);
  const hills = fbm(x * 0.011 + 10, z * 0.011 + 20, 4) * 2 - 1;
  const ripple = Math.sin(x * 0.07 + fbm(x * 0.02, z * 0.02, 2) * 6) * 0.5;
  const open = smooth(16, 62, d); // the landing site near the hub stays flat
  let y = (hills * 5.5 + ripple * 0.7) * open;
  const rim = smooth(150, 300, d); // the basin wall that hides the edge of the world
  if (rim > 0) y += rim * rim * 70 * (0.55 + 0.45 * fbm(x * 0.008 + 50, z * 0.008 + 50, 3));
  for (const c of CRATERS) {
    const t = Math.hypot(x - c.x, z - c.z) / c.r;
    if (t < 1.7) {
      if (t < 1) y -= c.d * (1 - t * t);
      y += c.d * 0.35 * Math.exp(-((t - 1) * (t - 1)) / 0.05);
    }
  }
  return y;
}

const tgeo = new T.PlaneGeometry(TSIZE, TSIZE, TSEG, TSEG);
tgeo.rotateX(-Math.PI / 2);
const tpos = tgeo.attributes.position;
const heights = new Float32Array(tpos.count);
const tcol = new Float32Array(tpos.count * 3);
for (let i = 0; i < tpos.count; i++) {
  const x = tpos.getX(i), z = tpos.getZ(i);
  const y = terrainGen(x, z);
  heights[i] = y;
  tpos.setY(i, y);
  const n = fbm(x * 0.045 + 7, z * 0.045 + 3, 3);
  const dusty = clamp(n * 1.25 - 0.1 + y * 0.012, 0, 1);
  const pit = y < -0.5 ? clamp(-y * 0.07, 0, 0.3) : 0;
  tcol[i * 3] = lerp(0.36, 0.6, dusty) * (1 - pit);
  tcol[i * 3 + 1] = lerp(0.135, 0.3, dusty) * (1 - pit);
  tcol[i * 3 + 2] = lerp(0.07, 0.165, dusty) * (1 - pit);
}
tgeo.setAttribute('color', new T.BufferAttribute(tcol, 3));
tgeo.computeVertexNormals();

/** Ground height at any point, read from the same grid the mesh is built from. */
export function heightAt(x, z) {
  const gx = clamp((x + TSIZE / 2) / CELL, 0, TSEG - 0.001);
  const gz = clamp((z + TSIZE / 2) / CELL, 0, TSEG - 0.001);
  const ix = Math.floor(gx), iz = Math.floor(gz);
  const fx = gx - ix, fz = gz - iz;
  const row = TSEG + 1;
  const a = heights[iz * row + ix], b = heights[iz * row + ix + 1];
  const c = heights[(iz + 1) * row + ix], d = heights[(iz + 1) * row + ix + 1];
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}

/** Distance along a ray to the ground, or -1. `d` must be normalised. */
export function rayTerrain(o, d, maxT) {
  let prev = 0, step = 0.7;
  for (let t = 0.7; t < maxT; t += step) {
    if (o.y + d.y * t < heightAt(o.x + d.x * t, o.z + d.z * t)) {
      let a = prev, b = t;
      for (let i = 0; i < 7; i++) {
        const m = (a + b) / 2;
        if (o.y + d.y * m < heightAt(o.x + d.x * m, o.z + d.z * m)) b = m; else a = m;
      }
      return b;
    }
    prev = t;
    step *= 1.035;
  }
  return -1;
}

function grainTexture() {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const v = 185 + Math.random() * 70 - (Math.random() < 0.035 ? 60 : 0);
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const tex = new T.CanvasTexture(c);
  tex.wrapS = tex.wrapT = T.RepeatWrapping;
  tex.repeat.set(110, 110);
  tex.anisotropy = 4;
  return tex;
}
const grain = grainTexture();
const terrain = new T.Mesh(tgeo, new T.MeshStandardMaterial({
  vertexColors: true, roughness: 0.96, metalness: 0, map: grain, bumpMap: grain, bumpScale: 1.2,
}));
terrain.receiveShadow = true;
scene.add(terrain);

// ---------------------------------------------------------------- rocks

{
  const geo = new T.DodecahedronGeometry(1, 0);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const k = 0.8 + 0.4 * fbm(p.getX(i) * 3 + 1, p.getY(i) * 3 + p.getZ(i) * 5, 2);
    p.setXYZ(i, p.getX(i) * k, p.getY(i) * k, p.getZ(i) * k);
  }
  geo.computeVertexNormals();
  const N = 620;
  const rocks = new T.InstancedMesh(geo, new T.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, flatShading: true }), N);
  const m = new T.Matrix4(), q = new T.Quaternion(), e = new T.Euler(), s = new T.Vector3(), v = new T.Vector3(), col = new T.Color();
  for (let i = 0; i < N; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = 13 + Math.pow(Math.random(), 0.7) * 250;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    const big = Math.random() < 0.06 && r > 40;
    const k = big ? rand(1.2, 2.6) : rand(0.12, 0.7);
    s.set(k * rand(0.7, 1.3), k * rand(0.45, 0.9), k * rand(0.7, 1.3));
    e.set(rand(-0.4, 0.4), rand(0, 6.28), rand(-0.4, 0.4));
    q.setFromEuler(e);
    v.set(x, heightAt(x, z) + s.y * 0.25, z);
    m.compose(v, q, s);
    rocks.setMatrixAt(i, m);
    const shade = rand(0.55, 1);
    col.setRGB(0.34 * shade, 0.16 * shade, 0.1 * shade);
    rocks.setColorAt(i, col);
  }
  rocks.castShadow = true;
  rocks.receiveShadow = true;
  scene.add(rocks);
}

// ---------------------------------------------------------------- sky and light

export const SUN_DIR = new T.Vector3(-0.58, 0.36, -0.73).normalize();

const skyMat = new T.ShaderMaterial({
  side: T.BackSide, depthWrite: false, fog: false,
  uniforms: {
    uTop: { value: new T.Color() }, uHorizon: { value: new T.Color() },
    uSunDir: { value: SUN_DIR }, uSunCol: { value: new T.Color() }, uNight: { value: 0 },
  },
  vertexShader: `
    varying vec3 vDir;
    void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
    uniform vec3 uTop; uniform vec3 uHorizon; uniform vec3 uSunDir; uniform vec3 uSunCol; uniform float uNight;
    varying vec3 vDir;
    float hash(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
    void main(){
      vec3 d = normalize(vDir);
      float h = clamp(d.y, 0.0, 1.0);
      vec3 col = mix(uHorizon, uTop, pow(h, 0.42));
      float sd = max(dot(d, uSunDir), 0.0);
      float day = 1.0 - uNight;
      // Sunlight scatters blue around the disc on Mars, the reverse of Earth.
      col += vec3(0.30, 0.48, 0.85) * pow(sd, 9.0) * 0.32 * day;
      col += uSunCol * (pow(sd, 900.0) * 9.0 + pow(sd, 60.0) * 0.5) * day;
      vec3 cell = floor(d * 380.0);
      float s = hash(cell);
      float star = step(0.9978, s) * uNight * smoothstep(0.03, 0.35, d.y);
      col += vec3(0.8, 0.85, 1.0) * star * (0.35 + 1.1 * fract(s * 91.7));
      gl_FragColor = vec4(col, 1.0);
    }`,
});
const sky = new T.Mesh(new T.SphereGeometry(1200, 32, 16), skyMat);
sky.frustumCulled = false;
scene.add(sky);

export const sun = new T.DirectionalLight(0xffffff, 3);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -55, right: 55, top: 55, bottom: -55, near: 1, far: 260 });
sun.shadow.bias = -0.0006;
sun.shadow.normalBias = 0.06;
scene.add(sun, sun.target);

const hemi = new T.HemisphereLight(0xffffff, 0xffffff, 1);
scene.add(hemi);

export const headlamp = new T.SpotLight(0xfff2dc, 0, 60, 0.55, 0.7, 1.6);
scene.add(headlamp, headlamp.target);

export const hubLight = new T.PointLight(0x7fe7ff, 0, 55, 1.7);
hubLight.position.set(0, 6, 0);
scene.add(hubLight);

const ENV = {
  day: { top: [0.17, 0.1, 0.085], hor: [0.56, 0.31, 0.19], sun: [1, 0.8, 0.6], sunI: 3.0, sky: [0.85, 0.56, 0.42], gnd: [0.34, 0.17, 0.1], hemiI: 0.62 },
  night: { top: [0.006, 0.01, 0.028], hor: [0.05, 0.036, 0.062], sun: [0.42, 0.52, 0.95], sunI: 0.75, sky: [0.16, 0.2, 0.36], gnd: [0.07, 0.035, 0.035], hemiI: 0.6 },
};
const mix3 = (a, b, t, out) => out.setRGB(lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t));

/** Blend every light and sky colour between day (0) and night (1). */
export function applyEnv(n) {
  const D = ENV.day, N = ENV.night;
  mix3(D.top, N.top, n, skyMat.uniforms.uTop.value);
  mix3(D.hor, N.hor, n, skyMat.uniforms.uHorizon.value);
  mix3(D.sun, N.sun, n, skyMat.uniforms.uSunCol.value);
  skyMat.uniforms.uNight.value = n;
  scene.fog.color.copy(skyMat.uniforms.uHorizon.value);
  mix3(D.sun, N.sun, n, sun.color);
  sun.intensity = lerp(D.sunI, N.sunI, n);
  mix3(D.sky, N.sky, n, hemi.color);
  mix3(D.gnd, N.gnd, n, hemi.groundColor);
  hemi.intensity = lerp(D.hemiI, N.hemiI, n);
  headlamp.intensity = n * 170;
  hubLight.intensity = lerp(0, 70, n);
  dust.material.color.setRGB(lerp(0.75, 0.1, n), lerp(0.5, 0.09, n), lerp(0.34, 0.1, n));
  renderer.toneMappingExposure = lerp(1.0, 1.15, n);
}

/** Keep the sky and the shadow frustum centred on whatever the camera is following. */
export function followLight(focus) {
  sky.position.copy(camera.position);
  sun.target.position.copy(focus);
  sun.position.copy(focus).addScaledVector(SUN_DIR, 120);
}

// ---------------------------------------------------------------- drifting dust

const DUST_N = 700, DUST_BOX = 70;
const dustBase = new Float32Array(DUST_N * 3);
const dustPos = new Float32Array(DUST_N * 3);
for (let i = 0; i < DUST_N * 3; i++) dustBase[i] = Math.random() * DUST_BOX;
const dustGeo = new T.BufferGeometry();
dustGeo.setAttribute('position', new T.BufferAttribute(dustPos, 3));
const dust = new T.Points(dustGeo, new T.PointsMaterial({
  color: 0xe0a070, size: 0.09, transparent: true, opacity: 0.55, depthWrite: false, sizeAttenuation: true,
}));
dust.frustumCulled = false;
scene.add(dust);

function updateDust(time) {
  const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z, half = DUST_BOX / 2;
  for (let i = 0; i < DUST_N; i++) {
    const j = i * 3;
    const wx = dustBase[j] + time * 2.2, wy = dustBase[j + 1] + Math.sin(time * 0.4 + i) * 0.6, wz = dustBase[j + 2] + time * 0.9;
    dustPos[j] = cx + ((((wx - cx) % DUST_BOX) + DUST_BOX) % DUST_BOX) - half;
    dustPos[j + 1] = cy + ((((wy - cy) % DUST_BOX) + DUST_BOX) % DUST_BOX) - half;
    dustPos[j + 2] = cz + ((((wz - cz) % DUST_BOX) + DUST_BOX) % DUST_BOX) - half;
  }
  dustGeo.attributes.position.needsUpdate = true;
}

// ---------------------------------------------------------------- particles

const PN = 1100;
const pPos = new Float32Array(PN * 3).fill(-9999);
const pCol = new Float32Array(PN * 3);
const pBase = new Float32Array(PN * 3);
const pVel = new Float32Array(PN * 3);
const pLife = new Float32Array(PN);
const pMax = new Float32Array(PN);
const pGrav = new Float32Array(PN);
const pGeo = new T.BufferGeometry();
pGeo.setAttribute('position', new T.BufferAttribute(pPos, 3));
pGeo.setAttribute('color', new T.BufferAttribute(pCol, 3));
const particles = new T.Points(pGeo, new T.PointsMaterial({
  size: 0.2, vertexColors: true, transparent: true, blending: T.AdditiveBlending, depthWrite: false, sizeAttenuation: true,
}));
particles.frustumCulled = false;
scene.add(particles);
let pNext = 0;

/** Spray `n` glowing sparks from a point. `color` is [r, g, b]; values above 1 bloom. */
export function emit(x, y, z, color, n, speed, life, grav = 5, lift = 0.4) {
  for (let k = 0; k < n; k++) {
    const i = pNext;
    pNext = (pNext + 1) % PN;
    const j = i * 3;
    pPos[j] = x; pPos[j + 1] = y; pPos[j + 2] = z;
    const th = Math.random() * Math.PI * 2, ph = Math.acos(2 * Math.random() - 1), sp = speed * rand(0.25, 1);
    pVel[j] = Math.sin(ph) * Math.cos(th) * sp;
    pVel[j + 1] = Math.cos(ph) * sp + lift * speed;
    pVel[j + 2] = Math.sin(ph) * Math.sin(th) * sp;
    pBase[j] = color[0]; pBase[j + 1] = color[1]; pBase[j + 2] = color[2];
    pLife[i] = pMax[i] = life * rand(0.5, 1);
    pGrav[i] = grav;
  }
}

function updateParticles(dt) {
  for (let i = 0; i < PN; i++) {
    if (pLife[i] <= 0) continue;
    const j = i * 3;
    pLife[i] -= dt;
    if (pLife[i] <= 0) { pPos[j + 1] = -9999; pCol[j] = pCol[j + 1] = pCol[j + 2] = 0; continue; }
    pVel[j + 1] -= pGrav[i] * dt;
    pPos[j] += pVel[j] * dt; pPos[j + 1] += pVel[j + 1] * dt; pPos[j + 2] += pVel[j + 2] * dt;
    const f = pLife[i] / pMax[i];
    pCol[j] = pBase[j] * f; pCol[j + 1] = pBase[j + 1] * f; pCol[j + 2] = pBase[j + 2] * f;
  }
  pGeo.attributes.position.needsUpdate = true;
  pGeo.attributes.color.needsUpdate = true;
}

// ---------------------------------------------------------------- tracers

const tracerGeo = new T.BoxGeometry(1, 1, 1);
const tracers = [];
for (let i = 0; i < 48; i++) {
  const mesh = new T.Mesh(tracerGeo, new T.MeshBasicMaterial({
    transparent: true, blending: T.AdditiveBlending, depthWrite: false,
  }));
  mesh.visible = false;
  mesh.frustumCulled = false;
  scene.add(mesh);
  tracers.push({ mesh, life: 0 });
}
let tracerNext = 0;

/** Draw a short-lived beam between two points. */
export function fireTracer(from, to, color, width = 0.06) {
  const tr = tracers[tracerNext];
  tracerNext = (tracerNext + 1) % tracers.length;
  const len = from.distanceTo(to);
  tr.mesh.position.copy(from).lerp(to, 0.5);
  tr.mesh.lookAt(to);
  tr.mesh.scale.set(width, width, len);
  tr.mesh.material.color.setRGB(color[0], color[1], color[2]);
  tr.mesh.visible = true;
  tr.life = tr.max = 0.085;
  tr.width = width;
}

function updateTracers(dt) {
  for (const tr of tracers) {
    if (tr.life <= 0) continue;
    tr.life -= dt;
    if (tr.life <= 0) { tr.mesh.visible = false; continue; }
    const w = tr.width * (tr.life / tr.max);
    tr.mesh.scale.x = tr.mesh.scale.y = w;
  }
}

export function updateEffects(dt, time) {
  updateDust(time);
  updateParticles(dt);
  updateTracers(dt);
}

// ---------------------------------------------------------------- post-processing and quality

const composer = new EffectComposer(renderer, new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, samples: 4 }));
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new T.Vector2(256, 256), 0.42, 0.5, 1.0);
composer.addPass(bloom);
composer.addPass(new OutputPass());

let quality = 0; // 0 = full; each step up trades looks for speed
function pixelRatio() {
  const dpr = window.devicePixelRatio || 1;
  return quality === 0 ? Math.min(dpr, 1.5) : quality < 3 ? Math.min(dpr, 1) : 0.75;
}

export function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / Math.max(1, h);
  camera.fov = camera.aspect < 1 ? 76 : 62; // a tall phone screen needs a wider lens
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(pixelRatio());
  renderer.setSize(w, h, false);
  composer.setPixelRatio(pixelRatio());
  composer.setSize(w, h);
}
window.addEventListener('resize', resize);
resize();

let fpsTime = 0, fpsFrames = 0;
/** Step the quality down when the frame rate stays low, so weak GPUs still get a playable game. */
export function watchFrameRate(dt) {
  if (window.__rfFixedQuality || quality >= 3 || dt > 0.25) return;
  fpsTime += dt;
  fpsFrames++;
  if (fpsTime < 2.5) return;
  const fps = fpsFrames / fpsTime;
  fpsTime = 0;
  fpsFrames = 0;
  if (fps >= 30) return;
  quality++;
  if (quality >= 3) {
    renderer.shadowMap.enabled = false;
    sun.castShadow = false;
  }
  resize();
}

export function render() {
  if (quality >= 2) renderer.render(scene, camera);
  else composer.render();
}
