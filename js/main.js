// Red Foothold: game rules, input, HUD and the frame loop.

import * as T from 'three';
import { clamp, lerp, rand, lerpAngle, raySphere, compassName } from './util.js';
import {
  canvas, scene, camera, heightAt, rayTerrain, WORLD_RADIUS, applyEnv, followLight, headlamp,
  emit, fireTracer, updateEffects, watchFrameRate, render,
} from './world.js';
import { MAT, makePlayer, makeStructure, makeGhost, makeCreature, pickupGeo, spitGeo, spitMat } from './models.js';
import { initAudio, toggleMute, sfx } from './audio.js';

const $ = (id) => document.getElementById(id);
const pad2 = (n) => String(n).padStart(2, '0');

// ---------------------------------------------------------------- tuning

const STRUCT = {
  hub: { name: 'Command hub', cost: 0, hp: 600, r: 4.7, h: 4.2 },
  drill: { name: 'Drill', cost: 60, hp: 140, r: 1.8, h: 4.4 },
  turret: { name: 'Turret', cost: 50, hp: 160, r: 1.3, h: 2.5 },
  wall: { name: 'Barrier', cost: 15, hp: 260, r: 1.6, h: 2.0, box: { hx: 1.65, hz: 0.4 } },
  dome: { name: 'Hab dome', cost: 120, hp: 320, r: 3.5, h: 3.9 },
};
const BUILD_ORDER = ['drill', 'turret', 'wall', 'dome'];

const KIND = {
  crawler: { hp: 30, speed: 5.2, dmg: 7, every: 0.9, r: 0.75, scale: 1, h: 0.6, hitR: 0.95, ore: 5, color: [3, 0.5, 2.8] },
  spitter: { hp: 45, speed: 3.8, dmg: 9, every: 2.4, r: 0.8, scale: 1.15, h: 0.7, hitR: 1.0, ore: 10, color: [1.6, 3, 0.5], ranged: true, range: 20 },
  brute: { hp: 420, speed: 2.9, dmg: 32, every: 1.3, r: 1.9, scale: 2.6, h: 0.6, hitR: 0.9, ore: 60, color: [3.2, 0.6, 0.4] },
};

const AMBER = [3, 1.9, 0.7], ICE = [1.1, 2.5, 3], DUST = [0.8, 0.42, 0.25], WHITE = [2.5, 2.5, 2.5];
const CAM_DIST = 5.2;
const BUILD_RADIUS = 78;
const TURRET_RANGE = 30;
const MAX_ALIVE = 34;
const SENS = 0.0022;

// ---------------------------------------------------------------- state

const S = {
  screen: 'menu', phase: 'day', sol: 1, timer: 50, ore: 100, night: 0,
  kills: 0, built: 0, queue: [], spawnT: 0, bearings: [], time: 0,
};
const player = {
  pos: new T.Vector3(3, 0, -11), yaw: 0.25, pitch: -0.12, vy: 0, grounded: true,
  hp: 100, maxHp: 100, cool: 0, hurt: 0, stride: 0,
};
const structures = [];
const enemies = [];
const pickups = [];
const spits = [];
let hub = null;
let buildSel = null;
let ghostTurn = 0;
let placeWhy = '';

const camPos = new T.Vector3();
const camDir = new T.Vector3(0, 0, -1);
const _v = new T.Vector3(), _a = new T.Vector3(), _b = new T.Vector3();
const _n = { x: 0, z: 0 };

const body = makePlayer();
scene.add(body.group);

const ghosts = {};
for (const type of BUILD_ORDER) {
  ghosts[type] = makeGhost(type);
  ghosts[type].visible = false;
  scene.add(ghosts[type]);
}

// ---------------------------------------------------------------- structures

function addStructure(type, x, z, yaw) {
  const def = STRUCT[type];
  const mesh = makeStructure(type);
  mesh.position.set(x, heightAt(x, z), z);
  mesh.rotation.y = type === 'turret' ? 0 : yaw;
  scene.add(mesh);
  const bar = new T.Sprite(new T.SpriteMaterial({ color: 0x7fe7ff, depthTest: false, transparent: true, fog: false }));
  bar.position.set(0, def.h + 0.7, 0);
  bar.renderOrder = 10;
  bar.visible = false;
  mesh.add(bar);
  const s = {
    type, def, mesh, bar, yaw, r: def.r, hp: def.hp, maxHp: def.hp, pos: mesh.position, dead: false, t: 0, cool: rand(0.4),
    head: mesh.getObjectByName('head'), bit: mesh.getObjectByName('bit'), beacon: mesh.getObjectByName('beacon'),
  };
  structures.push(s);
  if (type === 'dome') { player.maxHp += 25; player.hp += 25; }
  return s;
}

/** Signed distance from a point to a structure's footprint; writes the outward direction to `out`. */
function footprint(px, pz, s, out) {
  const dx = px - s.pos.x, dz = pz - s.pos.z;
  const box = s.def.box;
  if (!box) {
    const d = Math.hypot(dx, dz) || 1e-5;
    out.x = dx / d; out.z = dz / d;
    return d - s.r;
  }
  const c = Math.cos(s.yaw), sn = Math.sin(s.yaw);
  const lx = dx * c - dz * sn, lz = dx * sn + dz * c;
  let ex = lx - clamp(lx, -box.hx, box.hx), ez = lz - clamp(lz, -box.hz, box.hz);
  let d = Math.hypot(ex, ez);
  if (d < 1e-5) {
    const inX = box.hx - Math.abs(lx), inZ = box.hz - Math.abs(lz);
    if (inX < inZ) { ex = Math.sign(lx) || 1; ez = 0; d = -inX; } else { ex = 0; ez = Math.sign(lz) || 1; d = -inZ; }
  } else { ex /= d; ez /= d; }
  out.x = ex * c + ez * sn;
  out.z = -ex * sn + ez * c;
  return d;
}

