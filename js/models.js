// Everything you can see that is not terrain, built from primitives.
// Models face -Z, so `rotation.y = yaw` turns them the same way the camera turns.

import * as T from 'three';

const std = (color, roughness, metalness) => new T.MeshStandardMaterial({ color, roughness, metalness });

/** Hull plating: panel seams, rivets and wind-blown dust staining, drawn once onto a canvas. */
function panelTexture() {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = '#e9e4dc';
  g.fillRect(0, 0, size, size);
  for (let i = 0; i < 900; i++) {
    const v = 205 + Math.random() * 45;
    g.fillStyle = `rgba(${v},${v - 6},${v - 14},0.25)`;
    g.fillRect(Math.random() * size, Math.random() * size, 2 + Math.random() * 26, 1 + Math.random() * 3);
  }
  // Dust settles at the bottom of each plate and streaks downward.
  const stain = g.createLinearGradient(0, 0, 0, size);
  stain.addColorStop(0, 'rgba(160,84,48,0)');
  stain.addColorStop(0.6, 'rgba(160,84,48,0.06)');
  stain.addColorStop(1, 'rgba(150,76,42,0.5)');
  g.fillStyle = stain;
  g.fillRect(0, 0, size, size);
  for (let i = 0; i < 70; i++) {
    const x = Math.random() * size, h = 60 + Math.random() * 220;
    const streak = g.createLinearGradient(0, size - h, 0, size);
    streak.addColorStop(0, 'rgba(140,72,40,0)');
    streak.addColorStop(1, 'rgba(140,72,40,0.28)');
    g.fillStyle = streak;
    g.fillRect(x, size - h, 2 + Math.random() * 7, h);
  }
  g.strokeStyle = 'rgba(40,36,34,0.75)';
  g.lineWidth = 3;
  for (const y of [0, 170, 340]) { g.beginPath(); g.moveTo(0, y + 1.5); g.lineTo(size, y + 1.5); g.stroke(); }
  for (let row = 0; row < 3; row++) {
    for (let k = 0; k < 4; k++) {
      const x = (k * 128 + row * 47) % size;
      g.beginPath(); g.moveTo(x + 1.5, row * 170); g.lineTo(x + 1.5, row * 170 + 170); g.stroke();
      g.fillStyle = 'rgba(60,55,52,0.7)';
      for (const [dx, dy] of [[10, 10], [118, 10], [10, 160], [118, 160]]) {
        g.beginPath(); g.arc((x + dx) % size, row * 170 + dy, 2.4, 0, Math.PI * 2); g.fill();
      }
    }
  }
  const tex = new T.CanvasTexture(c);
  tex.wrapS = tex.wrapT = T.RepeatWrapping;
  tex.repeat.set(3, 1);
  tex.anisotropy = 8;
  tex.colorSpace = T.SRGBColorSpace;
  return tex;
}
const panels = panelTexture();
const glow = (color, intensity) => new T.MeshStandardMaterial({ color: 0x050505, emissive: color, emissiveIntensity: intensity, roughness: 0.6 });

export const MAT = {
  hull: new T.MeshStandardMaterial({ color: 0xc9c2b7, roughness: 0.52, metalness: 0.2, map: panels, bumpMap: panels, bumpScale: 0.6 }),
  dark: std(0x24262c, 0.42, 0.7),
  metal: std(0x9aa0aa, 0.28, 0.95),
  orange: std(0xe8641e, 0.6, 0.1),
  suit: std(0xdcd5ca, 0.78, 0.02),
  visor: new T.MeshStandardMaterial({ color: 0xffb14a, roughness: 0.06, metalness: 1, emissive: 0x2a1500, emissiveIntensity: 1, envMapIntensity: 2.2 }),
  glass: new T.MeshStandardMaterial({ color: 0x9fdcff, roughness: 0.05, metalness: 0.3, envMapIntensity: 1.0, transparent: true, opacity: 0.2, emissive: 0x06161e, emissiveIntensity: 1, side: T.DoubleSide, depthWrite: false }),
  ice: glow(0x7fe7ff, 2.6),
  amber: glow(0xffb454, 2.6),
  alarm: glow(0xff5a45, 3.2),
  grow: glow(0x86ff9a, 1.4),
  chitin: std(0x140e18, 0.32, 0.45),
  ghost: new T.MeshBasicMaterial({ color: 0x7fe7ff, transparent: true, opacity: 0.4, depthWrite: false }),
};

