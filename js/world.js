// The stage: renderer, sky, sun and moon, terrain, rocks, dust, particles and the final image pass.

import * as T from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { clamp, lerp, smooth, fbm, rand, seeded } from './util.js';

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

// ---------------------------------------------------------------- procedural ground textures

function mulberry(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fractal noise that repeats seamlessly across a `size` x `size` tile. */
function tileNoise(size, period, octaves, seed) {
  const out = new Float32Array(size * size);
  const rng = mulberry(seed);
  let amp = 0.5, total = 0;
  for (let o = 0; o < octaves; o++) {
    const p = period << o;
    const grid = new Float32Array(p * p);
    for (let i = 0; i < grid.length; i++) grid[i] = rng();
    const k = p / size;
    for (let y = 0; y < size; y++) {
      const gy = y * k, iy = Math.floor(gy), fy = gy - iy, v = fy * fy * (3 - 2 * fy);
      const y0 = (iy % p) * p, y1 = ((iy + 1) % p) * p;
      for (let x = 0; x < size; x++) {
        const gx = x * k, ix = Math.floor(gx), fx = gx - ix, u = fx * fx * (3 - 2 * fx);
        const x0 = ix % p, x1 = (ix + 1) % p;
        const a = grid[y0 + x0], b = grid[y0 + x1], c = grid[y1 + x0], d = grid[y1 + x1];
        out[y * size + x] += amp * (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v);
      }
    }
    total += amp;
    amp *= 0.5;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

function dataTexture(bytes, size, srgb) {
  const tex = new T.DataTexture(bytes, size, size, T.RGBAFormat);
  tex.wrapS = tex.wrapT = T.RepeatWrapping;
  tex.magFilter = T.LinearFilter;
  tex.minFilter = T.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  if (srgb) tex.colorSpace = T.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Wind-rippled sand with scattered pebbles: a colour tint map and a matching normal map. */
function groundTextures() {
  const N = 512;
  const base = tileNoise(N, 4, 6, 11);
  const warp = tileNoise(N, 2, 3, 23);
  const patch = tileNoise(N, 3, 3, 37);
  const tone = tileNoise(N, 8, 5, 51);
  const height = new Float32Array(N * N);
  const pebble = new Float32Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = y * N + x;
      const ripple = Math.sin((x * 13 + y * 5) / N * Math.PI * 2 + warp[i] * 9);
      height[i] = base[i] * 0.75 + ripple * 0.055 * smooth(0.45, 0.7, patch[i]);
    }
  }
  const rng = mulberry(77);
  for (let k = 0; k < 130; k++) {
    const cx = rng() * N, cy = rng() * N, r = 1.5 + rng() * rng() * 7, hgt = 0.05 + r * 0.012;
    for (let dy = -Math.ceil(r); dy <= r; dy++) {
      for (let dx = -Math.ceil(r); dx <= r; dx++) {
        const d = Math.hypot(dx, dy) / r;
        if (d >= 1) continue;
        const i = (((cy + dy) | 0) + N) % N * N + (((cx + dx) | 0) + N) % N;
        const dome = Math.sqrt(1 - d * d);
        height[i] += hgt * dome;
        pebble[i] = Math.max(pebble[i], smooth(1, 0.6, d));
      }
    }
  }
  const tint = new Uint8Array(N * N * 4), normal = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = y * N + x;
      const hx = height[y * N + ((x + N - 1) % N)] - height[y * N + ((x + 1) % N)];
      const hy = height[((y + N - 1) % N) * N + x] - height[((y + 1) % N) * N + x];
      const nx = hx * 20, ny = hy * 20, inv = 1 / Math.hypot(nx, ny, 1);
      normal[i * 4] = (nx * inv * 0.5 + 0.5) * 255;
      normal[i * 4 + 1] = (ny * inv * 0.5 + 0.5) * 255;
      normal[i * 4 + 2] = (inv * 0.5 + 0.5) * 255;
      normal[i * 4 + 3] = 255;
      const v = clamp(0.74 + (tone[i] - 0.5) * 0.45 + (base[i] - 0.5) * 0.3 - pebble[i] * 0.1, 0.25, 1);
      tint[i * 4] = v * 255;
      tint[i * 4 + 1] = v * (0.97 - pebble[i] * 0.05) * 255;
      tint[i * 4 + 2] = v * (0.93 - pebble[i] * 0.06) * 255;
      tint[i * 4 + 3] = 255;
    }
  }
  return { tint: dataTexture(tint, N, true), normal: dataTexture(normal, N, false) };
}
const ground = groundTextures();