function damageStructure(s, dmg) {
  if (s.dead) return;
  s.hp -= dmg;
  emit(s.pos.x + rand(-1, 1), s.pos.y + s.def.h * 0.5, s.pos.z + rand(-1, 1), AMBER, 5, 4, 0.4);
  if (s.hp > 0) return;
  s.dead = true;
  scene.remove(s.mesh);
  s.bar.material.dispose();
  emit(s.pos.x, s.pos.y + 1.2, s.pos.z, AMBER, 60, 11, 1.1);
  emit(s.pos.x, s.pos.y + 1.2, s.pos.z, WHITE, 24, 7, 0.6);
  sfx.crash();
  if (s.type === 'dome') { player.maxHp -= 25; player.hp = Math.min(player.hp, player.maxHp); }
  if (s === hub) gameOver('hub');
  else showBanner(s.def.name.toUpperCase() + ' LOST', '', 'alarm', 1.6);
}

function updateStructures(dt) {
  for (let i = structures.length - 1; i >= 0; i--) {
    const s = structures[i];
    if (s.dead) { structures.splice(i, 1); continue; }
    if (S.phase === 'day' && s.hp < s.maxHp) s.hp = Math.min(s.maxHp, s.hp + s.maxHp * 0.035 * dt);
    const f = s.hp / s.maxHp;
    s.bar.visible = f < 0.995;
    if (s.bar.visible) {
      s.bar.scale.set(Math.max(0.05, 2.6 * f), 0.16, 1);
      s.bar.material.color.setHex(f < 0.35 ? 0xff5a45 : 0x7fe7ff);
    }
    if (s.beacon) s.beacon.visible = (S.time * 1.2) % 1 < 0.5;
    if (s.type === 'drill') {
      s.bit.rotation.y += dt * 9;
      s.t += dt;
      if (s.t >= 4) {
        s.t -= 4;
        addOre(3);
        emit(s.pos.x, s.pos.y + 0.6, s.pos.z, ICE, 6, 3, 0.7);
      }
    } else if (s.type === 'turret') {
      s.cool -= dt;
      let best = null, bestD = TURRET_RANGE * TURRET_RANGE;
      for (const e of enemies) {
        if (e.dead || e.rise < 0.6) continue;
        const d = (e.pos.x - s.pos.x) ** 2 + (e.pos.z - s.pos.z) ** 2;
        if (d < bestD) { bestD = d; best = e; }
      }
      if (best) {
        const dx = best.pos.x - s.pos.x, dz = best.pos.z - s.pos.z;
        s.head.rotation.y = lerpAngle(s.head.rotation.y, Math.atan2(-dx, -dz), Math.min(1, dt * 12));
        if (s.cool <= 0) {
          s.cool = 0.4;
          const d = Math.sqrt(bestD) || 1;
          _a.set(s.pos.x + dx / d * 1.5, s.pos.y + 2.0, s.pos.z + dz / d * 1.5);
          _b.set(best.pos.x, best.pos.y + best.kind.h * best.kind.scale, best.pos.z);
          fireTracer(_a, _b, ICE, 0.05);
          emit(_a.x, _a.y, _a.z, ICE, 2, 2, 0.15);
          damageEnemy(best, 9);
          sfx.turret();
        }
      } else {
        s.head.rotation.y += dt * 0.4;
      }
    }
  }
}

// ---------------------------------------------------------------- building

function selectBuild(type) {
  buildSel = buildSel === type ? null : type;
  ghostTurn = 0;
  for (const t of BUILD_ORDER) ghosts[t].visible = false;
}

function placementProblem(type, x, z) {
  const def = STRUCT[type];
  if (S.ore < def.cost) return 'NOT ENOUGH ORE';
  if (Math.hypot(x, z) > BUILD_RADIUS) return 'TOO FAR FROM THE HUB';
  for (const s of structures) {
    if (Math.hypot(x - s.pos.x, z - s.pos.z) < def.r + s.r - 0.1) return 'TOO CLOSE TO ANOTHER STRUCTURE';
  }
  for (const e of enemies) {
    if (Math.hypot(x - e.pos.x, z - e.pos.z) < def.r + e.r) return 'SOMETHING IS IN THE WAY';
  }
  return '';
}

function updateGhost() {
  if (!buildSel) return;
  const def = STRUCT[buildSel];
  const g = ghosts[buildSel];
  const t = rayTerrain(camPos, camDir, 70);
  let x, z;
  if (t > 0) { x = camPos.x + camDir.x * t; z = camPos.z + camDir.z * t; }
  else { x = player.pos.x - Math.sin(player.yaw) * 18; z = player.pos.z - Math.cos(player.yaw) * 18; }
  let dx = x - player.pos.x, dz = z - player.pos.z, d = Math.hypot(dx, dz);
  if (d < 1e-3) { dx = -Math.sin(player.yaw); dz = -Math.cos(player.yaw); d = 1; }
  const k = clamp(d, def.r + 1.4, 18) / d;
  x = player.pos.x + dx * k; z = player.pos.z + dz * k;
  g.position.set(x, heightAt(x, z), z);
  g.rotation.y = buildSel === 'turret' ? 0 : player.yaw + ghostTurn;
  g.visible = true;
  placeWhy = placementProblem(buildSel, x, z);
  MAT.ghost.color.setHex(placeWhy ? 0xff5a45 : 0x7fe7ff);
}

function tryPlace() {
  if (!buildSel) return;
  const g = ghosts[buildSel];
  if (placeWhy || !g.visible) { sfx.deny(); return; }
  const def = STRUCT[buildSel];
  S.ore -= def.cost;
  S.built++;
  addStructure(buildSel, g.position.x, g.position.z, g.rotation.y);
  emit(g.position.x, g.position.y + 0.4, g.position.z, ICE, 34, 6, 0.7);
  emit(g.position.x, g.position.y + 0.2, g.position.z, DUST, 30, 5, 0.9, 3);
  sfx.build();
  if (buildSel !== 'wall' || S.ore < def.cost) selectBuild(buildSel);
}