function part(parent, geo, mat, x = 0, y = 0, z = 0) {
  const m = new T.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

// ---------------------------------------------------------------- astronaut

export function makePlayer() {
  const g = new T.Group();
  part(g, new T.CapsuleGeometry(0.31, 0.46, 4, 12), MAT.suit, 0, 1.2, 0);
  part(g, new T.SphereGeometry(0.27, 18, 14), MAT.suit, 0, 1.82, 0);
  part(g, new T.SphereGeometry(0.215, 18, 14), MAT.visor, 0, 1.83, -0.11);
  part(g, new T.BoxGeometry(0.46, 0.6, 0.24), MAT.metal, 0, 1.28, 0.3);
  part(g, new T.BoxGeometry(0.3, 0.05, 0.02), MAT.ice, 0, 1.42, 0.425);
  part(g, new T.BoxGeometry(0.2, 0.1, 0.34), MAT.orange, -0.4, 1.55, 0);
  part(g, new T.BoxGeometry(0.2, 0.1, 0.34), MAT.orange, 0.4, 1.55, 0);
  part(g, new T.BoxGeometry(0.66, 0.09, 0.42), MAT.dark, 0, 0.92, 0);
  part(g, new T.TorusGeometry(0.2, 0.045, 8, 20), MAT.metal, 0, 1.6, 0).rotation.x = Math.PI / 2;
  part(g, new T.BoxGeometry(0.3, 0.2, 0.1), MAT.dark, 0, 1.3, -0.3);
  part(g, new T.BoxGeometry(0.05, 0.04, 0.02), MAT.amber, -0.07, 1.33, -0.355);
  part(g, new T.BoxGeometry(0.05, 0.04, 0.02), MAT.ice, 0.07, 1.33, -0.355);
  part(g, new T.CylinderGeometry(0.045, 0.045, 0.12, 8), MAT.metal, -0.23, 1.86, -0.08).rotation.z = Math.PI / 2;
  part(g, new T.CylinderGeometry(0.045, 0.045, 0.12, 8), MAT.metal, 0.23, 1.86, -0.08).rotation.z = Math.PI / 2;
  part(g, new T.SphereGeometry(0.035, 8, 6), MAT.amber, -0.3, 1.86, -0.1);
  part(g, new T.SphereGeometry(0.035, 8, 6), MAT.amber, 0.3, 1.86, -0.1);
  for (const sx of [-1, 1]) {
    const hose = part(g, new T.TorusGeometry(0.2, 0.025, 6, 14, Math.PI), MAT.dark, sx * 0.14, 1.62, 0.2);
    hose.rotation.y = Math.PI / 2;
  }
  part(g, new T.CylinderGeometry(0.07, 0.07, 0.5, 10), MAT.metal, -0.13, 1.3, 0.44);
  part(g, new T.CylinderGeometry(0.07, 0.07, 0.5, 10), MAT.metal, 0.13, 1.3, 0.44);

  const limb = new T.CapsuleGeometry(0.115, 0.42, 4, 8);
  const legs = [];
  for (const sx of [-1, 1]) {
    const hip = new T.Group();
    hip.position.set(sx * 0.17, 0.86, 0);
    part(hip, limb, MAT.suit, 0, -0.36, 0);
    part(hip, new T.BoxGeometry(0.2, 0.14, 0.36), MAT.dark, 0, -0.74, -0.05);
    part(hip, new T.BoxGeometry(0.17, 0.14, 0.08), MAT.orange, 0, -0.4, -0.11);
    part(hip, new T.TorusGeometry(0.125, 0.025, 6, 14), MAT.metal, 0, -0.62, 0).rotation.x = Math.PI / 2;
    g.add(hip);
    legs.push(hip);
  }
  const armGeo = new T.CapsuleGeometry(0.09, 0.4, 4, 8);
  const leftArm = new T.Group();
  leftArm.position.set(-0.43, 1.5, 0);
  part(leftArm, armGeo, MAT.suit, 0, -0.28, 0);
  part(leftArm, new T.SphereGeometry(0.1, 10, 8), MAT.dark, 0, -0.56, 0);
  g.add(leftArm);
  const rightArm = new T.Group();
  rightArm.position.set(0.43, 1.5, 0);
  rightArm.rotation.x = 1.25;
  part(rightArm, armGeo, MAT.suit, 0, -0.28, 0);
  part(rightArm, new T.SphereGeometry(0.1, 10, 8), MAT.dark, 0, -0.56, 0);
  g.add(rightArm);

  const gun = new T.Group();
  gun.position.set(0.4, 1.3, -0.55);
  part(gun, new T.BoxGeometry(0.11, 0.16, 0.78), MAT.dark);
  part(gun, new T.CylinderGeometry(0.035, 0.035, 0.36, 8), MAT.metal, 0, 0.02, -0.55).rotation.x = Math.PI / 2;
  part(gun, new T.BoxGeometry(0.125, 0.03, 0.4), MAT.amber, 0, 0.07, -0.05);
  part(gun, new T.BoxGeometry(0.08, 0.2, 0.1), MAT.dark, 0, -0.16, 0.12);
  part(gun, new T.BoxGeometry(0.09, 0.12, 0.3), MAT.metal, 0, -0.02, 0.5);
  part(gun, new T.CylinderGeometry(0.03, 0.03, 0.22, 8), MAT.metal, 0, 0.13, 0.05).rotation.x = Math.PI / 2;
  g.add(gun);

  return { group: g, legs, leftArm, rightArm, gun };
}

// ---------------------------------------------------------------- structures

function foundation(g, r, depth = 3) {
  part(g, new T.CylinderGeometry(r, r * 1.08, depth, 14), MAT.dark, 0, 0.12 - depth / 2, 0);
}

function buildHub() {
  const g = new T.Group();
  foundation(g, 4.9);
  part(g, new T.CylinderGeometry(4.2, 4.6, 1.6, 12), MAT.hull, 0, 0.9, 0);
  part(g, new T.CylinderGeometry(4.34, 4.34, 0.16, 24), MAT.ice, 0, 1.5, 0);
  part(g, new T.CylinderGeometry(2.9, 4.2, 1.2, 12), MAT.hull, 0, 2.3, 0);
  part(g, new T.CylinderGeometry(2.95, 2.95, 0.12, 24), MAT.amber, 0, 2.92, 0);
  const dome = part(g, new T.SphereGeometry(2.7, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), MAT.glass, 0, 2.9, 0);
  dome.castShadow = false;
  part(g, new T.SphereGeometry(0.5, 12, 10), MAT.amber, 0, 3.5, 0);
  part(g, new T.CylinderGeometry(0.22, 0.3, 0.7, 8), MAT.metal, 0, 3.1, 0);
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI / 2 + Math.PI / 4;
    part(g, new T.BoxGeometry(0.5, 2.4, 0.9), MAT.dark, Math.cos(a) * 4.5, 1.0, Math.sin(a) * 4.5).rotation.y = -a;
  }
  part(g, new T.BoxGeometry(1.7, 2.0, 1.1), MAT.dark, 0, 1.0, -4.45);
  part(g, new T.BoxGeometry(1.2, 0.08, 0.06), MAT.amber, 0, 2.02, -5.02);
  part(g, new T.CylinderGeometry(0.05, 0.07, 6, 6), MAT.metal, 2.1, 5.6, 1.2);
  const beacon = part(g, new T.SphereGeometry(0.16, 8, 8), MAT.alarm, 2.1, 8.65, 1.2);
  beacon.name = 'beacon';
  const dish = part(g, new T.SphereGeometry(0.9, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2.6), MAT.hull, -2.4, 3.9, 1.4);
  dish.rotation.set(Math.PI * 0.82, 0.4, 0);
  part(g, new T.CylinderGeometry(0.06, 0.06, 1.2, 6), MAT.metal, -2.4, 3.2, 1.4);
  return g;
}