// ---------------------------------------------------------------- terrain

export const WORLD_RADIUS = 135; // how far the player may walk from the hub
const TSIZE = 720;
const TSEG = 320;
const CELL = TSIZE / TSEG;

const CRATERS = [
  { x: 58, z: -44, r: 17, d: 3.6 },
  { x: -72, z: 30, r: 23, d: 5.0 },
  { x: 22, z: 96, r: 14, d: 3.0 },
  { x: -46, z: -88, r: 19, d: 4.2 },
  { x: 104, z: 42, r: 21, d: 4.6 },
  { x: -112, z: -30, r: 12, d: 2.6 },
  { x: 70, z: -112, r: 26, d: 5.5 },
];

function terrainGen(x, z) {
  const d = Math.hypot(x, z);
  const hills = fbm(x * 0.011 + 10, z * 0.011 + 20, 5) * 2 - 1;
  const ripple = Math.sin(x * 0.07 + fbm(x * 0.02, z * 0.02, 2) * 6) * 0.5;
  const open = smooth(16, 62, d); // the landing site near the hub stays flat
  let y = (hills * 5.5 + ripple * 0.7) * open;
  const rim = smooth(150, 300, d); // the basin wall that hides the edge of the world
  if (rim > 0) {
    const ridged = 1 - Math.abs(fbm(x * 0.012 + 80, z * 0.012 + 40, 4) * 2 - 1);
    y += rim * rim * (48 + 46 * fbm(x * 0.008 + 50, z * 0.008 + 50, 3)) * (0.55 + 0.45 * ridged);
  }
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
const ROW = TSEG + 1;
const heights = new Float32Array(tpos.count);
for (let i = 0; i < tpos.count; i++) {
  heights[i] = terrainGen(tpos.getX(i), tpos.getZ(i));
  tpos.setY(i, heights[i]);
}
{
  // Colour by what the ground would be made of: pale dust on flats, darker sand in patches, bare rock on slopes.
  const tcol = new Float32Array(tpos.count * 3);
  for (let i = 0; i < tpos.count; i++) {
    const x = tpos.getX(i), z = tpos.getZ(i), y = heights[i];
    const ix = i % ROW, iz = (i / ROW) | 0;
    const hx = heights[iz * ROW + Math.min(TSEG, ix + 1)] - heights[iz * ROW + Math.max(0, ix - 1)];
    const hz = heights[Math.min(TSEG, iz + 1) * ROW + ix] - heights[Math.max(0, iz - 1) * ROW + ix];
    const slope = Math.hypot(hx, hz) / (2 * CELL);
    const rocky = smooth(0.28, 0.7, slope);
    const dusty = clamp(fbm(x * 0.045 + 7, z * 0.045 + 3, 3) * 1.25 - 0.1 + y * 0.012, 0, 1);
    const basalt = smooth(0.5, 0.72, fbm(x * 0.009 + 31, z * 0.009 + 17, 3));
    const pit = y < -0.5 ? clamp(-y * 0.06, 0, 0.28) : 0;
    let r = lerp(0.7, 1.0, dusty), g = lerp(0.31, 0.53, dusty), b = lerp(0.17, 0.3, dusty);
    r = lerp(r, 0.4, basalt * 0.7); g = lerp(g, 0.21, basalt * 0.7); b = lerp(b, 0.15, basalt * 0.7);
    r = lerp(r, 0.33, rocky); g = lerp(g, 0.17, rocky); b = lerp(b, 0.12, rocky);
    tcol[i * 3] = r * (1 - pit); tcol[i * 3 + 1] = g * (1 - pit); tcol[i * 3 + 2] = b * (1 - pit);
  }
  tgeo.setAttribute('color', new T.BufferAttribute(tcol, 3));
}
tgeo.computeVertexNormals();

/** Ground height at any point, read from the same grid the mesh is built from. */
export function heightAt(x, z) {
  const gx = clamp((x + TSIZE / 2) / CELL, 0, TSEG - 0.001);
  const gz = clamp((z + TSIZE / 2) / CELL, 0, TSEG - 0.001);
  const ix = Math.floor(gx), iz = Math.floor(gz);
  const fx = gx - ix, fz = gz - iz;
  const a = heights[iz * ROW + ix], b = heights[iz * ROW + ix + 1];
  const c = heights[(iz + 1) * ROW + ix], d = heights[(iz + 1) * ROW + ix + 1];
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

ground.tint.repeat.set(120, 120);
ground.normal.repeat.set(120, 120);
const groundMat = new T.MeshStandardMaterial({
  vertexColors: true, roughness: 0.94, metalness: 0,
  map: ground.tint, normalMap: ground.normal, normalScale: new T.Vector2(1.25, 1.25),
});
// Sample the tint at three sizes so the tile never reads as a repeating pattern.
groundMat.onBeforeCompile = (shader) => {
  shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
    #ifdef USE_MAP
      vec4 sampledDiffuseColor = texture2D( map, vMapUv );
      vec3 mid = texture2D( map, vMapUv * 0.37 + 0.11 ).rgb;
      vec3 macro = texture2D( map, vMapUv * 0.071 + 0.31 ).rgb;
      sampledDiffuseColor.rgb *= mix( vec3( 1.0 ), mid * macro * 2.6, 0.7 );
      diffuseColor *= sampledDiffuseColor;
    #endif`);
};
const terrain = new T.Mesh(tgeo, groundMat);
terrain.receiveShadow = true;
scene.add(terrain);

// ---------------------------------------------------------------- rocks

/** Boulders big enough to walk into: { x, z, r }. */
export const boulders = [];

{
  const rockTint = ground.tint.clone();
  rockTint.repeat.set(2, 2);
  rockTint.needsUpdate = true;
  const rockNormal = ground.normal.clone();
  rockNormal.repeat.set(2, 2);
  rockNormal.needsUpdate = true;
  const rockMat = new T.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.88, map: rockTint, normalMap: rockNormal, normalScale: new T.Vector2(1.6, 1.6),
  });

  const shapes = [0, 1, 2].map((seed) => {
    const geo = new T.SphereGeometry(1, 10, 8);
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const n = fbm(x * 1.4 + seed * 9.1 + z * 0.7, y * 1.6 + z * 1.3 + seed * 4.3, 3);
      const k = 0.55 + 0.9 * n;
      p.setXYZ(i, x * k, y * k * (y < 0 ? 0.4 : 0.8), z * k);
    }
    geo.computeVertexNormals();
    return geo;
  });

  // The rocks are scattered from a fixed seed: the same Mars on every visit, so a boulder is where it was.
  const rnd = seeded(20350);
  const rr = (a, b) => a + rnd() * (b - a);
  const PER = 240;
  const m = new T.Matrix4(), q = new T.Quaternion(), e = new T.Euler(), s = new T.Vector3(), v = new T.Vector3(), col = new T.Color();
  for (const geo of shapes) {
    const mesh = new T.InstancedMesh(geo, rockMat, PER);
    for (let i = 0; i < PER; i++) {
      const a = rnd() * Math.PI * 2;
      const r = 13 + Math.pow(rnd(), 0.7) * 260;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const big = rnd() < 0.07 && r > 34;
      const k = big ? rr(1.3, 3.0) : rnd() < 0.3 ? rr(0.5, 1.1) : rr(0.14, 0.5);
      s.set(k * rr(0.75, 1.3), k * rr(0.6, 1.1), k * rr(0.75, 1.3));
      e.set(rr(-0.3, 0.3), rr(0, 6.28), rr(-0.3, 0.3));
      q.setFromEuler(e);
      v.set(x, heightAt(x, z) - s.y * 0.08, z);
      m.compose(v, q, s);
      mesh.setMatrixAt(i, m);
      const shade = rr(0.6, 1.15), dusty = rnd() < 0.3 ? 0.35 : 0;
      col.setRGB(lerp(0.46, 0.8, dusty) * shade, lerp(0.25, 0.42, dusty) * shade, lerp(0.18, 0.25, dusty) * shade);
      mesh.setColorAt(i, col);
      if (big && r < WORLD_RADIUS + 8) boulders.push({ x, z, r: Math.min(s.x, s.z) * 0.78 });
    }
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
  }

  const pebbleGeo = new T.IcosahedronGeometry(1, 0);
  const PEBBLES = 2600;
  const pebbles = new T.InstancedMesh(pebbleGeo, new T.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, flatShading: true }), PEBBLES);
  for (let i = 0; i < PEBBLES; i++) {
    const a = rnd() * Math.PI * 2, r = 6 + Math.pow(rnd(), 0.8) * 170;
    const x = Math.cos(a) * r, z = Math.sin(a) * r, k = rr(0.03, 0.12);
    s.set(k * rr(0.7, 1.4), k * rr(0.5, 0.9), k * rr(0.7, 1.4));
    e.set(rr(0, 6.28), rr(0, 6.28), 0);
    q.setFromEuler(e);
    v.set(x, heightAt(x, z) + s.y * 0.3, z);
    m.compose(v, q, s);
    pebbles.setMatrixAt(i, m);
    const shade = rr(0.5, 1.1);
    col.setRGB(0.42 * shade, 0.23 * shade, 0.17 * shade);
    pebbles.setColorAt(i, col);
  }
  pebbles.receiveShadow = true;
  scene.add(pebbles);
}