// ---------------------------------------------------------------- creatures

function spawnEnemy(kindName) {
  const kind = KIND[kindName];
  const bearing = S.bearings[Math.floor(Math.random() * S.bearings.length)] + rand(-0.32, 0.32);
  const r = rand(72, 92);
  const x = Math.sin(bearing) * r, z = -Math.cos(bearing) * r;
  const { group, shell, legs } = makeCreature(kindName);
  scene.add(group);
  const hp = kind.hp * (1 + 0.12 * (S.sol - 1));
  enemies.push({
    kindName, kind, group, shell, legs, hp, r: kind.r, speed: kind.speed * rand(0.9, 1.1),
    pos: new T.Vector3(x, heightAt(x, z), z), target: null, think: 0, atk: rand(0.5), flash: 0, rise: 0,
    step: rand(6), dead: false, facing: 0,
  });
  emit(x, heightAt(x, z) + 0.2, z, DUST, 18, 4, 0.9, 3);
}

function pickTarget(e) {
  let best = player, bestScore = Math.hypot(player.pos.x - e.pos.x, player.pos.z - e.pos.z);
  for (const s of structures) {
    if (s.dead) continue;
    let score = Math.max(0, Math.hypot(s.pos.x - e.pos.x, s.pos.z - e.pos.z) - s.r) * 1.15;
    if (s === hub) score *= 0.8;
    if (score < bestScore) { bestScore = score; best = s; }
  }
  return best;
}

function damageEnemy(e, dmg) {
  if (e.dead) return;
  e.hp -= dmg;
  e.flash = 0.09;
  if (e.hp > 0) return;
  e.dead = true;
  S.kills++;
  const k = e.kind, y = e.pos.y + k.h * k.scale;
  emit(e.pos.x, y, e.pos.z, k.color, 26 * k.scale, 7 * k.scale, 0.8);
  emit(e.pos.x, y, e.pos.z, WHITE, 6, 4, 0.3);
  sfx.kill();
  const drops = e.kindName === 'brute' ? 5 : 1;
  for (let i = 0; i < drops; i++) dropOre(e.pos.x + rand(-1, 1) * (drops - 1) * 0.4, e.pos.z + rand(-1, 1) * (drops - 1) * 0.4, k.ore / drops);
  scene.remove(e.group);
  e.shell.dispose();
}

function strike(e) {
  const t = e.target;
  if (t === player) {
    hurtPlayer(e.kind.dmg);
    emit(player.pos.x, player.pos.y + 1.2, player.pos.z, e.kind.color, 8, 4, 0.3);
  } else {
    damageStructure(t, e.kind.dmg);
  }
}

function spit(e) {
  const t = e.target;
  _a.set(e.pos.x, e.pos.y + 1.2, e.pos.z);
  if (t === player) _b.set(player.pos.x, player.pos.y + 1.2, player.pos.z);
  else _b.set(t.pos.x, t.pos.y + Math.min(1.5, t.def.h * 0.5), t.pos.z);
  const vel = _b.clone().sub(_a).normalize().multiplyScalar(17);
  const mesh = new T.Mesh(spitGeo, spitMat);
  mesh.position.copy(_a);
  scene.add(mesh);
  spits.push({ mesh, vel, life: 3.5, dmg: e.kind.dmg });
}

function updateEnemies(dt) {
  for (let i = enemies.length - 1; i >= 0; i--) {
    const e = enemies[i];
    if (e.dead) { enemies.splice(i, 1); continue; }
    e.rise = Math.min(1, e.rise + dt * 1.5);
    e.think -= dt;
    if (e.think <= 0 || !e.target || e.target.dead) {
      e.target = pickTarget(e);
      e.think = rand(0.5, 0.9);
    }
    const t = e.target, tp = t.pos;
    let dx = tp.x - e.pos.x, dz = tp.z - e.pos.z;
    const dist = Math.hypot(dx, dz) || 1e-4;
    dx /= dist; dz /= dist;
    const gap = t === player ? dist - 0.55 : footprint(e.pos.x, e.pos.z, t, _n);

    let moving = e.rise >= 1;
    if (moving && e.kind.ranged && dist < e.kind.range) {
      moving = false;
      e.atk -= dt;
      if (e.atk <= 0) { e.atk = e.kind.every; spit(e); }
    } else if (moving && gap <= e.r + 0.3) {
      moving = false;
      e.atk -= dt;
      if (e.atk <= 0) { e.atk = e.kind.every; strike(e); }
    }

    if (moving) {
      let vx = dx * e.speed, vz = dz * e.speed;
      for (const o of enemies) {
        if (o === e || o.dead) continue;
        const sx = e.pos.x - o.pos.x, sz = e.pos.z - o.pos.z;
        const sd = sx * sx + sz * sz, min = e.r + o.r;
        if (sd < min * min && sd > 1e-6) {
          const d = Math.sqrt(sd), push = (min - d) / min * 5;
          vx += sx / d * push; vz += sz / d * push;
        }
      }
      e.pos.x += vx * dt; e.pos.z += vz * dt;
      // Anything solid in the way becomes the next thing to chew through.
      for (const s of structures) {
        if (s.dead) continue;
        const d = footprint(e.pos.x, e.pos.z, s, _n);
        if (d < e.r) {
          e.pos.x += _n.x * (e.r - d); e.pos.z += _n.z * (e.r - d);
          if (s !== t) { e.target = s; e.think = 2.5; }
        }
      }
      e.step += dt * e.speed * 2.4 / e.kind.scale;
    }

    e.pos.y = heightAt(e.pos.x, e.pos.z);
    e.facing = lerpAngle(e.facing, Math.atan2(-dx, -dz), Math.min(1, dt * 8));
    const grow = e.kind.scale * (0.25 + 0.75 * e.rise);
    e.group.scale.setScalar(grow);
    e.group.position.set(e.pos.x, e.pos.y - (1 - e.rise) * 0.9 * e.kind.scale, e.pos.z);
    e.group.rotation.y = e.facing;
    for (let j = 0; j < e.legs.length; j++) e.legs[j].rotation.y = Math.sin(e.step + j * 1.9) * 0.45;
    if (e.flash > 0) {
      e.flash -= dt;
      e.shell.emissive.setScalar(e.flash > 0 ? 1.6 : 0);
    }
  }
}