function buildDrill() {
  const g = new T.Group();
  foundation(g, 1.75, 2.4);
  part(g, new T.CylinderGeometry(1.5, 1.7, 0.3, 12), MAT.hull, 0, 0.27, 0);
  for (let i = 0; i < 3; i++) {
    const a = i * Math.PI * 2 / 3;
    const leg = part(g, new T.CylinderGeometry(0.07, 0.09, 4.0, 6), MAT.metal, Math.cos(a) * 0.68, 2.15, Math.sin(a) * 0.68);
    leg.rotation.z = Math.cos(a) * 0.34;
    leg.rotation.x = -Math.sin(a) * 0.34;
  }
  const bit = new T.Group();
  bit.name = 'bit';
  part(bit, new T.CylinderGeometry(0.16, 0.16, 3.2, 8), MAT.dark, 0, 2.2, 0);
  for (let i = 0; i < 5; i++) part(bit, new T.BoxGeometry(0.62, 0.07, 0.12), MAT.metal, 0, 0.9 + i * 0.5, 0).rotation.y = i * 1.1;
  g.add(bit);
  part(g, new T.BoxGeometry(0.8, 0.6, 0.8), MAT.orange, 0, 4.1, 0);
  part(g, new T.BoxGeometry(0.84, 0.08, 0.84), MAT.amber, 0, 3.86, 0);
  part(g, new T.CylinderGeometry(0.42, 0.42, 1.1, 12), MAT.hull, 1.05, 0.95, 0.3);
  part(g, new T.CylinderGeometry(0.44, 0.44, 0.08, 12), MAT.ice, 1.05, 1.2, 0.3);
  return g;
}