// ---------------------------------------------------------------- sky

const sunDir = new T.Vector3(0, 1, 0);
const moonDir = new T.Vector3(0.42, 0.62, 0.66).normalize();
const lightDir = new T.Vector3(0, 1, 0);

const skyUniforms = {
  uZenith: { value: new T.Color() }, uHorizon: { value: new T.Color() }, uGround: { value: new T.Color() },
  uSunDir: { value: sunDir }, uSunCol: { value: new T.Color() }, uMoonDir: { value: moonDir },
  uNight: { value: 0 }, uDay: { value: 1 }, uBlue: { value: 0 }, uSunUp: { value: 1 }, uTime: { value: 0 },
};
const skyVertex = `
  varying vec3 vDir;
  void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const skyFragment = `
  uniform vec3 uZenith; uniform vec3 uHorizon; uniform vec3 uGround;
  uniform vec3 uSunDir; uniform vec3 uSunCol; uniform vec3 uMoonDir;
  uniform float uNight; uniform float uDay; uniform float uBlue; uniform float uSunUp; uniform float uTime; uniform float uDisc;
  varying vec3 vDir;
  float hash3(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float hash2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vnoise(vec2 p){
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash2(i), hash2(i + vec2(1.0, 0.0)), f.x), mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 7.1; a *= 0.5; } return s; }
  void main(){
    vec3 d = normalize(vDir);
    float h = max(d.y, 0.0);
    vec3 col = mix(uHorizon, uZenith, pow(h, 0.38));
    float sd = max(dot(d, uSunDir), 0.0);
    // Airborne dust scatters light forward, so the sky brightens toward the sun.
    col += uSunCol * (pow(sd, 3.0) * 0.10 + pow(sd, 14.0) * 0.22) * uDay;
    // On Mars the glow around a low sun is blue, the reverse of an Earth sunset.
    col += vec3(0.20, 0.38, 0.80) * (pow(sd, 7.0) * 0.45 + pow(sd, 48.0) * 0.7) * uBlue;
    // Thin high dust, drifting.
    vec2 cuv = d.xz / (h + 0.22);
    float wisps = fbm(cuv * 1.6 + vec2(uTime * 0.004, 0.0));
    col *= 1.0 + (wisps - 0.5) * 0.45 * smoothstep(0.0, 0.25, d.y) * (0.35 + 0.65 * uDay);
    if (uDisc > 0.5) {
      col += mix(vec3(0.75, 0.85, 1.0), uSunCol, 0.5) * smoothstep(0.99988, 0.99996, sd) * 40.0 * uSunUp;
      vec3 p = d * 260.0; vec3 ip = floor(p); float hs = hash3(ip);
      vec3 jitter = (vec3(fract(hs * 13.1), fract(hs * 71.7), fract(hs * 37.3)) - 0.5) * 0.5;
      float star = step(0.986, hs) * smoothstep(0.3, 0.0, length(fract(p) - 0.5 - jitter));
      float twinkle = 0.75 + 0.25 * sin(uTime * 3.0 + hs * 90.0);
      col += vec3(0.85, 0.9, 1.0) * star * (0.25 + 3.0 * fract(hs * 57.3)) * twinkle * uNight * smoothstep(0.0, 0.2, d.y);
      float band = exp(-pow(dot(d, normalize(vec3(0.35, 0.5, 0.8))), 2.0) * 14.0);
      col += vec3(0.35, 0.4, 0.6) * band * (0.3 + 0.7 * fbm(d.xz * 6.0 + d.y * 3.0)) * 0.07 * uNight;
      float md = dot(d, uMoonDir);
      col += vec3(0.9, 0.86, 0.8) * smoothstep(0.99972, 0.99984, md) * (0.6 + 0.4 * vnoise(d.xy * 900.0)) * 1.8 * uNight;
      col += vec3(0.3, 0.36, 0.5) * pow(max(md, 0.0), 500.0) * 0.2 * uNight;
    }
    col = mix(col, uGround, smoothstep(0.0, -0.12, d.y));
    gl_FragColor = vec4(col, 1.0);
  }`;
function skyMaterial(disc) {
  return new T.ShaderMaterial({
    side: T.BackSide, depthWrite: false, fog: false,
    uniforms: { ...skyUniforms, uDisc: { value: disc } },
    vertexShader: skyVertex, fragmentShader: skyFragment,
  });
}
const sky = new T.Mesh(new T.SphereGeometry(1200, 48, 24), skyMaterial(1));
sky.frustumCulled = false;
scene.add(sky);

// A copy of the sky without the sun disc or stars, rendered into a reflection map for metal and glass.
const envScene = new T.Scene();
envScene.add(new T.Mesh(new T.SphereGeometry(40, 32, 16), skyMaterial(0)));
const pmrem = new T.PMREMGenerator(renderer);
let envTarget = null, envDay = -1, envNight = -1, envOn = true;
function refreshEnvMap(dayT, night) {
  if (!envOn || (Math.abs(dayT - envDay) < 0.04 && Math.abs(night - envNight) < 0.08)) return;
  envDay = dayT;
  envNight = night;
  const next = pmrem.fromScene(envScene, 0, 0.1, 100, { size: 128 });
  scene.environment = next.texture;
  if (envTarget) envTarget.dispose();
  envTarget = next;
}
scene.environmentIntensity = 0.4;

// ---------------------------------------------------------------- light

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

const hubLight = new T.PointLight(0x7fe7ff, 0, 55, 1.7);
hubLight.position.set(0, 6, 0);
scene.add(hubLight);

const flashLight = new T.PointLight(0xffb454, 0, 22, 1.8);
scene.add(flashLight);
/** A brief burst of light, for muzzle flashes and explosions. */
export function flash(x, y, z, color, intensity) {
  flashLight.position.set(x, y, z);
  flashLight.color.setRGB(color[0], color[1], color[2]);
  flashLight.intensity = Math.max(flashLight.intensity, intensity);
}

const C = {
  horDay: [0.6, 0.36, 0.22], horLow: [0.36, 0.215, 0.165], horNight: [0.035, 0.03, 0.045],
  zenDay: [0.2, 0.125, 0.1], zenLow: [0.06, 0.055, 0.07], zenNight: [0.004, 0.006, 0.016],
  sunHigh: [1, 0.85, 0.7], sunLow: [1, 0.52, 0.3], moon: [0.42, 0.52, 0.95],
  skyDay: [0.85, 0.58, 0.42], skyLow: [0.5, 0.36, 0.34], skyNight: [0.16, 0.2, 0.36],
  gndDay: [0.34, 0.17, 0.1], gndNight: [0.07, 0.035, 0.035],
  puffDay: [1.0, 0.85, 0.72], puffLow: [0.62, 0.4, 0.3], puffNight: [0.1, 0.11, 0.17],
};
const _c1 = [0, 0, 0], _c2 = [0, 0, 0];
const mix = (a, b, t, out) => { out[0] = lerp(a[0], b[0], t); out[1] = lerp(a[1], b[1], t); out[2] = lerp(a[2], b[2], t); return out; };
const put = (color, v) => color.setRGB(v[0], v[1], v[2]);

// ---------------------------------------------------------------- particles

const pointVertex = `
  attribute vec4 aColor; attribute float aSize;
  uniform float uScale; uniform float uFogDensity;
  varying vec4 vColor; varying float vFog;
  void main(){
    vColor = aColor;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = min(aSize * uScale / max(0.2, -mv.z), 420.0);
    float fd = uFogDensity * mv.z;
    vFog = exp(-fd * fd);
  }`;
const pointScale = { value: 600 };
const pointFog = { value: scene.fog.density };

// Sparks add light; dust is lit by the sky and fades into the haze.
const sparkMat = new T.ShaderMaterial({
  uniforms: { uScale: pointScale, uFogDensity: pointFog },
  vertexShader: pointVertex, transparent: true, depthWrite: false, blending: T.AdditiveBlending,
  fragmentShader: `
    varying vec4 vColor; varying float vFog;
    void main(){
      float a = smoothstep(1.0, 0.0, length(gl_PointCoord - 0.5) * 2.0);
      gl_FragColor = vec4(vColor.rgb * a * a * vColor.a * vFog, 1.0);
    }`,
});
const dustMat = new T.ShaderMaterial({
  uniforms: { uScale: pointScale, uFogDensity: pointFog, uLight: { value: new T.Color(1, 1, 1) }, uFogColor: { value: new T.Color() } },
  vertexShader: pointVertex, transparent: true, depthWrite: false,
  fragmentShader: `
    uniform vec3 uLight; uniform vec3 uFogColor;
    varying vec4 vColor; varying float vFog;
    void main(){
      float a = smoothstep(1.0, 0.15, length(gl_PointCoord - 0.5) * 2.0);
      gl_FragColor = vec4(mix(uFogColor, vColor.rgb * uLight, vFog), a * vColor.a);
    }`,
});

function makePool(count, material, order) {
  const p = {
    count, next: 0,
    pos: new Float32Array(count * 3).fill(-9999), col: new Float32Array(count * 4), size: new Float32Array(count),
    vel: new Float32Array(count * 3), life: new Float32Array(count), max: new Float32Array(count),
    s0: new Float32Array(count), s1: new Float32Array(count), a0: new Float32Array(count),
    grav: new Float32Array(count), drag: new Float32Array(count),
  };
  p.geo = new T.BufferGeometry();
  p.geo.setAttribute('position', new T.BufferAttribute(p.pos, 3));
  p.geo.setAttribute('aColor', new T.BufferAttribute(p.col, 4));
  p.geo.setAttribute('aSize', new T.BufferAttribute(p.size, 1));
  const points = new T.Points(p.geo, material);
  points.frustumCulled = false;
  points.renderOrder = order;
  scene.add(points);
  return p;
}
const sparks = makePool(1200, sparkMat, 3);
const dust = makePool(700, dustMat, 2);

function spawn(p, x, y, z, vx, vy, vz, r, g, b, alpha, s0, s1, life, grav, drag) {
  const i = p.next;
  p.next = (p.next + 1) % p.count;
  const j = i * 3, c = i * 4;
  p.pos[j] = x; p.pos[j + 1] = y; p.pos[j + 2] = z;
  p.vel[j] = vx; p.vel[j + 1] = vy; p.vel[j + 2] = vz;
  p.col[c] = r; p.col[c + 1] = g; p.col[c + 2] = b; p.col[c + 3] = 0;
  p.life[i] = p.max[i] = life;
  p.s0[i] = s0; p.s1[i] = s1; p.a0[i] = alpha; p.grav[i] = grav; p.drag[i] = drag;
}

function stepPool(p, dt, soft) {
  for (let i = 0; i < p.count; i++) {
    if (p.life[i] <= 0) continue;
    const j = i * 3;
    p.life[i] -= dt;
    if (p.life[i] <= 0) { p.pos[j + 1] = -9999; p.col[i * 4 + 3] = 0; continue; }
    const k = Math.max(0, 1 - p.drag[i] * dt);
    p.vel[j] *= k; p.vel[j + 1] = p.vel[j + 1] * k - p.grav[i] * dt; p.vel[j + 2] *= k;
    p.pos[j] += p.vel[j] * dt; p.pos[j + 1] += p.vel[j + 1] * dt; p.pos[j + 2] += p.vel[j + 2] * dt;
    const f = p.life[i] / p.max[i];
    p.size[i] = lerp(p.s1[i], p.s0[i], f);
    p.col[i * 4 + 3] = p.a0[i] * (soft ? Math.min(1, (1 - f) * 7) * f : f);
  }
  p.geo.attributes.position.needsUpdate = true;
  p.geo.attributes.aColor.needsUpdate = true;
  p.geo.attributes.aSize.needsUpdate = true;
}

/** Spray `n` glowing sparks from a point. `color` is [r, g, b]; values above 1 bloom. */
export function emit(x, y, z, color, n, speed, life, grav = 5, lift = 0.4) {
  for (let k = 0; k < n; k++) {
    const th = Math.random() * Math.PI * 2, ph = Math.acos(2 * Math.random() - 1), sp = speed * rand(0.25, 1);
    spawn(sparks, x, y, z,
      Math.sin(ph) * Math.cos(th) * sp, Math.cos(ph) * sp + lift * speed, Math.sin(ph) * Math.sin(th) * sp,
      color[0], color[1], color[2], 1, rand(0.12, 0.24), 0.04, life * rand(0.5, 1), grav, 0.6);
  }
}

const DUST_TINT = [0.62, 0.36, 0.23];
/** Kick up `n` soft clouds of dust. `size` is the starting width in metres; they swell and fade. */
export function puff(x, y, z, n, spread, size, life, opts = {}) {
  const tint = opts.tint || DUST_TINT, alpha = opts.alpha ?? 0.32, rise = opts.rise ?? 0.5;
  for (let k = 0; k < n; k++) {
    const a = Math.random() * Math.PI * 2, sp = spread * rand(0.2, 1), shade = rand(0.8, 1.1);
    spawn(dust, x + Math.cos(a) * size * 0.3, y + rand(0, size * 0.3), z + Math.sin(a) * size * 0.3,
      Math.cos(a) * sp + (opts.vx || 0), rise * rand(0.4, 1.2), Math.sin(a) * sp + (opts.vz || 0),
      tint[0] * shade, tint[1] * shade, tint[2] * shade, alpha * rand(0.6, 1),
      size * rand(0.7, 1.1), size * rand(2.4, 3.6), life * rand(0.7, 1.2), opts.grav ?? -0.05, 1.4);
  }
}

// Fine dust hanging in the air around the camera.
const MOTES = 600, MOTE_BOX = 60;
const moteBase = new Float32Array(MOTES * 3);
for (let i = 0; i < MOTES * 3; i++) moteBase[i] = Math.random() * MOTE_BOX;
const moteGeo = new T.BufferGeometry();
const motePos = new Float32Array(MOTES * 3);
const moteCol = new Float32Array(MOTES * 4);
const moteSize = new Float32Array(MOTES);
for (let i = 0; i < MOTES; i++) {
  moteCol.set([0.75, 0.5, 0.36, rand(0.25, 0.6)], i * 4);
  moteSize[i] = rand(0.03, 0.09);
}
moteGeo.setAttribute('position', new T.BufferAttribute(motePos, 3));
moteGeo.setAttribute('aColor', new T.BufferAttribute(moteCol, 4));
moteGeo.setAttribute('aSize', new T.BufferAttribute(moteSize, 1));
const motes = new T.Points(moteGeo, dustMat);
motes.frustumCulled = false;
motes.renderOrder = 1;
scene.add(motes);

const WIND_X = 2.4, WIND_Z = 1.0;
let driftTimer = 0;
function updateAir(dt, time) {
  const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z, half = MOTE_BOX / 2;
  for (let i = 0; i < MOTES; i++) {
    const j = i * 3;
    const wx = moteBase[j] + time * WIND_X, wy = moteBase[j + 1] + Math.sin(time * 0.4 + i) * 0.6, wz = moteBase[j + 2] + time * WIND_Z;
    motePos[j] = cx + ((((wx - cx) % MOTE_BOX) + MOTE_BOX) % MOTE_BOX) - half;
    motePos[j + 1] = cy + ((((wy - cy) % MOTE_BOX) + MOTE_BOX) % MOTE_BOX) - half;
    motePos[j + 2] = cz + ((((wz - cz) % MOTE_BOX) + MOTE_BOX) % MOTE_BOX) - half;
  }
  moteGeo.attributes.position.needsUpdate = true;

  // Low sheets of dust sliding across the ground on the wind.
  driftTimer -= dt;
  if (driftTimer <= 0) {
    driftTimer = 0.11;
    const a = Math.random() * Math.PI * 2, r = rand(8, 55);
    const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
    puff(x, heightAt(x, z) + 0.25, z, 1, 0.3, rand(1.4, 2.6), rand(4, 7), {
      alpha: 0.085, rise: 0.12, vx: WIND_X * rand(1.2, 2.4), vz: WIND_Z * rand(1.2, 2.4),
    });
  }
}

// ---------------------------------------------------------------- environment

/**
 * Place the sun and set every light and sky colour.
 * `dayT` runs 0 (sunrise) to 1 (sunset); `night` runs 0 (day) to 1 (full night).
 */
export function setEnvironment(dayT, night, time) {
  const phi = lerp(0.13, Math.PI - 0.05, dayT);
  sunDir.set(Math.cos(phi), Math.sin(phi) * 0.8, -0.45).normalize();
  const high = smooth(0.04, 0.5, sunDir.y); // 0 with the sun on the horizon, 1 with it overhead
  const up = smooth(-0.01, 0.1, sunDir.y);
  const U = skyUniforms;

  put(U.uHorizon.value, mix(mix(C.horLow, C.horDay, high, _c1), C.horNight, night, _c2));
  put(U.uZenith.value, mix(mix(C.zenLow, C.zenDay, high, _c1), C.zenNight, night, _c2));
  const sunCol = mix(C.sunLow, C.sunHigh, high, _c1);
  put(U.uSunCol.value, sunCol);
  U.uNight.value = night;
  U.uDay.value = up * (1 - night) * (0.3 + 0.7 * high);
  U.uBlue.value = up * (1 - night) * (1 - high);
  U.uSunUp.value = up * (1 - night);
  U.uTime.value = time;
  scene.fog.color.copy(U.uHorizon.value);

  // One shadow-casting light plays both sun and moon: it fades to black at dusk, jumps, and fades back in.
  const sunPower = 3.3 * (0.22 + 0.78 * high) * up;
  if (night < 0.5) {
    lightDir.copy(sunDir);
    put(sun.color, sunCol);
    sun.intensity = sunPower * (1 - night * 2);
  } else {
    lightDir.copy(moonDir);
    put(sun.color, C.moon);
    sun.intensity = 0.8 * (night * 2 - 1);
  }
  const daylight = (0.35 + 0.65 * high) * (1 - night);
  U.uGround.value.setRGB(0.3 * daylight + 0.012, 0.16 * daylight + 0.01, 0.1 * daylight + 0.014);

  put(hemi.color, mix(mix(C.skyLow, C.skyDay, high, _c1), C.skyNight, night, _c2));
  put(hemi.groundColor, mix(C.gndDay, C.gndNight, night, _c2));
  hemi.intensity = lerp(lerp(0.36, 0.5, high), 0.5, night);

  headlamp.intensity = night * 170;
  hubLight.intensity = lerp(0, 70, night);
  renderer.toneMappingExposure = lerp(lerp(1.15, 0.86, high), 1.2, night);

  put(dustMat.uniforms.uLight.value, mix(mix(C.puffLow, C.puffDay, high, _c1), C.puffNight, night, _c2));
  dustMat.uniforms.uFogColor.value.copy(scene.fog.color);
  refreshEnvMap(dayT, night);
}

/** Keep the sky and the shadow frustum centred on whatever the camera is following. */
export function followLight(focus) {
  sky.position.copy(camera.position);
  sun.target.position.copy(focus);
  sun.position.copy(focus).addScaledVector(lightDir, 120);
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

export function updateEffects(dt, time) {
  updateAir(dt, time);
  stepPool(sparks, dt, false);
  stepPool(dust, dt, true);
  for (const tr of tracers) {
    if (tr.life <= 0) continue;
    tr.life -= dt;
    if (tr.life <= 0) { tr.mesh.visible = false; continue; }
    tr.mesh.scale.x = tr.mesh.scale.y = tr.width * (tr.life / tr.max);
  }
  flashLight.intensity *= Math.max(0, 1 - dt * 22);
  if (flashLight.intensity < 0.05) flashLight.intensity = 0;
}

// ---------------------------------------------------------------- final image

// A camera-like finish: darkened corners, a little colour fringing at the edges, and fine grain.
const gradeShader = {
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uTime; varying vec2 vUv;
    float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main(){
      vec2 c = vUv - 0.5;
      float r2 = dot(c, c);
      vec2 shift = c * r2 * 0.011;
      vec3 col = vec3(texture2D(tDiffuse, vUv + shift).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv - shift).b);
      col *= mix(1.0, 0.5, smoothstep(0.12, 0.62, r2));
      float luma = dot(col, vec3(0.299, 0.587, 0.114));
      col = mix(vec3(luma), col, 1.06);
      col += (hash(vUv * vec2(1387.0, 911.0) + fract(uTime) * 61.0) - 0.5) * 0.04 * (1.0 - luma * 0.6);
      gl_FragColor = vec4(col, 1.0);
    }`,
};

const composer = new EffectComposer(renderer, new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, samples: 4 }));
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new T.Vector2(256, 256), 0.42, 0.5, 1.0);
composer.addPass(bloom);
composer.addPass(new OutputPass());
const grade = new ShaderPass(gradeShader);
composer.addPass(grade);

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
  // Particle sizes are in metres; this converts them to pixels for the current lens.
  pointScale.value = renderer.domElement.height / (2 * Math.tan(camera.fov * Math.PI / 360));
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
  if (quality >= 2) envOn = false;
  if (quality >= 3) {
    renderer.shadowMap.enabled = false;
    sun.castShadow = false;
  }
  resize();
}

export function render(time) {
  if (quality >= 2) { renderer.render(scene, camera); return; }
  grade.uniforms.uTime.value = time;
  composer.render();
}