function updateSpits(dt) {
  for (let i = spits.length - 1; i >= 0; i--) {
    const p = spits[i];
    p.life -= dt;
    p.mesh.position.addScaledVector(p.vel, dt);
    const m = p.mesh.position;
    let done = p.life <= 0 || m.y < heightAt(m.x, m.z);
    if (!done && Math.hypot(m.x - player.pos.x, m.z - player.pos.z) < 0.75 && Math.abs(m.y - player.pos.y - 1.1) < 1.2) {
      hurtPlayer(p.dmg);
      done = true;
    }
    if (!done) {
      for (const s of structures) {
        if (!s.dead && m.y < s.pos.y + s.def.h && footprint(m.x, m.z, s, _n) < 0.15) {
          damageStructure(s, p.dmg);
          done = true;
          break;
        }
      }
    }
    if (done) {
      emit(m.x, m.y, m.z, KIND.spitter.color, 12, 4, 0.4);
      scene.remove(p.mesh);
      spits.splice(i, 1);
    }
  }
}

// ---------------------------------------------------------------- ore

function addOre(n) {
  S.ore += n;
  const el = $('ore');
  el.classList.remove('pulse');
  void el.offsetWidth;
  el.classList.add('pulse');
}

function dropOre(x, z, value) {
  const mesh = new T.Mesh(pickupGeo, MAT.ice);
  mesh.position.set(x, heightAt(x, z) + 0.7, z);
  scene.add(mesh);
  pickups.push({ mesh, value: Math.round(value), fly: false, age: rand(6) });
}

function updatePickups(dt) {
  for (let i = pickups.length - 1; i >= 0; i--) {
    const p = pickups[i], m = p.mesh.position;
    p.age += dt;
    p.mesh.rotation.y += dt * 2.4;
    _v.set(player.pos.x - m.x, player.pos.y + 1.0 - m.y, player.pos.z - m.z);
    const d = _v.length();
    if (d < 1.2) {
      addOre(p.value);
      sfx.pickup();
      scene.remove(p.mesh);
      pickups.splice(i, 1);
      continue;
    }
    if (p.fly || d < 7) m.addScaledVector(_v, Math.min(1, (p.fly ? 34 : 13) * dt / d));
    else m.y = heightAt(m.x, m.z) + 0.7 + Math.sin(p.age * 2.5) * 0.12;
  }
}

// ---------------------------------------------------------------- player

const keys = Object.create(null);
const input = { fire: false, firePressed: false, jump: false, stickX: 0, stickY: 0 };

function hurtPlayer(dmg) {
  if (S.screen !== 'playing') return;
  player.hp -= dmg;
  player.hurt = 0.5;
  sfx.hurt();
  if (player.hp <= 0) { player.hp = 0; gameOver('suit'); }
}

function shoot() {
  player.cool = 1 / 7.5;
  let bestT = rayTerrain(camPos, camDir, 170);
  if (bestT < 0) bestT = 170;
  let hit = null;
  for (const e of enemies) {
    if (e.dead) continue;
    const k = e.kind;
    const t = raySphere(camPos, camDir, e.pos.x, e.pos.y + k.h * k.scale, e.pos.z, k.hitR * k.scale);
    if (t > CAM_DIST * 0.6 && t < bestT) { bestT = t; hit = e; }
  }
  for (const s of structures) {
    if (s.dead) continue;
    const t = raySphere(camPos, camDir, s.pos.x, s.pos.y + s.def.h * 0.45, s.pos.z, s.r * 0.95);
    if (t > CAM_DIST * 0.6 && t < bestT) { bestT = t; hit = null; }
  }
  _b.copy(camPos).addScaledVector(camDir, bestT);
  const sy = Math.sin(player.yaw), cy = Math.cos(player.yaw);
  _a.set(player.pos.x + cy * 0.4 - sy * 1.25, player.pos.y + 1.32, player.pos.z - sy * 0.4 - cy * 1.25);
  fireTracer(_a, _b, AMBER, 0.07);
  emit(_a.x, _a.y, _a.z, AMBER, 3, 2.5, 0.12, 0);
  sfx.shoot();
  if (hit) {
    emit(_b.x, _b.y, _b.z, hit.kind.color, 7, 5, 0.35);
    damageEnemy(hit, 12);
    sfx.hit();
    const ch = $('crosshair');
    ch.classList.add('hit');
    clearTimeout(shoot.timer);
    shoot.timer = setTimeout(() => ch.classList.remove('hit'), 90);
  } else {
    emit(_b.x, _b.y, _b.z, DUST, 5, 3, 0.4, 6);
  }
}