function buildTurret() {
  const g = new T.Group();
  foundation(g, 1.25, 2.2);
  part(g, new T.CylinderGeometry(1.0, 1.25, 0.7, 10), MAT.dark, 0, 0.45, 0);
  part(g, new T.CylinderGeometry(1.02, 1.02, 0.08, 16), MAT.ice, 0, 0.82, 0);
  part(g, new T.CylinderGeometry(0.32, 0.45, 0.95, 10), MAT.metal, 0, 1.3, 0);
  const head = new T.Group();
  head.name = 'head';
  head.position.y = 2.0;
  part(head, new T.BoxGeometry(0.95, 0.56, 1.15), MAT.hull);
  part(head, new T.BoxGeometry(0.99, 0.12, 0.6), MAT.orange, 0, 0.23, 0.2);
  for (const sx of [-1, 1]) {
    part(head, new T.CylinderGeometry(0.07, 0.07, 1.25, 8), MAT.dark, sx * 0.22, 0, -1.0).rotation.x = Math.PI / 2;
  }
  part(head, new T.BoxGeometry(0.3, 0.1, 0.04), MAT.ice, 0, 0.08, -0.59);
  g.add(head);
  return g;
}

function buildWall() {
  const g = new T.Group();
  part(g, new T.BoxGeometry(3.3, 3, 0.9), MAT.dark, 0, -1.4, 0);
  part(g, new T.BoxGeometry(3.2, 1.7, 0.62), MAT.dark, 0, 0.95, 0);
  part(g, new T.BoxGeometry(3.26, 0.22, 0.74), MAT.hull, 0, 1.86, 0);
  part(g, new T.BoxGeometry(2.9, 0.07, 0.66), MAT.amber, 0, 1.3, 0);
  for (const sx of [-1, 1]) part(g, new T.BoxGeometry(0.2, 2.0, 0.8), MAT.metal, sx * 1.55, 1.0, 0);
  return g;
}

function buildDome() {
  const g = new T.Group();
  foundation(g, 3.5);
  part(g, new T.CylinderGeometry(3.3, 3.5, 0.7, 20), MAT.hull, 0, 0.42, 0);
  part(g, new T.CylinderGeometry(3.34, 3.34, 0.1, 28), MAT.ice, 0, 0.8, 0);
  const shell = part(g, new T.SphereGeometry(3.15, 28, 14, 0, Math.PI * 2, 0, Math.PI / 2), MAT.glass, 0, 0.78, 0);
  shell.castShadow = false;
  for (let i = 0; i < 4; i++) {
    part(g, new T.BoxGeometry(3.6 - Math.abs(i - 1.5) * 0.9, 0.3, 0.32), MAT.grow, 0, 1.05, -1.5 + i * 1.0);
  }
  for (let i = 0; i < 6; i++) {
    const rib = part(g, new T.TorusGeometry(3.17, 0.045, 6, 24, Math.PI), MAT.metal, 0, 0.78, 0);
    rib.rotation.y = i * Math.PI / 6;
    rib.castShadow = false;
  }
  part(g, new T.BoxGeometry(1.3, 1.5, 1.0), MAT.dark, 0, 0.9, -3.3);
  part(g, new T.BoxGeometry(0.9, 0.07, 0.05), MAT.amber, 0, 1.6, -3.82);
  return g;
}

const structureProtos = { hub: buildHub(), drill: buildDrill(), turret: buildTurret(), wall: buildWall(), dome: buildDome() };

export function makeStructure(type) {
  return structureProtos[type].clone(true);
}