function updatePlayer(dt) {
  player.yaw -= ((keys.ArrowRight ? 1 : 0) - (keys.ArrowLeft ? 1 : 0)) * 2.3 * dt;
  player.pitch = clamp(player.pitch + ((keys.ArrowUp ? 1 : 0) - (keys.ArrowDown ? 1 : 0)) * 1.4 * dt, -1.05, 0.62);

  let mx = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0) + input.stickX;
  let mz = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0) + input.stickY;
  const len = Math.hypot(mx, mz);
  if (len > 1) { mx /= len; mz /= len; }
  const speed = (keys.ShiftLeft || keys.ShiftRight) ? 9.5 : 6.2;
  const sy = Math.sin(player.yaw), cy = Math.cos(player.yaw);
  player.pos.x += (-sy * mz + cy * mx) * speed * dt;
  player.pos.z += (-cy * mz - sy * mx) * speed * dt;

  const far = Math.hypot(player.pos.x, player.pos.z);
  if (far > WORLD_RADIUS) { player.pos.x *= WORLD_RADIUS / far; player.pos.z *= WORLD_RADIUS / far; }
  for (const s of structures) {
    if (s.dead) continue;
    const d = footprint(player.pos.x, player.pos.z, s, _n);
    if (d < 0.5) { player.pos.x += _n.x * (0.5 - d); player.pos.z += _n.z * (0.5 - d); }
  }

  const ground = heightAt(player.pos.x, player.pos.z);
  if (player.grounded) {
    player.pos.y = ground;
    if (input.jump) { player.vy = 7; player.grounded = false; }
  } else {
    player.vy -= 11 * dt; // Mars-light gravity: jumps hang
    player.pos.y += player.vy * dt;
    if (player.pos.y <= ground) { player.pos.y = ground; player.vy = 0; player.grounded = true; }
  }
  input.jump = false;

  // Heal inside the pressure halo of the hub or any dome.
  if (player.hp < player.maxHp) {
    for (const s of structures) {
      if ((s.type === 'hub' || s.type === 'dome') && !s.dead && Math.hypot(player.pos.x - s.pos.x, player.pos.z - s.pos.z) < s.r + 8) {
        player.hp = Math.min(player.maxHp, player.hp + 7 * dt);
        break;
      }
    }
  }

  player.cool -= dt;
  player.hurt = Math.max(0, player.hurt - dt);
  if (buildSel) {
    if (input.firePressed) tryPlace();
  } else if (input.fire && player.cool <= 0) {
    shoot();
  }
  input.firePressed = false;

  const moving = len > 0.1 && player.grounded;
  if (moving) player.stride += dt * speed * 1.7;
  const swing = moving ? Math.sin(player.stride) * 0.75 : 0;
  body.legs[0].rotation.x = lerp(body.legs[0].rotation.x, swing, 0.3);
  body.legs[1].rotation.x = lerp(body.legs[1].rotation.x, -swing, 0.3);
  body.leftArm.rotation.x = lerp(body.leftArm.rotation.x, -swing * 0.7, 0.3);
  body.group.position.set(player.pos.x, player.pos.y + (moving ? Math.abs(Math.sin(player.stride)) * 0.06 : 0), player.pos.z);
  body.group.rotation.y = player.yaw;
}

function updateCamera() {
  const cp = Math.cos(player.pitch), sp = Math.sin(player.pitch), sy = Math.sin(player.yaw), cy = Math.cos(player.yaw);
  camDir.set(-sy * cp, sp, -cy * cp);
  const back = camera.aspect < 1 ? CAM_DIST * 1.35 : CAM_DIST;
  camPos.set(
    player.pos.x - camDir.x * back + cy * 0.9,
    player.pos.y + 2.05 - camDir.y * back,
    player.pos.z - camDir.z * back - sy * 0.9,
  );
  const floor = heightAt(camPos.x, camPos.z) + 0.4;
  if (camPos.y < floor) camPos.y = floor;
  camera.position.copy(camPos);
  camera.lookAt(_v.copy(camPos).add(camDir));
  headlamp.position.set(player.pos.x, player.pos.y + 1.9, player.pos.z);
  headlamp.target.position.set(player.pos.x - sy * 12, player.pos.y + 0.6 + sp * 8, player.pos.z - cy * 12);
  followLight(player.pos);
}

let orbit = 2.3;
function orbitCamera(dt) {
  orbit += dt * 0.07;
  camera.position.set(Math.sin(orbit) * 21, 5.2, Math.cos(orbit) * 21);
  // Look past the hub's left side so it sits clear of the title on wide screens.
  const side = clamp(camera.aspect - 0.7, 0, 1.1) * 6.5;
  camera.lookAt(_v.set(-Math.cos(orbit) * side, 3.6, Math.sin(orbit) * side));
  followLight(_v.set(0, 0, 0));
}

// ---------------------------------------------------------------- day and night

function planNight() {
  const count = S.sol < 3 ? 1 : S.sol < 7 ? 2 : 3;
  S.bearings = [];
  const first = Math.random() * Math.PI * 2;
  for (let i = 0; i < count; i++) S.bearings.push(first + i * (Math.PI * 2 / count) + rand(-0.5, 0.5));
}

function nightRoster(sol) {
  const list = [];
  const crawlers = 4 + sol * 2 + Math.floor(sol * sol * 0.15);
  for (let i = 0; i < crawlers; i++) list.push('crawler');
  const spitters = sol >= 3 ? Math.floor((sol - 1) / 2) : 0;
  for (let i = 0; i < spitters; i++) list.splice(Math.floor(Math.random() * list.length), 0, 'spitter');
  const brutes = sol % 5 === 0 ? sol / 5 : 0;
  for (let i = 0; i < brutes; i++) list.push('brute');
  return list;
}

function startNight(early) {
  if (S.phase !== 'day' || S.screen !== 'playing') return;
  if (early && S.timer > 2) addOre(Math.floor(S.timer / 2));
  S.phase = 'night';
  S.queue = nightRoster(S.sol);
  S.spawnT = 2.2;
  showBanner('NIGHT ' + pad2(S.sol), 'CONTACT ' + S.bearings.map(compassName).join(' · '), 'alarm', 3);
  sfx.dusk();
}

function startDay() {
  const bonus = 15 + S.sol * 5;
  S.sol++;
  S.phase = 'day';
  S.timer = 32;
  addOre(bonus);
  player.hp = Math.min(player.maxHp, player.hp + 35);
  for (const p of pickups) p.fly = true;
  planNight();
  showBanner('SOL ' + pad2(S.sol), 'NIGHT HELD · +' + bonus + ' ORE', '', 3);
  sfx.dawn();
}

function updatePhase(dt) {
  if (S.phase === 'day') {
    S.timer -= dt;
    if (S.timer <= 0) startNight(false);
    return;
  }
  S.spawnT -= dt;
  if (S.queue.length && S.spawnT <= 0 && enemies.length < MAX_ALIVE) {
    spawnEnemy(S.queue.shift());
    S.spawnT = Math.max(0.22, 1.1 - S.sol * 0.06) * rand(0.6, 1.3);
  }
  if (!S.queue.length && !enemies.length) startDay();
}

// ---------------------------------------------------------------- screens

let bannerTimer = 0;
function showBanner(main, sub, tone, seconds) {
  $('banner-main').textContent = main;
  $('banner-sub').textContent = sub;
  $('banner').className = 'show ' + (tone || '');
  bannerTimer = seconds;
}

function setScreen(name) {
  S.screen = name;
  $('menu').hidden = name !== 'menu';
  $('pause').hidden = name !== 'paused';
  $('over').hidden = name !== 'over';
  $('hud').hidden = name === 'menu' || name === 'over';
  document.body.classList.toggle('playing', name === 'playing');
}

function clearWorld() {
  for (const s of structures) { scene.remove(s.mesh); s.bar.material.dispose(); }
  for (const e of enemies) { scene.remove(e.group); e.shell.dispose(); }
  for (const p of pickups) scene.remove(p.mesh);
  for (const p of spits) scene.remove(p.mesh);
  structures.length = enemies.length = pickups.length = spits.length = 0;
}

function resetGame() {
  clearWorld();
  Object.assign(S, { phase: 'day', sol: 1, timer: 50, ore: 100, kills: 0, built: 0, queue: [], spawnT: 0, time: 0 });
  Object.assign(player, { yaw: 0.25, pitch: -0.12, vy: 0, grounded: true, hp: 100, maxHp: 100, cool: 0, hurt: 0 });
  player.pos.set(3, 0, -11);
  player.pos.y = heightAt(3, -11);
  body.group.position.copy(player.pos);
  body.group.rotation.y = player.yaw + Math.PI;
  hub = addStructure('hub', 0, 0, 0);
  if (buildSel) selectBuild(buildSel);
  planNight();
}

function startGame() {
  initAudio();
  resetGame();
  setScreen('playing');
  showBanner('SOL 01', 'BUILD BEFORE DUSK · CONTACT ' + S.bearings.map(compassName).join(' · '), '', 4);
  grabMouse();
  canvas.focus();
}

function gameOver(why) {
  if (S.screen === 'over') return;
  const held = S.sol - 1;
  let best = held;
  try {
    best = Math.max(held, Number(localStorage.getItem('rf-best-sols')) || 0);
    localStorage.setItem('rf-best-sols', String(best));
  } catch (e) { /* storage is optional */ }
  $('over-title').textContent = why === 'hub' ? 'Outpost lost' : 'Suit breached';
  $('over-why').textContent = why === 'hub'
    ? 'The command hub went dark on night ' + S.sol + '. Next time, put barriers and turrets between it and the contact bearing.'
    : 'You went down on night ' + S.sol + '. Stay near the hub or a dome to patch your suit, and let the turrets do more of the work.';
  $('tally-sol').textContent = held;
  $('tally-best').textContent = best;
  $('tally-kills').textContent = S.kills;
  $('tally-built').textContent = S.built;
  setScreen('over');
  if (document.pointerLockElement) document.exitPointerLock();
  sfx.crash();
}

// ---------------------------------------------------------------- input

let isTouch = false, locked = false, everLocked = false, freeLook = false, lockFails = 0;

function lockFailed() {
  lockFails++;
  // No pointer lock here (some embedded viewers refuse it): steer with plain mouse movement instead.
  if (!everLocked || lockFails >= 2) {
    freeLook = true;
    if (S.screen === 'paused') setScreen('playing');
  }
}

function grabMouse() {
  if (isTouch || freeLook || locked) return;
  try {
    const p = canvas.requestPointerLock();
    if (p && p.catch) p.catch(lockFailed);
  } catch (e) { lockFailed(); }
}

document.addEventListener('pointerlockerror', lockFailed);
document.addEventListener('pointerlockchange', () => {
  locked = document.pointerLockElement === canvas;
  if (locked) {
    everLocked = true;
    lockFails = 0;
    if (S.screen === 'paused') setScreen('playing');
  } else if (S.screen === 'playing' && !freeLook && !isTouch) {
    setScreen('paused');
  }
});

function resume() {
  if (S.screen !== 'paused') return;
  if (isTouch || freeLook) setScreen('playing');
  else grabMouse();
  canvas.focus();
}

window.addEventListener('keydown', (e) => {
  if (S.screen === 'playing' && /^(Space|Arrow|Enter|Tab)/.test(e.code)) e.preventDefault();
  if (e.repeat) return;
  keys[e.code] = true;
  if (e.code === 'KeyM') toggleMute();
  if (e.code === 'KeyP' || (e.code === 'Escape' && !locked && !buildSel)) {
    if (S.screen === 'playing') setScreen('paused');
    else if (S.screen === 'paused' && e.code === 'KeyP') resume();
    return;
  }
  if (S.screen !== 'playing') return;
  const digit = /^Digit([1-4])$/.exec(e.code);
  if (digit) selectBuild(BUILD_ORDER[digit[1] - 1]);
  else if (e.code === 'KeyQ' || e.code === 'Escape') { if (buildSel) selectBuild(buildSel); }
  else if (e.code === 'KeyR') ghostTurn += Math.PI / 4;
  else if (e.code === 'Enter') startNight(true);
  else if (e.code === 'Space') input.jump = true;
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });
window.addEventListener('blur', () => {
  for (const k in keys) keys[k] = false;
  input.fire = false;
});