/** A see-through copy used as the placement preview. */
export function makeGhost(type) {
  const g = structureProtos[type].clone(true);
  g.traverse((o) => {
    if (o.isMesh) { o.material = MAT.ghost; o.castShadow = false; o.receiveShadow = false; }
  });
  return g;
}

// ---------------------------------------------------------------- creatures

function buildCrawler(glowMat, opts = {}) {
  const g = new T.Group();
  const body = part(g, new T.SphereGeometry(0.6, 14, 10), MAT.chitin, 0, 0.58, 0.1);
  body.scale.set(1, 0.62, 1.4);
  body.name = 'body';
  const head = part(g, new T.SphereGeometry(0.34, 12, 10), MAT.chitin, 0, 0.56, -0.82);
  head.name = 'head';
  for (const sx of [-1, 1]) {
    part(g, new T.SphereGeometry(0.075, 8, 6), glowMat, sx * 0.15, 0.66, -1.1);
    part(g, new T.ConeGeometry(0.05, 0.36, 6), MAT.chitin, sx * 0.14, 0.44, -1.14).rotation.x = -1.9;
  }
  for (let i = 0; i < 4; i++) {
    const spine = part(g, new T.ConeGeometry(0.09, 0.34 - i * 0.03, 5), glowMat, 0, 0.98 - i * 0.03, -0.35 + i * 0.36);
    spine.rotation.x = 0.5;
    spine.castShadow = false; // the body's shadow is enough: a horde of these has to stay cheap to draw
  }
  if (opts.sac) part(g, new T.SphereGeometry(0.42, 12, 10), glowMat, 0, 0.98, 0.55);
  if (opts.plates) {
    for (let i = 0; i < 3; i++) part(g, new T.BoxGeometry(1.0 - i * 0.12, 0.1, 0.44), MAT.metal, 0, 0.93 - i * 0.04, -0.25 + i * 0.44).rotation.x = 0.12;
  }
  const legGeo = new T.BoxGeometry(0.08, 0.78, 0.08);
  for (let i = 0; i < 6; i++) {
    const sx = i % 2 ? 1 : -1;
    const pivot = new T.Group();
    pivot.name = 'leg' + i;
    pivot.position.set(sx * 0.42, 0.56, -0.38 + Math.floor(i / 2) * 0.46);
    const upper = part(pivot, legGeo, MAT.chitin, sx * 0.3, 0.06, 0);
    upper.rotation.z = sx * 1.05;
    const lower = part(pivot, legGeo, MAT.chitin, sx * 0.68, -0.22, 0);
    lower.rotation.z = sx * -0.28;
    upper.castShadow = lower.castShadow = false;
    g.add(pivot);
  }
  return g;
}

const GLOW = { magenta: glow(0xff3df0, 3.4), acid: glow(0xb6ff3d, 3.0), red: glow(0xff4530, 3.6) };

/** Make the creatures' markings throb slowly, each kind out of step with the others. */
export function pulseGlow(time, night) {
  // Running lights read as lit strips by day and as real light sources after dark.
  const level = 1.15 + night * 1.5;
  MAT.ice.emissiveIntensity = level;
  MAT.amber.emissiveIntensity = level;
  MAT.alarm.emissiveIntensity = level + 0.6;
  MAT.grow.emissiveIntensity = 0.7 + night * 0.8;
  GLOW.magenta.emissiveIntensity = 3.0 + Math.sin(time * 4.1) * 1.1;
  GLOW.acid.emissiveIntensity = 2.7 + Math.sin(time * 3.3 + 1) * 1.0;
  GLOW.red.emissiveIntensity = 3.2 + Math.sin(time * 2.2 + 2) * 1.3;
}
const creatureProtos = {
  crawler: buildCrawler(GLOW.magenta),
  spitter: buildCrawler(GLOW.acid, { sac: true }),
  brute: buildCrawler(GLOW.red, { plates: true }),
};

/** Each creature gets its own shell material so it can flash white when hit. */
export function makeCreature(kind) {
  const group = creatureProtos[kind].clone(true);
  const shell = MAT.chitin.clone();
  const legs = [];
  group.traverse((o) => {
    if (o.name === 'body' || o.name === 'head') o.material = shell;
    if (o.name.startsWith('leg')) legs.push(o);
  });
  return { group, shell, legs };
}

export const pickupGeo = new T.OctahedronGeometry(0.3);
export const spitGeo = new T.SphereGeometry(0.22, 10, 8);
export const spitMat = GLOW.acid;