document.addEventListener('mousemove', (e) => {
  if (S.screen !== 'playing' || isTouch || !(locked || freeLook)) return;
  player.yaw -= e.movementX * SENS;
  player.pitch = clamp(player.pitch - e.movementY * SENS, -1.05, 0.62);
});
canvas.addEventListener('mousedown', (e) => {
  if (S.screen !== 'playing' || isTouch) return;
  initAudio();
  if (e.button === 2) { if (buildSel) selectBuild(buildSel); return; }
  if (e.button !== 0) return;
  if (!locked && !freeLook) { grabMouse(); return; }
  input.fire = true;
  input.firePressed = true;
});
window.addEventListener('mouseup', (e) => { if (e.button === 0) input.fire = false; });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

// Touch: left thumb walks, right thumb looks, buttons fire and jump.
window.addEventListener('touchstart', () => {
  if (isTouch) return;
  isTouch = true;
  $('touch').hidden = false;
}, { capture: true, passive: true });

let stickId = null, stickX0 = 0, stickY0 = 0, lookId = null, lookX = 0, lookY = 0;
const knob = $('stick').firstElementChild;
canvas.addEventListener('touchstart', (e) => {
  e.preventDefault();
  for (const t of e.changedTouches) {
    if (stickId === null && t.clientX < window.innerWidth * 0.42 && t.clientY > window.innerHeight * 0.3) {
      stickId = t.identifier; stickX0 = t.clientX; stickY0 = t.clientY;
    } else if (lookId === null) {
      lookId = t.identifier; lookX = t.clientX; lookY = t.clientY;
    }
  }
}, { passive: false });
canvas.addEventListener('touchmove', (e) => {
  e.preventDefault();
  for (const t of e.changedTouches) {
    if (t.identifier === stickId) {
      input.stickX = clamp((t.clientX - stickX0) / 48, -1, 1);
      input.stickY = clamp(-(t.clientY - stickY0) / 48, -1, 1);
      knob.style.transform = `translate(${input.stickX * 30}px, ${-input.stickY * 30}px)`;
    } else if (t.identifier === lookId && S.screen === 'playing') {
      player.yaw -= (t.clientX - lookX) * 0.0052;
      player.pitch = clamp(player.pitch - (t.clientY - lookY) * 0.0042, -1.05, 0.62);
      lookX = t.clientX; lookY = t.clientY;
    }
  }
}, { passive: false });
function touchEnd(e) {
  for (const t of e.changedTouches) {
    if (t.identifier === stickId) { stickId = null; input.stickX = input.stickY = 0; knob.style.transform = ''; }
    if (t.identifier === lookId) lookId = null;
  }
}
canvas.addEventListener('touchend', touchEnd);
canvas.addEventListener('touchcancel', touchEnd);

const fireBtn = $('t-fire');
fireBtn.addEventListener('touchstart', (e) => {
  e.preventDefault();
  initAudio();
  input.fire = true; input.firePressed = true;
  fireBtn.classList.add('on');
}, { passive: false });
const fireUp = () => { input.fire = false; fireBtn.classList.remove('on'); };
fireBtn.addEventListener('touchend', fireUp);
fireBtn.addEventListener('touchcancel', fireUp);
$('t-jump').addEventListener('touchstart', (e) => { e.preventDefault(); input.jump = true; }, { passive: false });

function press(id, fn) {
  $(id).addEventListener('click', (e) => { e.currentTarget.blur(); fn(); });
}
press('btn-start', startGame);
press('btn-again', startGame);
press('btn-resume', resume);
press('start-night', () => { startNight(true); canvas.focus(); });
for (const el of document.querySelectorAll('.slot')) {
  el.addEventListener('click', () => { el.blur(); if (S.screen === 'playing') selectBuild(el.dataset.type); canvas.focus(); });
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden && S.screen === 'playing') setScreen('paused');
});

// ---------------------------------------------------------------- HUD

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}
const ui = {
  sol: $('sol'), phase: $('phase'), timer: $('timer'), seismic: $('seismic'), ore: $('ore'), hint: $('hint'),
  suit: $('suit-fill'), suitNum: $('suit-num'), hub: $('hub-fill'), hubNum: $('hub-num'),
  vignette: $('vignette'), crosshair: $('crosshair'), startNight: $('start-night'),
  slots: [...document.querySelectorAll('.slot')],
};

function updateHud(dt) {
  setText(ui.sol, 'SOL ' + pad2(S.sol));
  const night = S.phase === 'night';
  setText(ui.phase, night ? 'NIGHT · DEFEND' : 'DAYLIGHT · BUILD');
  ui.phase.classList.toggle('night', night);
  if (night) setText(ui.timer, 'HOSTILES ' + pad2(S.queue.length + enemies.length));
  else setText(ui.timer, 'DUSK IN 00:' + pad2(Math.max(0, Math.ceil(S.timer))));
  setText(ui.seismic, night ? '' : 'SEISMIC CONTACT · ' + S.bearings.map(compassName).join(' · '));
  ui.startNight.hidden = night;
  setText(ui.ore, String(Math.floor(S.ore)));

  const sf = clamp(player.hp / player.maxHp, 0, 1);
  ui.suit.style.transform = `scaleX(${sf.toFixed(3)})`;
  ui.suit.classList.toggle('low', sf < 0.35);
  setText(ui.suitNum, String(Math.ceil(player.hp)));
  const hf = hub ? clamp(hub.hp / hub.maxHp, 0, 1) : 0;
  ui.hub.style.transform = `scaleX(${hf.toFixed(3)})`;
  ui.hub.classList.toggle('low', hf < 0.35);
  setText(ui.hubNum, String(Math.max(0, Math.ceil(hub ? hub.hp : 0))));

  for (const el of ui.slots) {
    const type = el.dataset.type;
    el.classList.toggle('sel', buildSel === type);
    el.classList.toggle('poor', S.ore < STRUCT[type].cost);
  }
  ui.crosshair.classList.toggle('build', !!buildSel);
  let hint = '';
  if (buildSel) hint = placeWhy || (isTouch ? 'FIRE TO PLACE · TAP THE SLOT AGAIN TO CANCEL' : 'CLICK TO PLACE · R ROTATE · Q CANCEL');
  else if (S.sol === 1 && !night && S.built === 0) hint = isTouch ? 'TAP A STRUCTURE BELOW, THEN FIRE TO PLACE IT' : 'PRESS 1 TO 4 TO PICK A STRUCTURE, THEN CLICK TO PLACE IT';
  else if (freeLook && !isTouch && S.time < 20) hint = 'MOVE THE MOUSE OR USE ARROW KEYS TO LOOK';
  setText(ui.hint, hint);

  const low = sf < 0.3 ? 0.35 + 0.2 * Math.sin(S.time * 6) : 0;
  ui.vignette.style.opacity = Math.max(player.hurt * 1.8, low).toFixed(2);

  if (bannerTimer > 0) {
    bannerTimer -= dt;
    if (bannerTimer <= 0) $('banner').classList.remove('show');
  }
}

const mapCanvas = $('map');
const map = mapCanvas.getContext('2d');
const MW = mapCanvas.width, MR = MW / 2, MAP_RANGE = 95;

function drawMap() {
  const g = map;
  g.clearRect(0, 0, MW, MW);
  g.save();
  g.beginPath(); g.arc(MR, MR, MR - 3, 0, Math.PI * 2); g.clip();
  g.fillStyle = 'rgba(46,20,12,.6)'; g.fillRect(0, 0, MW, MW);
  g.strokeStyle = 'rgba(255,180,84,.2)'; g.lineWidth = 2;
  for (const f of [0.33, 0.66]) { g.beginPath(); g.arc(MR, MR, (MR - 3) * f, 0, Math.PI * 2); g.stroke(); }

  const sy = Math.sin(player.yaw), cy = Math.cos(player.yaw), k = (MR - 12) / MAP_RANGE, lim = MR - 14;
  const at = (wx, wz, pin) => {
    const dx = wx - player.pos.x, dz = wz - player.pos.z;
    let x = (dx * cy - dz * sy) * k, y = (dx * sy + dz * cy) * k;
    const d = Math.hypot(x, y);
    if (d > lim) { if (!pin) return null; x *= lim / d; y *= lim / d; }
    return [MR + x, MR + y];
  };

  g.fillStyle = '#7fe7ff';
  for (const s of structures) {
    const p = at(s.pos.x, s.pos.z, s === hub);
    if (!p) continue;
    const size = s === hub ? 16 : s.type === 'dome' ? 12 : 7;
    g.fillRect(p[0] - size / 2, p[1] - size / 2, size, size);
  }
  g.fillStyle = 'rgba(127,231,255,.7)';
  for (const o of pickups) {
    const p = at(o.mesh.position.x, o.mesh.position.z, false);
    if (p) { g.beginPath(); g.arc(p[0], p[1], 2.5, 0, Math.PI * 2); g.fill(); }
  }
  if (S.phase === 'day') {
    g.strokeStyle = '#ff7be9'; g.lineWidth = 4;
    for (const b of S.bearings) {
      const p = at(Math.sin(b) * 900, -Math.cos(b) * 900, true);
      g.beginPath(); g.arc(p[0], p[1], 9, 0, Math.PI * 2); g.stroke();
    }
  }
  g.fillStyle = '#ff5ce6';
  for (const e of enemies) {
    const p = at(e.pos.x, e.pos.z, true);
    g.beginPath(); g.arc(p[0], p[1], e.kindName === 'brute' ? 8 : 4.5, 0, Math.PI * 2); g.fill();
  }
  const north = at(player.pos.x, player.pos.z - 5000, true);
  g.fillStyle = '#f4e8da'; g.font = '600 20px ui-monospace, Menlo, monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('N', north[0], north[1]);

  g.fillStyle = '#ffb454';
  g.beginPath(); g.moveTo(MR, MR - 12); g.lineTo(MR + 8, MR + 9); g.lineTo(MR, MR + 4); g.lineTo(MR - 8, MR + 9); g.closePath(); g.fill();
  g.restore();
  g.strokeStyle = 'rgba(255,180,84,.45)'; g.lineWidth = 3;
  g.beginPath(); g.arc(MR, MR, MR - 3, 0, Math.PI * 2); g.stroke();
}

// ---------------------------------------------------------------- loop

function update(dt) {
  S.time += dt;
  updatePhase(dt);
  updateCamera(); // aim first, so shots and the placement preview use this frame's view
  updateGhost();
  updatePlayer(dt);
  if (S.screen !== 'playing') return;
  updateStructures(dt);
  updateEnemies(dt);
  updateSpits(dt);
  updatePickups(dt);
  updateCamera();
  updateHud(dt);
}

let last = performance.now(), clock = 0, frameNo = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const raw = (now - last) / 1000;
  last = now;
  const dt = Math.min(0.05, raw);
  clock += dt;
  frameNo++;
  if (S.screen === 'playing') {
    update(dt);
    watchFrameRate(raw);
    if (frameNo % 4 === 0) drawMap();
  } else if (S.screen !== 'paused') {
    orbitCamera(dt);
  }
  const wantNight = S.screen !== 'menu' && S.phase === 'night' ? 1 : 0;
  S.night += (wantNight - S.night) * Math.min(1, dt * 0.55);
  applyEnv(S.night);
  updateEffects(dt, clock);
  render();
}

resetGame();
setScreen('menu');
requestAnimationFrame(frame);

// Handy when testing from the browser console.
window.__rf = { S, player, structures, enemies, input, startNight, addOre, damageStructure, hurtPlayer, tick: update };
