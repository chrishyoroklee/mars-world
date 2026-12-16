// Red Foothold: game rules, input, HUD and the frame loop.

import * as T from 'three';
import { clamp, lerp, rand, grand, chance, seedGame, lerpAngle, raySphere, compassName } from './util.js';
import {
  canvas, scene, camera, heightAt, rayTerrain, WORLD_RADIUS, boulders, setEnvironment, followLight, headlamp,
  emit, puff, flash, fireTracer, updateEffects, watchFrameRate, render,
} from './world.js';
import { MAT, makePlayer, makeStructure, makeGhost, makeCreature, pulseGlow, pickupGeo, spitGeo, spitMat } from './models.js';
import { initAudio, toggleMute, sfx, updateMusic, cue, setListener, audioStats, audioContext } from './audio.js';
import { account, MODES, initAccount, onAccountChange, setCallsign, setDifficulty, putSave, clearSave, submitRun, loadRankings } from './account.js';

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
  brute: { hp: 230, speed: 2.9, dmg: 22, every: 1.5, r: 1.9, scale: 2.6, h: 0.6, hitR: 0.9, ore: 60, color: [3.2, 0.6, 0.4] },
};

const AMBER = [3, 1.9, 0.7], ICE = [1.1, 2.5, 3], WHITE = [2.5, 2.5, 2.5];
const SMOKE = { tint: [0.1, 0.09, 0.09], alpha: 0.5, rise: 1.6 };
const CALM = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const CAM_DIST = 5.2;
const BUILD_RADIUS = 78;
const TURRET_RANGE = 30;
const SWARM = 0.2; // how fast the nights grow before the horde swells: creatures per sol, squared
const FIELD_MAX = 80;
const BRUTE_SWELL = 1; // how closely the number of brutes follows the size of the horde (0: not at all, 1: in step)
const DEAR = 1.1; // past a couple of dozen of one structure, each further one costs this many times the last // never more creatures than this on the field at once, whatever the sol
const RALLY = 62; // how far out a broken wave falls back to: well beyond the turrets
const BUILD_REACH = 18; // how far from the pilot a structure can be placed
// The rifle can be rebuilt for ore, one mark at a time. Each mark adds more than the one before it:
// 12, 20, 30, 42, 56, 72, 90, 110, 132 and 156 damage a round.
const RIFLE = { damage: 12, rate: 7.5, marks: 9 };
const MARK = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

// How a wave is put together. Every one is made of the same three creatures: what differs is the mix,
// the order they surface in, how many sides they use, and whether they will fall back.
const FORMATION = {
  swarm: { name: 'SWARM', spit: 0 },                                  // crawlers only
  line: { name: 'SKIRMISH LINE', spit: 0.2, spitLast: true },         // crawlers in front, a few spitters behind them
  siege: { name: 'SIEGE LINE', spit: 0.5, spitFirst: true },          // half of it spitters, set up first to work on the guns
  pincer: { name: 'PINCER', spit: 0.2, fronts: 2 },                   // two sides at once
  spear: { name: 'SPEARHEAD', spit: 0.15, spitLast: true, bruteFirst: true }, // a brute leads and the pack follows it in
  runners: { name: 'RUNNERS', spit: 0, pace: 1.3, hold: true },       // fast crawlers that never fall back
  all: { name: 'ALL FRONTS', spit: 0.25, fronts: 9 },                 // everything left, from every side
};
const SPITTER_WORTH = 1.5, RUNNER_WORTH = 1.2; // what one costs out of a wave's strength, in crawlers
// Which formation each wave of a night takes. `brute` is true on a night that has brutes.
const PLAYBOOK = {
  // Easy: they come straight on, one side at a time.
  easy: (sol, i, last, brute) => (last ? (brute ? 'spear' : sol >= 6 ? 'all' : 'line') : i % 2 ? 'line' : 'swarm'),
  // Medium: a probe, then they work on the guns, come round the side or send a brute in front. Everything at the end.
  medium: (sol, i, last, brute) => (last ? 'all' : i === 0 ? 'swarm' : brute && i === 1 ? 'spear' : (sol + i) % 2 ? 'siege' : 'pincer'),
  // Hard: runners to pin you down, brutes early, two sides at once, the guns picked off from range.
  hard: (sol, i, last, brute) => (last ? 'all' : i === 0 ? 'runners' : brute && i === 1 ? 'spear' : (sol + i) % 2 ? 'pincer' : 'siege'),
};
const WAVES = {
  easy: (sol) => (sol < 3 ? 2 : 3),
  medium: (sol) => (sol < 3 ? 2 : sol < 6 ? 3 : 4),
  hard: (sol) => (sol < 2 ? 2 : sol < 4 ? 3 : sol < 8 ? 4 : 5),
};

// What each difficulty changes. A creature is exactly as tough, as fast and as dangerous on sol 30 as on sol 1:
// what grows is the horde. Each sol brings `swell` times as many as the last and lets more of them be on the
// field at once (`alive`, plus `crowd` a sol), while each further turret, drill or dome costs more than the
// last (`step`), so no base holds forever: the question is how long.
const DIFFICULTY = {
  easy: {
    name: 'EASY', blurb: 'More ore, longer days, weaker creatures. They come straight at you, one side at a time. A good first landing.',
    ore: 130, firstDay: 55, day: 45, hp: 1, dmg: 1, speed: 1, count: 1, swell: 1.18, drop: 1, alive: 30, crowd: 5,
    step: { turret: 15, drill: 20, dome: 40 }, spitterFrom: 3, spitRange: 26, bruteEvery: 5, plating: 0.8, fronts: 0, lull: 8, gun: [50, 1.5],
  },
  medium: {
    name: 'MEDIUM', blurb: 'The intended fight. They probe first, then pick at your turrets from range, come round the side, or send a brute in front.',
    ore: 100, firstDay: 50, day: 40, hp: 1.2, dmg: 1.2, speed: 1.08, count: 1.15, swell: 1.2, drop: 0.9, alive: 36, crowd: 5,
    step: { turret: 20, drill: 25, dome: 60 }, spitterFrom: 2, spitRange: 29, bruteEvery: 4, plating: 0.7, fronts: 0, lull: 6, gun: [60, 1.55],
  },
  hard: {
    name: 'HARD', blurb: 'Less ore, shorter days, more waves. Runners that never retreat, two sides at once, spitters that outrange your turrets: you carry the fight.',
    ore: 90, firstDay: 45, day: 35, hp: 1.4, dmg: 1.45, speed: 1.15, count: 1.3, swell: 1.22, drop: 0.8, alive: 42, crowd: 6,
    step: { turret: 25, drill: 30, dome: 80 }, spitterFrom: 2, spitRange: 33, bruteEvery: 3, plating: 0.55, fronts: 1, lull: 4.5, gun: [80, 1.6],
  },
};
const SENS = 0.0022;

// ---------------------------------------------------------------- state

const S = {
  screen: 'menu', mode: 'medium', phase: 'day', sol: 1, timer: 50, dayLen: 50, dayFrom: 0.3, dayT: 0.3, ore: 100, night: 0,
  kills: 0, built: 0, queue: [], spawnT: 0, bearings: [], time: 0, shake: 0, shots: 0, hits: 0, blocked: 0, lost: 0,
  gun: 0, // the rifle's mark: 0 is the one you land with
  // The night comes in waves: `waves` is the plan, `wave` the one under way, `stage` 'attack' or 'lull'.
  waves: [], wave: 0, stage: '', stageT: 0, waveSize: 0, dragT: 0, duskCued: false, rush: false,
};
const player = {
  pos: new T.Vector3(3, 0, -11), yaw: 0.25, pitch: -0.12, vy: 0, grounded: true,
  hp: 100, maxHp: 100, cool: 0, hurt: 0, stride: 0, kick: 0, effort: 0,
};
const structures = [];
const enemies = [];
const pickups = [];
const spits = [];
let hub = null;
let buildSel = null;
let ghostTurn = 0;
let placeWhy = '';
let uid = 0; // every structure and creature in a run gets a number an agent can refer to

// Agent play. `#agent` (or `#agent-123` for a fixed seed) in the address opens the game in step mode for an agent
// that looks at the screen and presses keys; window.RedFoothold drives the same thing from a script.
// While `agent` is set, time only moves when the agent acts, and nothing is saved or ranked.
const AGENT_HASH = /^#agent(?:[-=:](\d{1,9}))?$/.exec(location.hash);
const TICK = 1 / 30;
let agent = null; // { seed, ui, draw, tick, pending, result, note }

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
  const pos = new T.Vector3(x, heightAt(x, z), z);
  mesh.position.copy(pos);
  mesh.rotation.y = type === 'turret' ? 0 : yaw;
  scene.add(mesh);
  const bar = new T.Sprite(new T.SpriteMaterial({ color: 0x7fe7ff, depthTest: false, transparent: true, fog: false }));
  bar.position.set(0, def.h + 0.7, 0);
  bar.renderOrder = 10;
  bar.visible = false;
  mesh.add(bar);
  const s = {
    id: ++uid, type, def, mesh, bar, yaw, pos, r: def.r, hp: def.hp, maxHp: def.hp, dead: false, t: 0, cool: grand(0.4),
    rise: type === 'hub' ? 1 : 0, smoke: 0,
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
  S.lost++;
  scene.remove(s.mesh);
  s.bar.material.dispose();
  emit(s.pos.x, s.pos.y + 1.2, s.pos.z, AMBER, 60, 11, 1.1);
  emit(s.pos.x, s.pos.y + 1.2, s.pos.z, WHITE, 24, 7, 0.6);
  puff(s.pos.x, s.pos.y + 1, s.pos.z, 14, 4, 1.6, 3.2, SMOKE);
  puff(s.pos.x, s.pos.y + 0.4, s.pos.z, 12, 6, 1.4, 2.6);
  flash(s.pos.x, s.pos.y + 2, s.pos.z, AMBER, 400);
  addShake(0.6, s.pos);
  sfx.wreck(s.pos.x, s.pos.z);
  if (s.type === 'dome') { player.maxHp -= 25; player.hp = Math.min(player.hp, player.maxHp); }
  if (s === hub) gameOver('hub');
  else showBanner(s.def.name.toUpperCase() + ' LOST', '', 'alarm', 1.6);
}

function updateStructures(dt) {
  for (let i = structures.length - 1; i >= 0; i--) {
    const s = structures[i];
    if (s.dead) { structures.splice(i, 1); continue; }
    if (s.rise < 1) {
      // New structures push up out of the regolith before they switch on.
      s.rise = Math.min(1, s.rise + dt * 1.1);
      const k = 1 - s.rise;
      s.mesh.position.y = s.pos.y - k * k * (s.def.h + 0.6);
      if (Math.random() < dt * 22) puff(s.pos.x + rand(-1, 1) * s.r, s.pos.y + 0.2, s.pos.z + rand(-1, 1) * s.r, 1, 1.5, 0.8, 1.6);
      if (s.rise >= 1) { addShake(0.18, s.pos); puff(s.pos.x, s.pos.y + 0.2, s.pos.z, 10, 4.5, 1.0, 2.2); }
      continue;
    }
    if (S.phase === 'day' && s.hp < s.maxHp) s.hp = Math.min(s.maxHp, s.hp + s.maxHp * 0.035 * dt);
    const f = s.hp / s.maxHp;
    if (f < 0.5) {
      s.smoke -= dt;
      if (s.smoke <= 0) {
        s.smoke = 0.1 + f * 0.5;
        puff(s.pos.x + rand(-0.4, 0.4) * s.r, s.pos.y + s.def.h * 0.8, s.pos.z + rand(-0.4, 0.4) * s.r, 1, 0.5, 0.7, 2.6, SMOKE);
        if (Math.random() < 0.3) emit(s.pos.x + rand(-0.5, 0.5) * s.r, s.pos.y + s.def.h * 0.6, s.pos.z + rand(-0.5, 0.5) * s.r, AMBER, 4, 3, 0.4);
      }
    }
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
        sfx.haul(s.pos.x, s.pos.z);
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
          flash(_a.x, _a.y, _a.z, ICE, 45);
          sfx.turret(s.pos.x, s.pos.z);
          // A brute's plating turns part of a turret round; the rifle goes through it.
          if (best.kindName === 'brute') { damageEnemy(best, 9 * DIFFICULTY[S.mode].plating); sfx.clank(best.pos.x, best.pos.z); }
          else damageEnemy(best, 9);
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

/** What the next structure of this type costs: each turret, drill or dome standing makes the next one dearer. */
function costOf(type) {
  const step = DIFFICULTY[S.mode].step[type] || 0;
  let standing = 0;
  if (step) for (const s of structures) if (!s.dead && s.type === type) standing++;
  // A steady rise at first; a big base then compounds, so the takings of a huge night do not buy a wall of guns.
  return step ? Math.round(Math.max(STRUCT[type].cost + step * standing, STRUCT[type].cost * Math.pow(DEAR, standing))) : STRUCT[type].cost;
}

function placementProblem(type, x, z) {
  const def = STRUCT[type];
  if (S.ore < costOf(type)) return 'NOT ENOUGH ORE';
  if (Math.hypot(x, z) > BUILD_RADIUS) return 'TOO FAR FROM THE HUB';
  for (const s of structures) {
    if (Math.hypot(x - s.pos.x, z - s.pos.z) < def.r + s.r - 0.1) return 'TOO CLOSE TO ANOTHER STRUCTURE';
  }
  for (const e of enemies) {
    if (Math.hypot(x - e.pos.x, z - e.pos.z) < def.r + e.r) return 'SOMETHING IS IN THE WAY';
  }
  for (const b of boulders) {
    if (Math.hypot(x - b.x, z - b.z) < def.r + b.r) return 'A BOULDER IS IN THE WAY';
  }
  return '';
}

function updateGhost() {
  if (!buildSel || agent) return; // an agent places by naming or clicking a spot, with no preview
  const def = STRUCT[buildSel];
  const g = ghosts[buildSel];
  const t = rayTerrain(camPos, camDir, 70);
  let x, z;
  if (t > 0) { x = camPos.x + camDir.x * t; z = camPos.z + camDir.z * t; }
  else { x = player.pos.x - Math.sin(player.yaw) * BUILD_REACH; z = player.pos.z - Math.cos(player.yaw) * BUILD_REACH; }
  let dx = x - player.pos.x, dz = z - player.pos.z, d = Math.hypot(dx, dz);
  if (d < 1e-3) { dx = -Math.sin(player.yaw); dz = -Math.cos(player.yaw); d = 1; }
  const k = clamp(d, def.r + 1.4, BUILD_REACH) / d;
  x = player.pos.x + dx * k; z = player.pos.z + dz * k;
  g.position.set(x, heightAt(x, z), z);
  g.rotation.y = buildSel === 'turret' ? 0 : player.yaw + ghostTurn;
  g.visible = true;
  placeWhy = placementProblem(buildSel, x, z);
  MAT.ghost.color.setHex(placeWhy ? 0xff5a45 : 0x7fe7ff);
}

/** Pay for a structure and raise it. The caller has already checked the spot with placementProblem. */
function construct(type, x, z, yaw) {
  S.ore -= costOf(type);
  S.built++;
  const s = addStructure(type, x, z, yaw);
  emit(x, s.pos.y + 0.4, z, ICE, 24, 5, 0.6);
  puff(x, s.pos.y + 0.2, z, 8, 3.5, 0.9, 1.8);
  sfx.build(x, z, type);
  saveSoon();
  return s;
}

function tryPlace() {
  if (!buildSel) return;
  const g = ghosts[buildSel];
  if (placeWhy || !g.visible) { sfx.deny(); return; }
  construct(buildSel, g.position.x, g.position.z, g.rotation.y);
  if (buildSel !== 'wall' || S.ore < costOf(buildSel)) selectBuild(buildSel);
}

// ---------------------------------------------------------------- creatures

function spawnEnemy(kindName) {
  const kind = KIND[kindName];
  const w = S.waves[S.wave];
  const from = w ? w.bearings : S.bearings;
  const bearing = from[Math.floor(chance() * from.length)] + grand(-0.32, 0.32);
  const r = grand(72, 92);
  const x = Math.sin(bearing) * r, z = -Math.cos(bearing) * r;
  const { group, shell, legs } = makeCreature(kindName);
  scene.add(group);
  // The same creature every night: only the numbers change (see nightRoster).
  const d = DIFFICULTY[S.mode];
  const hp = kind.hp * d.hp;
  enemies.push({
    id: ++uid, kindName, kind, group, shell, legs, hp, maxHp: hp, r: kind.r,
    speed: kind.speed * d.speed * grand(0.9, 1.1) * (w && kindName === 'crawler' ? w.pace : 1),
    dmg: kind.dmg * d.dmg,
    pos: new T.Vector3(x, heightAt(x, z), z), target: null, think: 0, atk: grand(0.5), flash: 0, rise: 0,
    step: rand(6), dead: false, facing: 0, call: rand(1.5, 6), home: bearing, flee: false, hold: !!(w && w.hold),
    kvx: 0, kvz: 0, // the shove a rifle round gave it, in metres a second
  });
  sfx.emerge(x, z, kindName);
  puff(x, heightAt(x, z) + 0.2, z, 9, 2.5 * kind.scale, 0.7 * kind.scale, 2.2);
}

function pickTarget(e) {
  let best = player, bestScore = Math.hypot(player.pos.x - e.pos.x, player.pos.z - e.pos.z);
  for (const s of structures) {
    if (s.dead) continue;
    let score = Math.max(0, Math.hypot(s.pos.x - e.pos.x, s.pos.z - e.pos.z) - s.r) * 1.15;
    if (s === hub) score *= 0.8;
    if (e.kind.ranged && s.type === 'turret') score *= 0.55; // spitters go for the guns first
    if (score < bestScore) { bestScore = score; best = s; }
  }
  return best;
}

/** The ore a creature is worth when it dies. */
const bountyOf = (e) => Math.round(e.kind.ore * DIFFICULTY[S.mode].drop);

/** Hurt a creature. Returns true if that killed it. */
function damageEnemy(e, dmg) {
  if (e.dead) return false;
  e.hp -= dmg;
  e.flash = 0.08;
  if (e.hp > 0) { sfx.hit(e.pos.x, e.pos.z); return false; }
  e.dead = true;
  S.kills++;
  const k = e.kind, y = e.pos.y + k.h * k.scale;
  emit(e.pos.x, y, e.pos.z, k.color, 26 * k.scale, 7 * k.scale, 0.8);
  emit(e.pos.x, y, e.pos.z, WHITE, 6, 4, 0.3);
  puff(e.pos.x, e.pos.y + 0.3, e.pos.z, 4 * k.scale, 2, 0.6 * k.scale, 1.6);
  flash(e.pos.x, y + 0.5, e.pos.z, k.color, 60 * k.scale);
  if (e.kindName === 'brute') addShake(0.5, e.pos);
  sfx.kill(e.pos.x, e.pos.z, e.kindName);
  // Every kill pays, straight into the store: the bigger the horde, the bigger the night's takings.
  addOre(bountyOf(e));
  if (e.kindName === 'brute') sfx.pickup();
  scene.remove(e.group);
  e.shell.dispose();
  return true;
}

function strike(e) {
  const t = e.target;
  if (t === player) {
    sfx.bite(e.pos.x, e.pos.z);
    hurtPlayer(e.dmg);
    emit(player.pos.x, player.pos.y + 1.2, player.pos.z, e.kind.color, 8, 4, 0.3);
  } else {
    sfx.maul(t.pos.x, t.pos.z, e.kindName === 'brute');
    damageStructure(t, e.dmg);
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
  spits.push({ mesh, vel, life: 3.5, dmg: e.dmg });
  sfx.spit(e.pos.x, e.pos.z);
}

function updateEnemies(dt) {
  for (let i = enemies.length - 1; i >= 0; i--) {
    const e = enemies[i];
    if (e.dead) { enemies.splice(i, 1); continue; }
    e.rise = Math.min(1, e.rise + dt * 1.5);
    e.call -= dt;
    if (e.call <= 0) { e.call = rand(3, 9); sfx.voice(e.pos.x, e.pos.z, e.kindName); }
    e.think -= dt;
    if (e.think <= 0 || !e.target || e.target.dead) {
      e.target = pickTarget(e);
      e.think = grand(0.5, 0.9);
    }
    const t = e.target;
    // A broken wave falls back the way it came and waits beyond the guns for the next one.
    let dx = e.flee ? Math.sin(e.home) * RALLY - e.pos.x : t.pos.x - e.pos.x;
    let dz = e.flee ? -Math.cos(e.home) * RALLY - e.pos.z : t.pos.z - e.pos.z;
    const dist = Math.hypot(dx, dz) || 1e-4;
    dx /= dist; dz /= dist;
    const gap = e.flee ? 99 : t === player ? dist - 0.55 : footprint(e.pos.x, e.pos.z, t, _n);

    let moving = e.rise >= 1 && !(e.flee && dist < 2.5);
    if (e.flee) {
      // no stopping to fight on the way out
    } else if (moving && e.kind.ranged && dist < (S.rush ? 9 : DIFFICULTY[S.mode].spitRange)) {
      moving = false;
      e.atk -= dt;
      if (e.atk <= 0) { e.atk = e.kind.every; spit(e); }
    } else if (moving && gap <= e.r + 0.3) {
      moving = false;
      e.atk -= dt;
      if (e.atk <= 0) { e.atk = e.kind.every; strike(e); }
    }

    if (moving) {
      const pace = e.flee ? e.speed * 1.3 : e.speed;
      let vx = dx * pace + e.kvx, vz = dz * pace + e.kvz;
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
          if (s !== t && !e.flee) { e.target = s; e.think = 2.5; }
        }
      }
      for (const b of boulders) {
        const bx = e.pos.x - b.x, bz = e.pos.z - b.z, d = Math.hypot(bx, bz), min = e.r + b.r;
        if (d < min && d > 1e-4) { e.pos.x += bx / d * (min - d); e.pos.z += bz / d * (min - d); }
      }
      const stride = Math.floor(e.step / Math.PI);
      e.step += dt * e.speed * 2.4 / e.kind.scale;
      if (e.kindName === 'brute' && Math.floor(e.step / Math.PI) !== stride) { sfx.stomp(e.pos.x, e.pos.z); addShake(0.07, e.pos); }
      if (Math.random() < dt * 2.5 * e.kind.scale) puff(e.pos.x, e.pos.y + 0.1, e.pos.z, 1, 0.6, 0.35 * e.kind.scale, 1.1, { alpha: 0.2 });
    }

    e.pos.y = heightAt(e.pos.x, e.pos.z);
    e.facing = lerpAngle(e.facing, Math.atan2(-dx, -dz), Math.min(1, dt * 8));
    const grow = e.kind.scale * (0.25 + 0.75 * e.rise);
    e.group.scale.setScalar(grow);
    e.group.position.set(e.pos.x, e.pos.y - (1 - e.rise) * 0.9 * e.kind.scale, e.pos.z);
    e.group.rotation.y = e.facing;
    for (let j = 0; j < e.legs.length; j++) e.legs[j].rotation.y = Math.sin(e.step + j * 1.9) * 0.45;
    const ease = Math.exp(-KNOCK_FADE * dt);
    e.kvx *= ease; e.kvz *= ease;
    if (e.flash > 0) {
      // A struck creature flares white and recoils for an instant.
      e.flash -= dt;
      e.shell.emissive.setScalar(e.flash > 0 ? 2 : 0);
      if (e.flash > 0) e.group.scale.setScalar(grow * (1 + e.flash * 1.6));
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
      sfx.splash(m.x, m.z);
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
  S.shake = Math.min(1, S.shake + 0.35 + dmg * 0.012);
  sfx.hurt();
  if (player.hp <= 0) { player.hp = 0; gameOver('suit'); }
}

const rifleDamage = (mark) => RIFLE.damage + 7 * mark + mark * mark;
/** What the next mark of the rifle costs, or null once it is at its last. */
const rifleCost = () => (S.gun >= RIFLE.marks ? null : Math.round(DIFFICULTY[S.mode].gun[0] * Math.pow(DIFFICULTY[S.mode].gun[1], S.gun) / 5) * 5);

/** Spend ore on the next mark of the rifle. Returns { ok, level, damage, cost } or { ok: false, reason }. */
function upgradeRifle() {
  if (S.screen !== 'playing') return { ok: false, reason: 'NOT IN A RUN' };
  const cost = rifleCost();
  if (cost === null) { sfx.deny(); return { ok: false, reason: 'THE RIFLE IS AT ITS LAST MARK' }; }
  if (S.ore < cost) { sfx.deny(); showBanner('NOT ENOUGH ORE', 'RIFLE MARK ' + MARK[S.gun + 1] + ' COSTS ' + cost, 'alarm', 1.4); return { ok: false, reason: 'NOT ENOUGH ORE' }; }
  S.ore -= cost;
  S.gun++;
  const x = player.pos.x, y = player.pos.y + 1.3, z = player.pos.z;
  emit(x, y, z, ICE, 30, 5, 0.7);
  flash(x, y, z, ICE, 120);
  sfx.upgrade(S.gun);
  showBanner('RIFLE MARK ' + MARK[S.gun], 'DAMAGE ' + rifleDamage(S.gun - 1) + ' → ' + rifleDamage(S.gun) + ' · +' + Math.round((rifleDamage(S.gun) / rifleDamage(S.gun - 1) - 1) * 100) + '%', '', 2.4);
  saveSoon();
  return { ok: true, level: S.gun, damage: rifleDamage(S.gun), cost };
}

const KNOCK_FADE = 12; // how fast a shove dies away, per second
const PIERCE_MAX = 6; // the most creatures one round can pass through
const inLine = [];

// ---- what the pilot is told when a round lands: a mark on the sight, the damage, the creature's health, a sound
const aim = { e: null, until: 0, name: '', left: 0 };
const numbers = { pool: null, next: 0 };
const _w = new T.Vector3();
/** Float a figure up from a point in the world. */
function floatNumber(at, text, tone) {
  const box = $('dmg');
  if (!box || !canvas.clientWidth) return;
  camera.updateMatrixWorld();
  _v.copy(at).project(camera);
  if (_v.z > 1) return;
  if (!numbers.pool) numbers.pool = Array.from({ length: 14 }, () => box.appendChild(document.createElement('span')));
  const el = numbers.pool[numbers.next = (numbers.next + 1) % numbers.pool.length];
  const side = ((numbers.next % 3) - 1) * 30; // fan them out so a burst stays readable
  el.textContent = text;
  el.className = tone;
  el.style.left = ((_v.x * 0.5 + 0.5) * canvas.clientWidth + side).toFixed(0) + 'px';
  el.style.top = ((-_v.y * 0.5 + 0.5) * canvas.clientHeight).toFixed(0) + 'px';
  if (el.animate) {
    el.animate(CALM
      ? [{ opacity: 1 }, { opacity: 0 }]
      : [{ opacity: 1, transform: 'translate(-50%,-50%) scale(1.5)' }, { opacity: 1, transform: 'translate(-50%,-120%) scale(1)', offset: 0.25 }, { opacity: 0, transform: 'translate(-50%,-260%) scale(0.9)' }],
      { duration: tone === 'kill' ? 900 : 650, easing: 'ease-out', fill: 'forwards' });
  }
}
/** A rifle round has struck a creature. `nth` counts the ones it had already gone through. */
function landed(e, dmg, killed, at, nth = 0) {
  const left = killed ? 0 : clamp(e.hp / e.maxHp, 0, 1);
  if (nth > 0) {
    // Further down the line: the figure, a little extra jolt, and the kill ring if it fell.
    _w.set(e.pos.x, Math.max(at.y, e.pos.y + e.kind.h * e.kind.scale * 2) + 0.5, e.pos.z);
    floatNumber(_w, killed ? '+' + bountyOf(e) + ' ORE' : String(Math.round(dmg)), killed ? 'kill' : '');
    S.shake = Math.min(1, S.shake + 0.03);
    if (killed) sfx.confirm(0, true, false);
    return;
  }
  aim.e = e; aim.name = e.kindName.toUpperCase(); aim.left = left; aim.until = S.time + (killed ? 0.7 : 1.8);
  // The figure rises from just above the creature, clear of the flare where the round went in.
  _w.set(e.pos.x, Math.max(at.y, e.pos.y + e.kind.h * e.kind.scale * 2) + 0.5, e.pos.z);
  floatNumber(_w, killed ? '+' + bountyOf(e) + ' ORE' : String(Math.round(dmg)), killed ? 'kill' : dmg >= e.maxHp * 0.25 ? 'heavy' : '');
  const mark = $('hitmark');
  if (mark) {
    mark.className = killed ? 'kill' : 'on';
    if (mark.animate) mark.animate([{ opacity: 1, transform: 'scale(' + (killed ? 1.7 : 1.25) + ')' }, { opacity: 0, transform: 'scale(1)' }], { duration: killed ? 380 : 170, easing: 'ease-out', fill: 'forwards' });
  }
  S.shake = Math.min(1, S.shake + (killed ? 0.1 : 0.03));
  sfx.confirm(left, killed, e.kindName === 'brute');
  // Phones that can buzz, buzz.
  if (isTouch && navigator.vibrate) { try { navigator.vibrate(killed ? 30 : 10); } catch (err) { /* optional */ } }
}

const _tint = [0, 0, 0];
function shoot() {
  player.cool = 1 / RIFLE.rate;
  S.shots++;
  let bestT = rayTerrain(camPos, camDir, 170);
  if (bestT < 0) bestT = 170;
  let plate = false; // plate: the round struck one of our own structures
  for (const s of structures) {
    if (s.dead) continue;
    const t = raySphere(camPos, camDir, s.pos.x, s.pos.y + s.def.h * 0.45, s.pos.z, s.r * 0.95);
    if (t > CAM_DIST * 0.6 && t < bestT) { bestT = t; plate = true; }
  }
  // Every creature on the line of fire, nearest first, as far as the ground or a structure stops the round.
  inLine.length = 0;
  for (const e of enemies) {
    if (e.dead) continue;
    const k = e.kind;
    const t = raySphere(camPos, camDir, e.pos.x, e.pos.y + k.h * k.scale, e.pos.z, k.hitR * k.scale);
    if (t > CAM_DIST * 0.6 && t < bestT) inLine.push({ e, t });
  }
  inLine.sort((a, b) => a.t - b.t);
  // A round spends its damage on the first creature and carries what is left into the next one behind it,
  // so a rebuilt rifle goes through a pack. A round that stops in a body stops there.
  let power = rifleDamage(S.gun), struck = 0;
  const flat = Math.hypot(camDir.x, camDir.z) || 1;
  for (const { e, t } of inLine) {
    if (struck >= PIERCE_MAX) break;
    const dmg = power, before = e.hp, share = clamp(dmg / e.maxHp, 0, 1);
    _b.copy(camPos).addScaledVector(camDir, t);
    emit(_b.x, _b.y, _b.z, e.kind.color, 8 + Math.round(share * 14), 5 + share * 4, 0.35);
    emit(_b.x, _b.y, _b.z, WHITE, 3, 6, 0.18);
    // The round shoves it back: the bigger the bite out of its health, the harder the shove.
    const shove = Math.min(0.8, share * 1.6) * KNOCK_FADE;
    e.kvx = camDir.x / flat * shove; e.kvz = camDir.z / flat * shove;
    const killed = damageEnemy(e, dmg);
    landed(e, Math.min(dmg, before), killed, _b, struck);
    struck++;
    power = dmg - before;
    if (power <= 0) { bestT = t; break; }
  }
  const hit = struck > 0;
  const lands = bestT < 169 && (!hit || power > 0); // the round ends on the ground or on a structure
  if (hit && power > 0 && !lands) bestT = inLine[struck - 1].t + 6; // it went clean through and on into the dark
  _b.copy(camPos).addScaledVector(camDir, bestT);
  const sy = Math.sin(player.yaw), cy = Math.cos(player.yaw);
  _a.set(player.pos.x + cy * 0.4 - sy * 1.25, player.pos.y + 1.32, player.pos.z - sy * 0.4 - cy * 1.25);
  // A rebuilt rifle burns hotter: the tracer whitens and thickens with each mark.
  const hot = S.gun / RIFLE.marks;
  for (let i = 0; i < 3; i++) _tint[i] = lerp(AMBER[i], ICE[i] * 1.5, hot);
  fireTracer(_a, _b, _tint, 0.07 + 0.07 * hot);
  emit(_a.x, _a.y, _a.z, _tint, 3 + Math.round(hot * 4), 2.5, 0.12, 0);
  flash(_a.x, _a.y, _a.z, _tint, 90 + 90 * hot);
  player.kick = Math.min(0.05, player.kick + 0.011);
  S.shake = Math.min(1, S.shake + 0.035);
  sfx.shoot(S.gun);
  if (hit) S.hits++;
  if (lands) {
    if (plate && !hit) S.blocked++;
    if (plate) sfx.clank(_b.x, _b.z);
    else sfx.dirt(_b.x, _b.z);
    puff(_b.x, _b.y + 0.1, _b.z, 2, 1.2, 0.3, 0.9, { rise: 1.2 });
    emit(_b.x, _b.y, _b.z, AMBER, 2, 3, 0.2);
  }
}

let alarmIn = 0; // seconds until the next low-suit warning tone
function updatePlayer(dt) {
  player.yaw -= ((keys.ArrowRight ? 1 : 0) - (keys.ArrowLeft ? 1 : 0)) * 2.3 * dt;
  player.pitch = clamp(player.pitch + ((keys.ArrowUp ? 1 : 0) - (keys.ArrowDown ? 1 : 0)) * 1.4 * dt, -1.05, 0.62);
  if (freeLook && !locked && !isTouch) {
    player.yaw -= edge.x * 2.4 * dt;
    player.pitch = clamp(player.pitch - edge.y * 1.1 * dt, -1.05, 0.62);
  }

  let mx = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0) + input.stickX;
  let mz = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0) + input.stickY;
  const len = Math.hypot(mx, mz);
  if (len > 1) { mx /= len; mz /= len; }
  const sprint = !!(keys.ShiftLeft || keys.ShiftRight);
  const speed = sprint ? 9.5 : 6.2;
  player.effort = lerp(player.effort, Math.max(sprint && len > 0.1 ? 1 : 0, 1 - player.hp / player.maxHp), dt * 0.6);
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
  for (const b of boulders) {
    const bx = player.pos.x - b.x, bz = player.pos.z - b.z, d = Math.hypot(bx, bz), min = b.r + 0.45;
    if (d < min && d > 1e-4) { player.pos.x += bx / d * (min - d); player.pos.z += bz / d * (min - d); }
  }

  const ground = heightAt(player.pos.x, player.pos.z);
  if (player.grounded) {
    player.pos.y = ground;
    if (input.jump) { player.vy = 7; player.grounded = false; sfx.jump(); }
  } else {
    player.vy -= 11 * dt; // Mars-light gravity: jumps hang
    player.pos.y += player.vy * dt;
    if (player.pos.y <= ground) {
      player.pos.y = ground; player.vy = 0; player.grounded = true;
      puff(player.pos.x, ground + 0.1, player.pos.z, 5, 1.8, 0.45, 1.4);
      sfx.land();
    }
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
  if (player.hp < player.maxHp * 0.3) {
    alarmIn -= dt;
    if (alarmIn <= 0) { alarmIn = 1.5; sfx.alarm(); }
  } else {
    alarmIn = 0;
  }
  if (buildSel) {
    if (input.firePressed) tryPlace();
  } else if (input.fire && player.cool <= 0) {
    shoot();
  }
  input.firePressed = false;

  const moving = len > 0.1 && player.grounded;
  if (moving) {
    const before = Math.floor(player.stride / Math.PI);
    player.stride += dt * speed * 1.7;
    if (Math.floor(player.stride / Math.PI) !== before) {
      // Each footfall lifts a little dust.
      puff(player.pos.x, player.pos.y + 0.08, player.pos.z, 2, 0.7, 0.28, 1.1, { alpha: 0.24 });
      sfx.step(sprint);
    }
  }
  const swing = moving ? Math.sin(player.stride) * 0.75 : 0;
  body.legs[0].rotation.x = lerp(body.legs[0].rotation.x, swing, 0.3);
  body.legs[1].rotation.x = lerp(body.legs[1].rotation.x, -swing, 0.3);
  body.leftArm.rotation.x = lerp(body.leftArm.rotation.x, -swing * 0.7, 0.3);
  body.group.position.set(player.pos.x, player.pos.y + (moving ? Math.abs(Math.sin(player.stride)) * 0.06 : 0), player.pos.z);
  body.group.rotation.y = player.yaw;
  // The rifle arm follows where you are looking.
  body.rightArm.rotation.x = 1.25 + player.pitch * 0.85;
  body.gun.rotation.x = player.pitch * 0.9 + player.kick * 2;
  body.gun.position.y = 1.3 + player.pitch * 0.42;
  body.gun.position.z = -0.55 + Math.abs(player.pitch) * 0.12;
  player.kick = Math.max(0, player.kick - dt * 0.22);
}

/** Jolt the camera. The further away the cause, the weaker the jolt. */
function addShake(amount, at) {
  const d = at ? Math.hypot(at.x - player.pos.x, at.z - player.pos.z) : 0;
  S.shake = Math.min(1, S.shake + amount * clamp(1 - d / 45, 0, 1));
}

/** Where the camera sits (`pos`) and points (`dir`) for a view angle: behind the pilot, off the right shoulder. */
function viewPose(yaw, pitch, pos, dir) {
  const cp = Math.cos(pitch), sy = Math.sin(yaw), cy = Math.cos(yaw);
  dir.set(-sy * cp, Math.sin(pitch), -cy * cp);
  const back = camera.aspect < 1 ? CAM_DIST * 1.35 : CAM_DIST;
  pos.set(
    player.pos.x - dir.x * back + cy * 0.9,
    player.pos.y + 2.05 - dir.y * back,
    player.pos.z - dir.z * back - sy * 0.9,
  );
  const floor = heightAt(pos.x, pos.z) + 0.4;
  if (pos.y < floor) pos.y = floor;
}

function updateCamera() {
  const sp = Math.sin(player.pitch + player.kick), sy = Math.sin(player.yaw), cy = Math.cos(player.yaw);
  viewPose(player.yaw, player.pitch + player.kick, camPos, camDir);
  camera.position.copy(camPos);
  camera.lookAt(_v.copy(camPos).add(camDir));
  if (S.shake > 0.001 && !CALM) {
    const k = S.shake * S.shake * 0.05;
    camera.rotateX(Math.sin(S.time * 71) * k);
    camera.rotateY(Math.sin(S.time * 53 + 1.7) * k);
    camera.rotateZ(Math.sin(S.time * 47 + 4.1) * k * 0.6);
  }
  headlamp.position.set(player.pos.x, player.pos.y + 1.9, player.pos.z);
  headlamp.target.position.set(player.pos.x - sy * 12, player.pos.y + 0.6 + sp * 8, player.pos.z - cy * 12);
  followLight(player.pos);
}

let orbit = 0.8; // starts with the setting sun behind the hub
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
  const count = (S.sol < 3 ? 1 : S.sol < 7 ? 2 : 3) + DIFFICULTY[S.mode].fronts;
  S.bearings = [];
  const first = chance() * Math.PI * 2;
  for (let i = 0; i < count; i++) S.bearings.push(first + i * (Math.PI * 2 / count) + grand(-0.5, 0.5));
}

/** How many times bigger the horde is on a sol than it was on the first. */
const horde = (sol) => Math.pow(DIFFICULTY[S.mode].swell, sol - 1);
/** How many times more brutes a sol brings than its place in the cycle alone would. */
const bruteSwell = (sol) => Math.max(1, Math.pow(horde(sol) / horde(DIFFICULTY[S.mode].bruteEvery), BRUTE_SWELL));
/** How many creatures may be on the field at once. */
const fieldCap = () => Math.min(FIELD_MAX, DIFFICULTY[S.mode].alive + DIFFICULTY[S.mode].crowd * (S.sol - 1));

function nightRoster(sol) {
  const d = DIFFICULTY[S.mode], many = horde(sol), b = Math.floor(sol / d.bruteEvery);
  return {
    crawlers: Math.round((4 + sol * 2 + Math.floor(sol * sol * SWARM)) * d.count * many),
    spitters: sol >= d.spitterFrom ? Math.ceil((sol - d.spitterFrom + 1) / 2 * d.count * many) : 0,
    // Brute nights come round every few sols and bring one more each time; in between, later nights keep a few.
    // Their numbers swell with the horde too, though more slowly, counted from the first night they appear.
    brutes: Math.round((sol % d.bruteEvery === 0 ? b : Math.max(0, b - 1)) * bruteSwell(sol)),
  };
}

/**
 * Split the night's creatures into waves, each bigger than the one before. The difficulty's playbook picks
 * a formation for each, and the formation decides its mix, the order it surfaces in and the sides it uses.
 */
function planWaves(sol) {
  const { crawlers, spitters, brutes } = nightRoster(sol);
  // The night's strength, counted in crawlers. Each wave spends its share the way its formation likes.
  const strength = crawlers + spitters * SPITTER_WORTH, sides = S.bearings.length;
  const canSpit = sol >= DIFFICULTY[S.mode].spitterFrom;
  const n = Math.max(1, Math.min(Math.floor(strength / 2), WAVES[S.mode](sol)));
  const weight = (i) => 1 + i * 0.45;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += weight(i);
  const waves = [], start = Math.floor(chance() * sides);
  for (let i = 0; i < n; i++) {
    let kind = PLAYBOOK[S.mode](sol, i, i === n - 1 && n > 1, brutes > 0);
    if ((kind === 'pincer' || kind === 'all') && sides < 2) kind = 'line'; // nothing to come round from
    if ((kind === 'siege' || kind === 'line') && !canSpit) kind = 'swarm';
    const f = FORMATION[kind], share = strength * weight(i) / sum;
    const back = canSpit && f.spit ? Math.max(f.spit >= 0.5 ? 2 : 1, Math.round(share * f.spit / SPITTER_WORTH)) : 0;
    const pack = Math.max(1, Math.round((share - back * SPITTER_WORTH) / (f.pace ? RUNNER_WORTH : 1)));
    const bearings = [];
    for (let j = 0; j < Math.min(f.fronts || 1, sides); j++) bearings.push(S.bearings[(start + i + j) % sides]);
    waves.push({ kind, name: f.name, pack, back, brutes: 0, bearings, pace: f.pace || 1, hold: !!f.hold });
  }
  // Brutes: one to lead each spearhead, the rest with the last waves.
  const heavy = waves.filter((w) => w.kind === 'spear').concat(waves.filter((w) => w.kind !== 'spear').reverse());
  for (let i = 0; i < brutes; i++) heavy[i % heavy.length].brutes++;
  for (const w of waves) {
    const f = FORMATION[w.kind];
    const pack = Array(w.pack).fill('crawler'), back = Array(w.back).fill('spitter'), big = Array(w.brutes).fill('brute');
    let list = pack;
    if (f.spitFirst) list = back.concat(pack);
    else if (f.spitLast) list = pack.concat(back);
    else for (let i = 0; i < back.length; i++) list.splice(Math.floor(chance() * (list.length + 1)), 0, 'spitter');
    w.list = f.bruteFirst ? big.concat(list) : list.concat(big);
  }
  return waves;
}

const aliveCount = () => { let n = 0; for (const e of enemies) if (!e.dead) n++; return n; };
const waveFrom = (w) => w.bearings.map(compassName).join(' · ');
/** A wave in words: "SIEGE LINE FROM NE". */
const waveLabel = (w) => w.name + (w.kind === 'all' ? ' · ' : ' FROM ') + waveFrom(w);

/** Send the next wave. Its creatures surface far out, so the music has their whole approach to build over. */
function beginWave() {
  S.wave++;
  const w = S.waves[S.wave], d = DIFFICULTY[S.mode], last = S.wave === S.waves.length - 1;
  S.queue = w.list.slice();
  for (const e of enemies) e.flee = false; // whoever fell back comes in again with this wave
  S.waveSize = S.queue.length + aliveCount();
  S.stage = 'attack';
  S.dragT = 0;
  S.rush = false;
  S.spawnT = S.wave === 0 ? 2.2 : 0.4;
  // About how long the first of them take to come within reach of the guns.
  const lead = clamp(50 / (KIND.crawler.speed * d.speed * w.pace * Math.min(1.3, 1 + 0.02 * (S.sol - 1))), 5, 11) + S.spawnT;
  cue('wave', S.wave);
  cue('rise', lead, last ? 1 : 0.7);
  if (S.wave > 0) {
    showBanner(last ? 'FINAL WAVE' : 'WAVE ' + (S.wave + 1) + ' OF ' + S.waves.length, waveLabel(w), 'alarm', 3);
    sfx.emerge(player.pos.x + Math.sin(w.bearings[0]) * 30, player.pos.z - Math.cos(w.bearings[0]) * 30, 'crawler');
  }
}

/** The wave is spent. If any of it is left, those fall back to regroup; either way the outpost gets a breath. */
function beginLull() {
  S.stage = 'lull';
  S.stageT = DIFFICULTY[S.mode].lull;
  let running = 0;
  for (const e of enemies) {
    if (e.dead || e.hold || e.kindName === 'brute') continue; // brutes and runners never back off
    e.flee = true;
    running++;
  }
  const next = S.waves[S.wave + 1];
  showBanner(running ? 'THEY ARE FALLING BACK' : 'WAVE ' + (S.wave + 1) + ' BROKEN', 'NEXT · ' + waveLabel(next), '', 3);
  cue('fallback');
}

function startNight(early) {
  if (S.phase !== 'day' || S.screen !== 'playing') return;
  saveNow(); // dusk checkpoint: leaving during the night comes back to here
  if (early && S.timer > 2) addOre(Math.floor(S.timer / 2));
  S.phase = 'night';
  S.waves = planWaves(S.sol);
  S.wave = -1;
  showBanner('NIGHT ' + pad2(S.sol), S.waves.length + ' WAVES · ' + waveLabel(S.waves[0]), 'alarm', 3);
  sfx.dusk();
  cue('impact'); // lands on its own if the dusk build-up is already about to
  beginWave();
}

function startDay() {
  const bonus = 15 + S.sol * 5;
  S.sol++;
  S.phase = 'day';
  S.stage = '';
  S.waves = [];
  S.wave = 0;
  S.duskCued = false;
  S.rush = false;
  S.timer = S.dayLen = DIFFICULTY[S.mode].day;
  S.dayFrom = S.dayT = 0;
  addOre(bonus);
  player.hp = Math.min(player.maxHp, player.hp + 35);
  for (const p of pickups) p.fly = true;
  planNight();
  showBanner('SOL ' + pad2(S.sol), 'NIGHT HELD · +' + bonus + ' ORE', '', 3);
  sfx.dawn();
  cue('dawn');
  saveNow();
}

function updatePhase(dt) {
  S.shake = Math.max(0, S.shake - dt * 1.6);
  if (S.phase === 'day') {
    S.timer -= dt;
    // The sun crosses the sky over the length of the build phase and touches the horizon as it ends.
    S.dayT = lerp(S.dayFrom, 0.97, 1 - Math.max(0, S.timer) / S.dayLen);
    if (S.timer <= 9 && !S.duskCued) { S.duskCued = true; if (S.timer > 1.5) cue('rise', S.timer, 1); } // the last seconds of light
    if (S.timer <= 0) startNight(false);
    return;
  }
  S.dayT = Math.min(1, S.dayT + dt * 0.5); // starting the night early drops the sun fast
  const d = DIFFICULTY[S.mode], last = S.wave >= S.waves.length - 1;
  if (S.stage === 'lull') {
    S.stageT -= dt;
    if (S.stageT <= 0) beginWave();
    return;
  }
  S.spawnT -= dt;
  if (S.queue.length && S.spawnT <= 0 && enemies.length < fieldCap()) {
    const kind = S.queue.shift();
    spawnEnemy(kind);
    if (kind === 'brute') cue('brute');
    // A wave surfaces close together, so it arrives as a pack and not a trickle.
    S.spawnT = Math.max(0.05, 0.6 - S.sol * 0.04) / d.count * grand(0.6, 1.3);
  }
  if (S.queue.length) return;
  const alive = aliveCount();
  S.dragT += dt;
  if (last) {
    if (!alive) startDay();
    // The night must end: if the last of them hang back out of reach, they lose patience and come in.
    else if (S.dragT > 30 && !S.rush) { S.rush = true; showBanner('THE LAST OF THEM ARE COMING IN', '', 'alarm', 2.5); }
    return;
  }
  // Once under a third of a wave is left it breaks. One that drags on is joined by the next regardless.
  if (alive <= Math.floor(S.waveSize * 0.3)) beginLull();
  else if (S.dragT > 40) beginWave();
}

/** How hard the score should be driving, 0 to 1: it climbs as they close in and eases when they fall back. */
function intensity() {
  if (S.screen !== 'playing') return 0;
  if (S.phase === 'day') return S.timer < 9 ? 0.5 * (1 - Math.max(0, S.timer) / 9) : 0;
  let nearest = 999, engaged = 0;
  for (const e of enemies) {
    if (e.dead || e.flee) continue;
    const d = Math.min(Math.hypot(e.pos.x, e.pos.z), Math.hypot(e.pos.x - player.pos.x, e.pos.z - player.pos.z));
    if (d < nearest) nearest = d;
    if (d < 38) engaged++;
  }
  const closing = clamp(1 - (nearest - 24) / 56, 0, 1);
  const last = S.wave === S.waves.length - 1 && S.stage === 'attack';
  const danger = (hub && hub.hp < hub.maxHp * 0.35) || player.hp < player.maxHp * 0.3;
  // A wave under way never drops below the march; a lull falls back to the heartbeat.
  return clamp((S.stage === 'lull' ? 0.15 : 0.27) + 0.4 * closing + 0.3 * Math.min(1, engaged / 6) + (last && closing > 0.3 ? 0.1 : 0) + (danger ? 0.15 : 0), 0, 1);
}

// ---------------------------------------------------------------- saved runs

const r2 = (n) => Math.round(n * 100) / 100;

/** The run as plain data. Only taken by day, so a saved run always resumes in a build phase. */
function snapshot() {
  return {
    v: 1, mode: S.mode, sol: S.sol, ore: Math.floor(S.ore), timer: r2(Math.max(0, S.timer)), dayT: r2(S.dayT),
    kills: S.kills, built: S.built, gun: S.gun, bearings: S.bearings.map(r2),
    hp: Math.ceil(player.hp), px: r2(player.pos.x), pz: r2(player.pos.z), yaw: r2(player.yaw),
    structures: structures.filter((s) => !s.dead).map((s) => [s.type, r2(s.pos.x), r2(s.pos.z), r2(s.yaw), Math.ceil(s.hp)]),
  };
}

let saveTimer = 0;
function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (agent) return; // agent runs are never saved
  if ((S.screen !== 'playing' && S.screen !== 'paused') || S.phase !== 'day' || !hub || hub.dead || player.hp <= 0) return;
  putSave(snapshot());
}
/** Save shortly, so a burst of placements becomes one write. */
function saveSoon() {
  if (!saveTimer && !agent) saveTimer = setTimeout(saveNow, 1500);
}

/** Check a stored run and return it in a safe, complete form, or null if it cannot be used. */
function readSave(raw) {
  if (!raw || raw.v !== 1 || !Array.isArray(raw.structures) || raw.structures.length > 800) return null;
  const num = (v, lo, hi, fallback) => (Number.isFinite(v) ? clamp(v, lo, hi) : fallback);
  const list = [];
  let hubs = 0;
  for (const row of raw.structures) {
    if (!Array.isArray(row) || !Object.hasOwn(STRUCT, row[0])) continue;
    const def = STRUCT[row[0]];
    if (!Number.isFinite(row[1]) || !Number.isFinite(row[2]) || Math.hypot(row[1], row[2]) > BUILD_RADIUS + 1) continue;
    if (row[0] === 'hub' && hubs++) continue;
    list.push([row[0], row[0] === 'hub' ? 0 : row[1], row[0] === 'hub' ? 0 : row[2], num(row[3], -7, 7, 0), num(row[4], 1, def.hp, def.hp)]);
  }
  if (hubs !== 1) return null;
  return {
    mode: MODES.includes(raw.mode) ? raw.mode : 'easy', // runs saved before levels existed used the old, gentler rules
    sol: Math.floor(num(raw.sol, 1, 9999, 1)), ore: Math.floor(num(raw.ore, 0, 1e6, 0)),
    timer: num(raw.timer, 0, 60, 0), dayT: num(raw.dayT, 0, 1, 0),
    kills: Math.floor(num(raw.kills, 0, 1e7, 0)), built: Math.floor(num(raw.built, 0, 1e5, 0)), gun: Math.floor(num(raw.gun, 0, RIFLE.marks, 0)),
    bearings: Array.isArray(raw.bearings) ? raw.bearings.filter(Number.isFinite).slice(0, 3) : [],
    hp: num(raw.hp, 1, 1e4, 100), px: num(raw.px, -WORLD_RADIUS, WORLD_RADIUS, 3), pz: num(raw.pz, -WORLD_RADIUS, WORLD_RADIUS, -11),
    yaw: num(raw.yaw, -1e3, 1e3, 0.25), structures: list,
  };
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
  if (name === 'playing') closeRanks();
  if (name === 'paused') {
    if (document.pointerLockElement) document.exitPointerLock(); // give the cursor back for the buttons
    saveNow();
    $('pause-save').textContent = S.phase === 'day'
      ? 'Run saved. You can leave and pick it up again from the menu.'
      : 'Nights are not saved part-way. If you leave now, you come back at dusk of sol ' + pad2(S.sol) + ', before this night began.';
  }
}

function clearWorld() {
  for (const s of structures) { scene.remove(s.mesh); s.bar.material.dispose(); }
  for (const e of enemies) { scene.remove(e.group); e.shell.dispose(); }
  for (const p of pickups) scene.remove(p.mesh);
  for (const p of spits) scene.remove(p.mesh);
  structures.length = enemies.length = pickups.length = spits.length = 0;
}

function resetGame(save, mode) {
  clearTimeout(saveTimer);
  saveTimer = 0;
  clearWorld();
  uid = 0;
  S.mode = save ? save.mode : mode || account.difficulty;
  const d = DIFFICULTY[S.mode];
  Object.assign(S, { phase: 'day', sol: 1, timer: d.firstDay, dayLen: d.firstDay, dayFrom: 0.3, dayT: 0.3, night: 0, ore: d.ore, kills: 0, built: 0, queue: [], spawnT: 0, time: 0, shake: 0, shots: 0, hits: 0, blocked: 0, lost: 0, gun: 0, waves: [], wave: 0, stage: '', stageT: 0, waveSize: 0, dragT: 0, duskCued: false, rush: false });
  Object.assign(player, { yaw: 0.25, pitch: -0.12, vy: 0, grounded: true, hp: 100, maxHp: 100, cool: 0, hurt: 0, kick: 0, effort: 0 });
  player.pos.set(3, 0, -11);
  S.bearings = [];
  if (save) {
    for (const [type, x, z, yaw, hp] of save.structures) {
      const s = addStructure(type, x, z, yaw); // a dome raises the suit's capacity as it is added
      s.rise = 1;
      s.hp = hp;
      if (type === 'hub') hub = s;
    }
    // Resume in daylight with at least a short build window, the sun where it was.
    const timer = Math.max(15, save.timer), sunAt = Math.min(0.8, save.dayT);
    Object.assign(S, { sol: save.sol, ore: save.ore, kills: save.kills, built: save.built, gun: save.gun, timer, dayLen: timer, dayFrom: sunAt, dayT: sunAt, bearings: save.bearings });
    player.hp = clamp(save.hp, 20, player.maxHp);
    player.pos.set(save.px, 0, save.pz);
    player.yaw = save.yaw;
  } else {
    hub = addStructure('hub', 0, 0, 0);
  }
  player.pos.y = heightAt(player.pos.x, player.pos.z);
  body.group.position.copy(player.pos);
  body.group.rotation.y = player.yaw + Math.PI;
  if (buildSel) selectBuild(buildSel);
  if (!S.bearings.length) planNight();
}

/** Start a run: a fresh one, or the saved one when `save` (from readSave) is given. */
function startGame(save) {
  initAudio();
  if (AGENT_HASH) { beginAgentRun({ mode: account.difficulty, seed: AGENT_HASH[1], ui: true }); return; }
  endAgentRun();
  resetGame(save || null);
  goFullscreen();
  setScreen('playing');
  const contact = 'CONTACT ' + S.bearings.map(compassName).join(' · ');
  if (save) {
    showBanner('SOL ' + pad2(S.sol), DIFFICULTY[S.mode].name + ' · RUN RESTORED · ' + contact, '', 4);
  } else {
    showBanner('SOL 01', DIFFICULTY[S.mode].name + ' · BUILD BEFORE DUSK · ' + contact, '', 4);
    saveNow();
  }
  grabMouse();
  canvas.focus();
}

function quitToMenu() {
  saveNow();
  endAgentRun();
  if (document.pointerLockElement) document.exitPointerLock();
  resetGame();
  setScreen('menu');
  renderAccount();
}

function gameOver(why) {
  if (S.screen === 'over') return;
  const held = S.sol - 1;
  const was = account.best[S.mode];
  const record = held > was.sols || (held > 0 && held === was.sols && S.kills > was.kills);
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (agent) {
    agent.result = why; // an agent's run leaves the pilot's save and the rankings alone
  } else {
    clearSave(); // the run is over: there is nothing to continue
    submitRun({ mode: S.mode, sols: held, kills: S.kills, built: S.built });
  }
  const best = account.best[S.mode].sols;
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
  if (agent) { rankAsk++; $('over-rank').textContent = DIFFICULTY[S.mode].name + ' · AGENT RUN · NOT RANKED'; }
  else showRank(DIFFICULTY[S.mode].name + (record ? ' · NEW PERSONAL BEST' : ''));
}

// ---------------------------------------------------------------- pilot, saves and rankings on screen

let heldSave = null; // the saved run, checked and ready to load
const gradeButtons = [...document.querySelectorAll('.grade button')];
const rankTabs = [...document.querySelectorAll('#ranks-tabs button')];
let ranksMode = 'medium'; // which difficulty the rankings panel is showing
let eraseArmedUntil = 0;

function renderAccount() {
  const field = $('callsign');
  if (document.activeElement !== field) field.value = account.callsign;
  const status = $('acct-status');
  const synced = account.mode === 'cloud' && account.canWrite;
  status.classList.toggle('on', synced);
  setText(status, account.mode === 'checking' ? 'CHECKING SIGN-IN…'
    : synced && account.provider === 'supabase' ? 'ONLINE · YOUR RUN AND BEST SCORES SAVE TO THIS BROWSER’S PILOT, AND YOUR CALLSIGN SHOWS ON THE SHARED RANKINGS'
    : synced ? 'SIGNED IN WITH CLAUDE · YOUR RUN AND BEST SCORE SAVE TO YOUR ACCOUNT, AND YOUR CALLSIGN SHOWS ON THE RANKINGS'
    : account.mode === 'cloud' && account.provider === 'supabase' ? 'THE RANKINGS REFUSED THIS BROWSER’S WRITES · YOUR RUN SAVES IN THIS BROWSER ONLY'
    : account.mode === 'cloud' ? 'SIGNED IN WITH VIEW ACCESS · YOUR RUN SAVES IN THIS BROWSER ONLY'
    : 'GUEST · YOUR RUN SAVES IN THIS BROWSER ONLY');
  for (const el of gradeButtons) el.setAttribute('aria-pressed', String(el.dataset.mode === account.difficulty));
  setText($('grade-note'), DIFFICULTY[account.difficulty].blurb);
  const mine = account.best[account.difficulty].sols;
  $('acct-best').hidden = !account.runs;
  setText($('acct-best'), account.runs ? 'YOUR BEST ON ' + DIFFICULTY[account.difficulty].name + ' · ' + (mine ? pad2(mine) + ' SOLS' : 'NONE YET') : '');
  heldSave = AGENT_HASH ? null : readSave(account.save);
  $('agent-note').hidden = !AGENT_HASH;
  const go = $('btn-continue'), fresh = $('btn-start');
  const pick = DIFFICULTY[account.difficulty].name;
  go.hidden = !heldSave;
  // The buttons say which level they start, and the one that matches the level picked above is the main one:
  // a saved run on another level must not be the easy thing to press.
  const other = !!heldSave && heldSave.mode !== account.difficulty;
  if (heldSave) setText(go, 'CONTINUE ' + DIFFICULTY[heldSave.mode].name + ' · SOL ' + pad2(heldSave.sol));
  go.classList.toggle('alt', other);
  fresh.classList.toggle('alt', !!heldSave && !other);
  const armed = heldSave && performance.now() < eraseArmedUntil;
  setText(fresh, armed ? 'END SAVED ' + DIFFICULTY[heldSave.mode].name + ' RUN? PRESS AGAIN'
    : AGENT_HASH ? 'DEPLOY IN STEP MODE · ' + pick : heldSave ? 'NEW ' + pick + ' RUN' : 'DEPLOY · ' + pick);
  setText($('btn-again'), 'REDEPLOY · ' + pick);
}

function newRun() {
  // A second press within a few seconds confirms replacing the saved run.
  if (heldSave && performance.now() > eraseArmedUntil) {
    eraseArmedUntil = performance.now() + 10000;
    renderAccount();
    setTimeout(renderAccount, 10100);
    return;
  }
  eraseArmedUntil = 0;
  startGame();
}

function commitCallsign() {
  const field = $('callsign');
  const ok = setCallsign(field.value);
  $('callsign-note').hidden = !!ok;
  field.value = account.callsign;
}

let rankAsk = 0;
/** Under the game-over tally: a record note, then the pilot's place on the shared board once it is known. */
function showRank(note) {
  const el = $('over-rank');
  const ask = ++rankAsk;
  el.textContent = note;
  if (account.mode !== 'cloud' || !account.canWrite) return;
  loadRankings(S.mode).then(({ scope, rows, total }) => {
    const own = rows.find((r) => r.me);
    if (ask !== rankAsk || scope !== 'everyone' || !own) return;
    el.textContent = note + ' · RANK ' + pad2(own.rank) + ' OF ' + pad2(total);
  });
}

function closeRanks() {
  $('ranks').hidden = true;
}

/** Open the rankings on one difficulty: the run just played, or the level picked on the title screen. */
function openRanks() {
  $('ranks').hidden = false;
  $('btn-ranks-close').focus();
  showRanks(S.screen === 'over' ? S.mode : account.difficulty);
}

function showRanks(mode) {
  const ask = ++rankAsk;
  ranksMode = mode;
  for (const el of rankTabs) el.setAttribute('aria-pressed', String(el.dataset.mode === mode));
  $('ranks-rows').replaceChildren();
  $('ranks-scope').textContent = 'Reading the board…';
  $('ranks-you').textContent = '';
  loadRankings(mode).then(({ scope, rows }) => {
    if (ask !== rankAsk) return;
    $('ranks-scope').textContent = !rows.length ? 'No ' + DIFFICULTY[mode].name.toLowerCase() + ' runs on the board yet. Hold the outpost through one night to post the first.'
      : scope === 'everyone' ? 'Every pilot’s best ' + DIFFICULTY[mode].name.toLowerCase() + ' run: most sols held, then most kills.'
      : account.sharedBoard ? 'The shared board could not be reached. These are the runs from this browser.'
      : 'Runs from this browser. The shared rankings are on the public site, and in Claude for a signed-in pilot.';
    const body = $('ranks-rows');
    for (const r of rows) {
      const tr = document.createElement('tr');
      if (r.me) tr.className = 'me';
      const cell = (text, cls) => {
        const td = document.createElement('td');
        if (cls) td.className = cls;
        td.textContent = text; // callsigns are other players' text: never markup
        tr.appendChild(td);
      };
      cell(pad2(r.rank), 'num');
      cell(r.me ? r.name + ' (YOU)' : r.name, 'name');
      cell(String(r.sols), 'num');
      cell(String(r.kills), 'num');
      cell(String(r.built), 'num');
      body.appendChild(tr);
    }
    const posts = account.mode === 'cloud' && account.canWrite;
    $('ranks-you').textContent = (account.best[mode].sols ? 'Your best: ' + account.best[mode].sols + ' sols. ' : '')
      + (scope !== 'everyone' || posts ? '' : account.provider === 'supabase' ? 'You can read this board, but this browser could not sign in to post to it.'
        : 'You can read this board, but your access to this page does not let you post to it.');
  });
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

/** Capture the pointer so it cannot leave the view. `again` retries quietly after an earlier refusal. */
function grabMouse(again) {
  if (isTouch || locked || (freeLook && !again)) return;
  try {
    const p = canvas.requestPointerLock();
    if (p && p.catch) p.catch(again ? () => {} : lockFailed);
  } catch (e) { if (!again) lockFailed(); }
}

const isFullscreen = () => !!(document.fullscreenElement || document.webkitFullscreenElement);

/** Fill the screen. Browsers only allow this from a click or key press, and may refuse: play carries on windowed. */
function goFullscreen() {
  if (isFullscreen()) return;
  const el = document.documentElement;
  const ask = el.requestFullscreen || el.webkitRequestFullscreen;
  if (!ask) return;
  try {
    const p = ask.call(el, { navigationUI: 'hide' });
    if (p && p.catch) p.catch(() => {});
  } catch (e) { /* refused: stay windowed */ }
}

function leaveFullscreen() {
  const exit = document.exitFullscreen || document.webkitExitFullscreen;
  try {
    const p = exit && isFullscreen() ? exit.call(document) : null;
    if (p && p.catch) p.catch(() => {});
  } catch (e) { /* nothing to leave */ }
}

function fullscreenChanged() {
  if (agent) return;
  if (isFullscreen()) {
    // Some browsers only grant the pointer once the view fills the screen: ask again now.
    if (S.screen === 'playing') grabMouse(true);
  } else if (S.screen === 'playing') {
    setScreen('paused'); // Resume goes back to full screen
  }
}
document.addEventListener('fullscreenchange', fullscreenChanged);
document.addEventListener('webkitfullscreenchange', fullscreenChanged);

// Without a captured pointer the cursor can reach the side of the view and stop there. So the view keeps
// turning while the cursor rests against an edge, or has slipped out past it, until it comes back.
const edge = { x: 0, y: 0 };
function readEdge(e) {
  const nx = e.clientX / window.innerWidth, ny = e.clientY / window.innerHeight, zone = 0.07;
  edge.x = nx < zone ? -Math.min(1, (zone - nx) / zone) : nx > 1 - zone ? Math.min(1, (nx - 1 + zone) / zone) : 0;
  edge.y = ny < zone ? -Math.min(1, (zone - ny) / zone) : ny > 1 - zone ? Math.min(1, (ny - 1 + zone) / zone) : 0;
}
document.documentElement.addEventListener('mouseleave', readEdge);

document.addEventListener('pointerlockerror', lockFailed);
document.addEventListener('pointerlockchange', () => {
  locked = document.pointerLockElement === canvas;
  if (locked) {
    everLocked = true;
    freeLook = false;
    edge.x = edge.y = 0;
    lockFails = 0;
    if (S.screen === 'paused') setScreen('playing');
  } else if (S.screen === 'playing' && !freeLook && !isTouch && !agent) {
    setScreen('paused');
  }
});

function resume() {
  if (S.screen !== 'paused') return;
  if (agent) { setScreen('playing'); canvas.focus(); return; }
  goFullscreen();
  if (isTouch || freeLook) { setScreen('playing'); grabMouse(true); }
  else grabMouse();
  canvas.focus();
}

window.addEventListener('keydown', (e) => {
  if (e.target === $('callsign')) {
    if (e.code === 'Enter' || e.code === 'Escape') e.target.blur();
    return; // typing a callsign is not game input
  }
  if (!$('ranks').hidden) {
    if (e.code === 'Escape') closeRanks();
    return;
  }
  if (S.screen === 'playing' && /^(Space|Arrow|Enter|Tab)/.test(e.code)) e.preventDefault();
  if (agent && S.screen === 'playing') {
    if (!agent.ui) return; // a script is flying this run: stray key presses must not disturb it
    if (agentKey(e)) return;
  }
  if (e.repeat) return;
  keys[e.code] = true;
  if (e.code === 'KeyM') toggleMute();
  if (e.code === 'KeyF') { if (isFullscreen()) leaveFullscreen(); else goFullscreen(); return; }
  if (e.code === 'KeyP' || (e.code === 'Escape' && !locked && !buildSel)) {
    if (S.screen === 'playing') setScreen('paused');
    else if (S.screen === 'paused' && e.code === 'KeyP') resume();
    return;
  }
  if (S.screen !== 'playing') return;
  const digit = /^Digit([1-4])$/.exec(e.code);
  if (digit) { selectBuild(BUILD_ORDER[digit[1] - 1]); sfx.select(); }
  else if (e.code === 'KeyQ' || e.code === 'Escape') { if (buildSel) selectBuild(buildSel); }
  else if (e.code === 'KeyR') { ghostTurn += Math.PI / 4; if (buildSel) sfx.rotate(); }
  else if (e.code === 'KeyU' || e.code === 'Digit5') buyRifle();
  else if (e.code === 'Enter') startNight(true);
  else if (e.code === 'Space') input.jump = true;
  if (agent) drawAgentPanel();
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });
window.addEventListener('pagehide', saveNow);
window.addEventListener('blur', () => {
  edge.x = edge.y = 0;
  for (const k in keys) keys[k] = false;
  input.fire = false;
});

document.addEventListener('mousemove', (e) => {
  if (S.screen !== 'playing' || isTouch || agent || !(locked || freeLook)) return;
  if (locked) edge.x = edge.y = 0;
  else readEdge(e);
  player.yaw -= e.movementX * SENS;
  player.pitch = clamp(player.pitch - e.movementY * SENS, -1.05, 0.62);
});
canvas.addEventListener('mousedown', (e) => {
  if (S.screen !== 'playing' || isTouch) return;
  initAudio();
  if (agent && !agent.ui) return;
  if (e.button === 2) { if (buildSel) selectBuild(buildSel); if (agent) drawAgentPanel(); return; }
  if (e.button !== 0) return;
  if (agent) { agentClick(e.clientX, e.clientY, e.shiftKey); return; }
  if (!locked && !freeLook) { grabMouse(); return; }
  if (!locked) grabMouse(true); // the pointer was refused earlier: every click is another chance to capture it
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

/** The pilot asks for the next rifle mark, by key or by its slot. In step mode the panel says how it went. */
function buyRifle() {
  const r = upgradeRifle();
  if (agent) agent.note = r.ok ? 'RIFLE REBUILT TO MARK ' + MARK[r.level] + ' · DAMAGE ' + r.damage : "CAN'T UPGRADE: " + r.reason;
}

function press(id, fn) {
  $(id).addEventListener('click', (e) => { e.currentTarget.blur(); initAudio(); sfx.click(); fn(); });
}
press('btn-start', newRun);
press('btn-continue', () => { if (heldSave) startGame(heldSave); });
press('btn-again', () => startGame());
press('btn-resume', resume);
press('btn-quit', quitToMenu);
press('btn-menu-over', quitToMenu);
press('btn-ranks', openRanks);
press('btn-ranks-over', openRanks);
press('btn-ranks-close', closeRanks);
for (const el of gradeButtons) {
  el.addEventListener('click', () => { el.blur(); initAudio(); sfx.select(); setDifficulty(el.dataset.mode); renderAccount(); });
}
for (const el of rankTabs) {
  el.addEventListener('click', () => { initAudio(); sfx.select(); showRanks(el.dataset.mode); });
}
$('callsign').addEventListener('change', commitCallsign);
$('callsign').addEventListener('input', () => { $('callsign-note').hidden = true; });
press('start-night', () => {
  if (agent) { if (agent.ui) agentStep({ startNight: true }); } else startNight(true);
  canvas.focus();
});
for (const el of document.querySelectorAll('.slot')) {
  el.addEventListener('click', () => {
    el.blur();
    if (S.screen === 'playing' && !(agent && !agent.ui)) {
      if (el.dataset.type === 'rifle') buyRifle();
      else { selectBuild(el.dataset.type); sfx.select(); }
      if (agent) drawAgentPanel();
    }
    canvas.focus();
  });
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden && S.screen === 'playing' && !agent) setScreen('paused');
});

// ---------------------------------------------------------------- HUD

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}
const ui = {
  sol: $('sol'), phase: $('phase'), timer: $('timer'), seismic: $('seismic'), ore: $('ore'), hint: $('hint'),
  suit: $('suit-fill'), suitNum: $('suit-num'), hub: $('hub-fill'), hubNum: $('hub-num'),
  vignette: $('vignette'), crosshair: $('crosshair'), target: $('target'), targetName: $('target-name'), targetFill: $('target-fill'), startNight: $('start-night'),
  slots: [...document.querySelectorAll('.slot')],
};

/** Creatures in the waves still to come tonight. */
function hostilesLater() {
  let n = 0;
  for (let i = S.wave + 1; i < S.waves.length; i++) n += S.waves[i].list.length;
  return n;
}

function updateHud(dt) {
  setText(ui.sol, 'SOL ' + pad2(S.sol));
  const night = S.phase === 'night';
  setText(ui.phase, (night ? 'NIGHT · DEFEND · ' : 'DAYLIGHT · BUILD · ') + DIFFICULTY[S.mode].name);
  ui.phase.classList.toggle('night', night);
  if (night) {
    const total = S.waves.length, later = hostilesLater();
    setText(ui.timer, S.stage === 'lull'
      ? 'WAVE ' + (S.wave + 2) + '/' + total + ' IN 00:' + pad2(Math.max(0, Math.ceil(S.stageT)))
      : 'WAVE ' + (S.wave + 1) + '/' + total + ' · HOSTILES ' + pad2(S.queue.length + enemies.length + later));
  }
  else setText(ui.timer, 'DUSK IN 00:' + pad2(Math.max(0, Math.ceil(S.timer))));
  const facing = night ? S.waves[S.stage === 'lull' ? S.wave + 1 : S.wave] : null;
  setText(ui.seismic, night ? (facing ? (S.stage === 'lull' ? 'NEXT · ' : '') + waveLabel(facing) : '') : 'SEISMIC CONTACT · ' + S.bearings.map(compassName).join(' · '));
  ui.startNight.hidden = night;
  setText(ui.ore, String(Math.floor(S.ore)));

  // The creature last struck: its name and what is left of it, under the sight.
  const shown = aim.e && S.time < aim.until;
  if (shown && !aim.e.dead) aim.left = clamp(aim.e.hp / aim.e.maxHp, 0, 1); // turrets may be on it too
  ui.target.hidden = !shown;
  if (shown) {
    setText(ui.targetName, aim.e.dead ? aim.name + ' DOWN' : aim.name);
    ui.targetFill.style.transform = `scaleX(${(aim.e.dead ? 0 : aim.left).toFixed(3)})`;
    ui.target.classList.toggle('big', aim.e.kindName === 'brute');
  }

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
    if (type === 'rifle') {
      const price = rifleCost();
      setText(el.children[1], price === null ? 'MAX' : String(price));
      setText(el.children[2], 'RIFLE ' + MARK[Math.min(RIFLE.marks, S.gun + 1)]);
      setText(el.children[3], price === null ? 'damage ' + rifleDamage(S.gun) : 'damage ' + rifleDamage(S.gun) + ' → ' + rifleDamage(S.gun + 1));
      el.classList.toggle('poor', price === null || S.ore < price);
      continue;
    }
    el.classList.toggle('sel', buildSel === type);
    const cost = costOf(type);
    setText(el.children[1], String(cost)); // the price climbs with each one standing
    el.classList.toggle('poor', S.ore < cost);
  }
  ui.crosshair.classList.toggle('build', !!buildSel);
  let hint = '';
  if (buildSel) hint = placeWhy || (agent ? 'CLICK THE GROUND TO PLACE · R ROTATE · Q CANCEL' : isTouch ? 'FIRE TO PLACE · TAP THE SLOT AGAIN TO CANCEL' : 'CLICK TO PLACE · R ROTATE · Q CANCEL');
  else if (S.sol === 1 && !night && S.built === 0) hint = agent ? 'PRESS 1 TO 4 TO PICK A STRUCTURE, THEN CLICK THE GROUND' : isTouch ? 'TAP A STRUCTURE BELOW, THEN FIRE TO PLACE IT' : 'PRESS 1 TO 4 TO PICK A STRUCTURE, THEN CLICK TO PLACE IT';
  else if (freeLook && !isTouch && !agent && S.time < 20) hint = 'MOVE THE MOUSE TO LOOK · HOLD IT AT THE SIDE TO KEEP TURNING · CLICK TO CAPTURE IT';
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
  const rings = S.phase === 'day' ? S.bearings : S.stage === 'lull' && S.waves[S.wave + 1] ? S.waves[S.wave + 1].bearings : null;
  if (rings) {
    g.strokeStyle = '#ff7be9'; g.lineWidth = 4;
    for (const b of rings) {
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

// ---------------------------------------------------------------- agent play

const AGENT_VERSION = 1;
const TWO_PI = Math.PI * 2;
const num = (v) => typeof v === 'number' && Number.isFinite(v);
/** Compass heading in radians, clockwise from north, for a view yaw. */
const headingOf = (yaw) => ((-yaw % TWO_PI) + TWO_PI) % TWO_PI;
const _aim = new T.Vector3();

function beginAgentRun({ mode, seed, ui = false, draw = true }) {
  if (document.pointerLockElement) document.exitPointerLock();
  const s = Number(seed);
  agent = {
    seed: seed != null && seed !== '' && Number.isFinite(s) ? s >>> 0 : (Math.random() * 4294967296) >>> 0,
    ui, draw, tick: 0, pending: 0, result: null, note: '', frames: [],
  };
  seedGame(agent.seed);
  resetGame(null, MODES.includes(mode) ? mode : 'medium');
  document.body.classList.add('agent');
  setScreen('playing');
  showBanner('SOL 01', DIFFICULTY[S.mode].name + ' · STEP MODE · CONTACT ' + S.bearings.map(compassName).join(' · '), '', 4);
  updateCamera();
  updateHud(0);
  drawAgentPanel();
  canvas.focus();
}

function endAgentRun() {
  if (!agent) return;
  for (const done of agent.frames) done();
  agent = null;
  seedGame(null);
  document.body.classList.remove('agent');
  $('agent-panel').hidden = true;
}

const _eye = new T.Vector3(), _look = new T.Vector3();
let aimYaw = 0, aimPitch = 0;
/**
 * Work out the view angle that rests the crosshair on a point, into aimYaw and aimPitch, and the camera pose
 * that goes with it into _eye and _look. The camera moves as the view turns, so it takes a few passes.
 */
function solveAim(x, y, z) {
  aimYaw = player.yaw;
  aimPitch = player.pitch + player.kick;
  for (let i = 0; i < 4; i++) {
    viewPose(aimYaw, aimPitch, _eye, _look);
    const dx = x - _eye.x, dy = y - _eye.y, dz = z - _eye.z, d = Math.hypot(dx, dy, dz) || 1;
    aimYaw = Math.atan2(-dx, -dz);
    aimPitch = clamp(Math.asin(clamp(dy / d, -1, 1)) - player.kick, -1.05, 0.62) + player.kick;
  }
  viewPose(aimYaw, aimPitch, _eye, _look);
}

/** Turn the view so the crosshair rests on a point. */
function aimAt(x, y, z) {
  solveAim(x, y, z);
  player.yaw = aimYaw;
  player.pitch = aimPitch - player.kick;
}

/** Resolve an aim target (a creature's id, [x, z] on the ground, or [x, y, z]) into _aim. False when there is nothing there. */
function aimTarget(t) {
  if (num(t)) {
    const e = enemies.find((o) => o.id === t && !o.dead);
    if (!e) return false;
    _aim.set(e.pos.x, e.pos.y + e.kind.h * e.kind.scale, e.pos.z);
    return true;
  }
  if (!Array.isArray(t) || t.length < 2 || !t.every(num)) return false;
  if (t.length === 2) _aim.set(t[0], heightAt(t[0], t[1]) + 0.5, t[1]);
  else _aim.set(t[0], t[1], t[2]);
  return true;
}

function agentBuild(b) {
  const type = b && b.type, x = b && b.x, z = b && b.z;
  if (!BUILD_ORDER.includes(type)) return { ok: false, reason: 'UNKNOWN STRUCTURE' };
  if (!num(x) || !num(z)) return { ok: false, reason: 'BAD POSITION' };
  const d = Math.hypot(x - player.pos.x, z - player.pos.z);
  if (d > BUILD_REACH + 0.01) return { ok: false, reason: 'OUT OF REACH' };
  if (d < STRUCT[type].r + 0.6) return { ok: false, reason: 'TOO CLOSE TO YOU' };
  const why = placementProblem(type, x, z);
  if (why) return { ok: false, reason: why };
  const cost = costOf(type);
  const made = construct(type, x, z, num(b.yaw) ? b.yaw : 0);
  return { ok: true, id: made.id, type, cost };
}

/** Whether a shot aimed at a creature right now would reach it: no ground and none of the outpost's structures in the way. */
function inSight(e) {
  const k = e.kind, ty = e.pos.y + k.h * k.scale;
  solveAim(e.pos.x, ty, e.pos.z);
  const at = raySphere(_eye, _look, e.pos.x, ty, e.pos.z, k.hitR * k.scale);
  if (at <= CAM_DIST * 0.6) return false;
  const dirt = rayTerrain(_eye, _look, at);
  if (dirt > 0 && dirt < at) return false;
  for (const s of structures) {
    if (s.dead) continue;
    const t = raySphere(_eye, _look, s.pos.x, s.pos.y + s.def.h * 0.45, s.pos.z, s.r * 0.95);
    if (t > CAM_DIST * 0.6 && t < at) return false;
  }
  return true;
}

/** Everything an agent may know about the run, as plain data. Distances in metres, angles in radians. */
function observe() {
  const px = player.pos.x, pz = player.pos.z;
  const costs = {};
  for (const t of BUILD_ORDER) costs[t] = costOf(t);
  return {
    tick: agent ? agent.tick : 0, time: r2(S.time), seed: agent ? agent.seed : null, difficulty: S.mode,
    done: S.screen === 'over', result: agent ? agent.result : null,
    sol: S.sol, phase: S.phase, duskIn: S.phase === 'day' ? r2(Math.max(0, S.timer)) : 0,
    hostilesLeft: S.phase === 'night' ? S.queue.length + aliveCount() + hostilesLater() : 0,
    wave: S.phase !== 'night' ? null : {
      number: S.wave + 1, of: S.waves.length, stage: S.stage, kind: S.waves[S.wave].kind,
      nextKind: S.waves[S.wave + 1] ? S.waves[S.wave + 1].kind : null,
      from: S.waves[S.wave].bearings.map((b) => r2(((b % TWO_PI) + TWO_PI) % TWO_PI)),
      nextIn: S.stage === 'lull' ? r2(Math.max(0, S.stageT)) : null,
      nextFrom: S.waves[S.wave + 1] ? S.waves[S.wave + 1].bearings.map((b) => r2(((b % TWO_PI) + TWO_PI) % TWO_PI)) : null,
    },
    ore: Math.floor(S.ore), kills: S.kills, built: S.built,
    contacts: S.bearings.map((b) => r2(((b % TWO_PI) + TWO_PI) % TWO_PI)),
    player: {
      x: r2(px), y: r2(player.pos.y), z: r2(pz), heading: r2(headingOf(player.yaw)), pitch: r2(player.pitch),
      hp: r2(player.hp), maxHp: player.maxHp, grounded: player.grounded, canFire: player.cool <= 0,
      rifle: { level: S.gun, damage: rifleDamage(S.gun), upgradeCost: rifleCost() },
    },
    hub: { hp: hub ? r2(Math.max(0, hub.hp)) : 0, maxHp: hub ? hub.maxHp : 0 },
    costs,
    structures: structures.filter((s) => !s.dead).map((s) => ({
      id: s.id, type: s.type, x: r2(s.pos.x), z: r2(s.pos.z), yaw: r2(s.yaw), hp: r2(s.hp), maxHp: s.maxHp, ready: s.rise >= 1,
    })),
    enemies: enemies.filter((e) => !e.dead).map((e) => ({
      id: e.id, kind: e.kindName, x: r2(e.pos.x), y: r2(e.pos.y), z: r2(e.pos.z), hp: r2(e.hp), maxHp: r2(e.maxHp),
      distance: r2(Math.hypot(e.pos.x - px, e.pos.z - pz)),
      bearing: r2(((Math.atan2(e.pos.x - px, -(e.pos.z - pz)) % TWO_PI) + TWO_PI) % TWO_PI),
      emerged: e.rise >= 1, inSight: inSight(e), fleeing: e.flee, target: !e.target ? null : e.target === player ? 'player' : e.target.id,
    })),
    pickups: pickups.map((o) => ({ x: r2(o.mesh.position.x), z: r2(o.mesh.position.z), value: o.value })),
    spits: spits.map((o) => ({ x: r2(o.mesh.position.x), y: r2(o.mesh.position.y), z: r2(o.mesh.position.z), vx: r2(o.vel.x), vy: r2(o.vel.y), vz: r2(o.vel.z) })),
  };
}

/** The fixed rules of the world: what things cost, how strong they are, where the boulders lie. */
function describeWorld() {
  const plain = (o) => JSON.parse(JSON.stringify(o));
  return {
    version: AGENT_VERSION, tickSeconds: TICK, defaultTicks: 6,
    axes: 'x runs east, z runs south, so north is -z. Headings and bearings are radians clockwise from north.',
    worldRadius: WORLD_RADIUS, buildRadius: BUILD_RADIUS, buildReach: BUILD_REACH, turretRange: TURRET_RANGE,
    rifle: { damage: RIFLE.damage, shotsPerSecond: RIFLE.rate, damageAtLevel: 'damage + 7 * level + level * level', damageByLevel: Array.from({ length: RIFLE.marks + 1 }, (_, i) => rifleDamage(i)), marks: RIFLE.marks, pierce: 'a round spends its damage on the first creature in line and carries the rest into the next, through up to ' + PIERCE_MAX, knockback: 'a round shoves a creature back by up to 0.8 m, in proportion to the share of its full health the round takes', upgradeCost: 'difficulty.gun[0] * difficulty.gun[1] ^ level, rounded to 5' }, turret: { damage: 9, shotsPerSecond: 2.5 }, drill: { ore: 3, everySeconds: 4 },
    walkSpeed: 6.2, sprintSpeed: 9.5,
    structures: plain(STRUCT), creatures: plain(KIND), difficulty: plain(DIFFICULTY),
    boulders: boulders.map((b) => ({ x: r2(b.x), z: r2(b.z), r: r2(b.r) })),
    actions: {
      move: '[right, forward], each -1..1, relative to where the pilot faces',
      moveTo: '[x, z]: walk toward this spot and stop there',
      sprint: 'true to run', jump: 'true to jump',
      turn: 'radians to turn right (negative for left)', tilt: 'radians to look up (negative for down)',
      face: 'heading to face, radians clockwise from north', pitch: 'absolute look angle, -1.05..0.62',
      aim: 'a creature id, [x, z] or [x, y, z]: keep the crosshair on it for the whole step',
      fire: 'true to hold the trigger', upgrade: 'true to buy the next rifle mark (see observation.player.rifle.upgradeCost)', build: '{ type, x, z, yaw } within buildReach of the pilot',
      startNight: 'true to end the day now (banks ore for the seconds left)',
      ticks: 'how many ticks to hold this action for, 1..600 (default 6 = 0.2 s)',
    },
    horde: 'Creatures never get tougher: health, damage and speed are fixed for the whole run by difficulty.hp, .dmg and .speed. Each sol brings difficulty.swell times as many as the last, with more brutes among them, and up to min(' + FIELD_MAX + ', difficulty.alive + difficulty.crowd * (sol - 1)) on the field at once. Every kill pays creatures[kind].ore * difficulty.drop ore at once, so a bigger night pays more. Past a couple of dozen of one structure, each further one costs ' + DEAR + ' times the last.',
    waves: 'A night comes in waves (difficulty decides how many). A wave breaks when under 30% of it is left: the survivors, except brutes and runners, fall back to ' + RALLY + ' m and wait for difficulty.lull seconds, then return with the next wave. observation.wave.kind names the formation.',
    formations: {
      swarm: 'crawlers only, one side', line: 'crawlers first, spitters behind them', siege: 'spitters first, most of the night\'s spitters',
      pincer: 'two sides at once', spear: 'a brute first, the pack behind it', runners: 'crawlers at 1.3x speed that never fall back', all: 'everything left, from every side',
    },
    reward: 'kills + 20 per night held - 0.05 per hub point lost - 0.05 per suit point lost - 25 when the run ends. The parts are in info.',
  };
}

/** Advance the run by one agent action. Returns { observation, reward, done, info }. */
function agentStep(a) {
  if (!agent) throw new Error('No agent run: call RedFoothold.reset() first.');
  a = a && typeof a === 'object' ? a : {};
  const was = { kills: S.kills, sol: S.sol, hub: hub ? hub.hp : 0, hp: player.hp, ore: S.ore, shots: S.shots, hits: S.hits, blocked: S.blocked, lost: S.lost, over: S.screen === 'over' };
  const info = {};
  if (S.screen === 'paused') setScreen('playing');
  if (S.screen === 'playing') {
    if (a.build) info.build = agentBuild(a.build);
    if (a.upgrade) info.upgrade = upgradeRifle();
    if (a.startNight && S.phase === 'day') { startNight(true); info.startedNight = true; }
    if (num(a.face)) player.yaw = -a.face;
    if (num(a.turn)) player.yaw -= a.turn;
    if (num(a.pitch)) player.pitch = clamp(a.pitch, -1.05, 0.62);
    if (num(a.tilt)) player.pitch = clamp(player.pitch + a.tilt, -1.05, 0.62);
    const ticks = clamp(Math.round(num(a.ticks) ? a.ticks : 6), 1, 600);
    const speed = a.sprint ? 9.5 : 6.2;
    keys.ShiftLeft = !!a.sprint;
    if (a.jump) input.jump = true;
    for (let i = 0; i < ticks && S.screen === 'playing'; i++) {
      if (a.aim != null && aimTarget(a.aim)) aimAt(_aim.x, _aim.y, _aim.z);
      let mx = 0, mz = 0;
      if (Array.isArray(a.moveTo) && num(a.moveTo[0]) && num(a.moveTo[1])) {
        const dx = a.moveTo[0] - player.pos.x, dz = a.moveTo[1] - player.pos.z, d = Math.hypot(dx, dz);
        if (d > 0.05) {
          const k = Math.min(1, d / (speed * TICK)) / d, sy = Math.sin(player.yaw), cy = Math.cos(player.yaw);
          mx = (dx * cy - dz * sy) * k;
          mz = (-dx * sy - dz * cy) * k;
        }
      } else if (Array.isArray(a.move)) {
        mx = num(a.move[0]) ? clamp(a.move[0], -1, 1) : 0;
        mz = num(a.move[1]) ? clamp(a.move[1], -1, 1) : 0;
      }
      input.stickX = mx;
      input.stickY = mz;
      input.fire = !!a.fire;
      update(TICK);
      agent.tick++;
      agent.pending += TICK;
    }
    input.fire = false;
    input.stickX = input.stickY = 0;
    keys.ShiftLeft = false;
  }
  const done = S.screen === 'over';
  Object.assign(info, {
    kills: S.kills - was.kills, nightsHeld: S.sol - was.sol,
    hubDamage: r2(Math.max(0, was.hub - (hub ? Math.max(0, hub.hp) : 0))), suitDamage: r2(Math.max(0, was.hp - player.hp)),
    shots: S.shots - was.shots, hits: S.hits - was.hits, shotsBlocked: S.blocked - was.blocked, oreDelta: Math.floor(S.ore) - Math.floor(was.ore),
    structuresLost: S.lost - was.lost, result: agent.result,
  });
  const reward = r2(info.kills + 20 * info.nightsHeld - 0.05 * info.hubDamage - 0.05 * info.suitDamage - (done && !was.over ? 25 : 0));
  const said = [];
  if (info.build) said.push(info.build.ok ? 'BUILT ' + STRUCT[info.build.type].name.toUpperCase() + ' #' + info.build.id : "CAN'T BUILD: " + info.build.reason);
  if (info.upgrade) said.push(info.upgrade.ok ? 'RIFLE REBUILT TO MARK ' + MARK[info.upgrade.level] + ' · DAMAGE ' + info.upgrade.damage : "CAN'T UPGRADE: " + info.upgrade.reason);
  if (info.startedNight) said.push('NIGHT STARTED');
  if (info.shots) said.push('FIRED ' + info.shots + ', HIT ' + info.hits + (info.shotsBlocked ? ' (YOUR OWN STRUCTURE IS IN THE WAY)' : ''));
  if (info.kills) said.push('KILLS +' + info.kills);
  if (info.suitDamage) said.push('SUIT -' + Math.ceil(info.suitDamage));
  if (info.hubDamage) said.push('HUB -' + Math.ceil(info.hubDamage));
  if (info.structuresLost) said.push('LOST ' + info.structuresLost + ' STRUCTURE' + (info.structuresLost > 1 ? 'S' : ''));
  if (info.nightsHeld) said.push('NIGHT HELD');
  agent.note = said.join(' · ') || 'NOTHING HAPPENED';
  drawAgentPanel();
  return { observation: observe(), reward, done, info };
}

/** Step mode from the keyboard: one press is one short step. True when the key was an agent step. */
function agentKey(e) {
  const walk = { KeyW: [0, 1], KeyS: [0, -1], KeyA: [-1, 0], KeyD: [1, 0] }[e.code];
  if (walk) agentStep({ move: walk, sprint: e.shiftKey });
  else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') agentStep({ turn: (e.code === 'ArrowRight' ? 1 : -1) * Math.PI / 12, ticks: 1 });
  else if (e.code === 'ArrowUp' || e.code === 'ArrowDown') agentStep({ tilt: (e.code === 'ArrowUp' ? 1 : -1) * Math.PI / 24, ticks: 1 });
  else if (e.code === 'Space') agentStep({ jump: true });
  else if (e.code === 'Period') agentStep({ ticks: 15 });
  else if (e.code === 'Enter') agentStep({ startNight: true });
  else return false;
  e.preventDefault();
  return true;
}

/** Step mode from the mouse: click a creature or a spot to turn to it and fire, or to place the picked structure there. */
function agentClick(cx, cy, lookOnly) {
  const box = canvas.getBoundingClientRect(), o = camera.position;
  camera.updateMatrixWorld();
  _a.set(((cx - box.left) / box.width) * 2 - 1, 1 - ((cy - box.top) / box.height) * 2, 0.5).unproject(camera).sub(o).normalize();
  let far = rayTerrain(o, _a, 220), struck = null;
  if (far < 0) far = Infinity;
  for (const e of enemies) {
    if (e.dead) continue;
    const k = e.kind, t = raySphere(o, _a, e.pos.x, e.pos.y + k.h * k.scale, e.pos.z, k.hitR * k.scale * 1.3);
    if (t > 0 && t < far) { far = t; struck = e; }
  }
  if (buildSel) {
    if (far === Infinity) { agent.note = 'CLICK THE GROUND TO PLACE'; sfx.deny(); drawAgentPanel(); return; }
    // Like the placement preview: a spot beyond reach is pulled in to the nearest one within it.
    const type = buildSel, min = STRUCT[type].r + 1.4;
    let dx = o.x + _a.x * far - player.pos.x, dz = o.z + _a.z * far - player.pos.z;
    const d = Math.hypot(dx, dz) || 1, k = clamp(d, min, BUILD_REACH) / d;
    dx *= k; dz *= k;
    const made = agentStep({ build: { type, x: player.pos.x + dx, z: player.pos.z + dz, yaw: type === 'turret' ? 0 : player.yaw + ghostTurn } }).info.build;
    if (!made.ok) sfx.deny();
    else if (type !== 'wall' || S.ore < costOf(type)) { selectBuild(type); drawAgentPanel(); }
    return;
  }
  let aim = null;
  if (struck) aim = struck.id;
  else if (far < Infinity) aim = [o.x + _a.x * far, o.y + _a.y * far, o.z + _a.z * far];
  else { player.yaw = Math.atan2(-_a.x, -_a.z); player.pitch = clamp(Math.asin(_a.y), -1.05, 0.62); }
  agentStep({ aim, fire: !lookOnly });
}

/** The readout an on-screen agent steers by: where it is, what is near, what its last action did. */
function drawAgentPanel() {
  if (!agent || !agent.draw) return;
  const el = $('agent-panel');
  el.hidden = false;
  if (S.screen === 'playing') updateHud(0); // picking or cancelling a structure moves no time, but the HUD should show it
  const deg = (r) => String(Math.round(r * 180 / Math.PI) % 360).padStart(3, '0') + '°';
  const h = headingOf(player.yaw);
  setText($('agent-run'), (agent.ui ? 'STEP MODE' : 'SCRIPTED RUN') + ' · SEED ' + agent.seed + ' · T+' + S.time.toFixed(1) + ' S · NOT RANKED');
  setText($('agent-self'), 'YOU X ' + player.pos.x.toFixed(1) + ' Z ' + player.pos.z.toFixed(1) + ' · FACING ' + deg(h) + ' ' + compassName(h)
    + (buildSel ? ' · PLACING ' + STRUCT[buildSel].name.toUpperCase() : ''));
  const near = enemies.filter((e) => !e.dead)
    .map((e) => ({ e, d: Math.hypot(e.pos.x - player.pos.x, e.pos.z - player.pos.z) }))
    .sort((p, q) => p.d - q.d).slice(0, 3)
    .map(({ e, d }) => {
      let off = Math.atan2(e.pos.x - player.pos.x, -(e.pos.z - player.pos.z)) - h;
      off = ((off + Math.PI) % TWO_PI + TWO_PI) % TWO_PI - Math.PI;
      const side = Math.abs(off) < 0.05 ? 'AHEAD' : Math.round(Math.abs(off) * 180 / Math.PI) + '° ' + (off > 0 ? 'RIGHT' : 'LEFT');
      return e.kindName.toUpperCase() + ' #' + e.id + ' ' + Math.round(d) + ' M ' + side;
    });
  setText($('agent-near'), 'NEAREST · ' + (near.length ? near.join(' · ') : S.phase === 'night' ? 'NONE SURFACED YET' : 'NONE BY DAY'));
  setText($('agent-last'), 'LAST · ' + (agent.note || 'WAITING FOR YOUR FIRST MOVE'));
}

// The handle a script uses to play. See the README for the full contract.
window.RedFoothold = {
  version: AGENT_VERSION,
  /** The fixed rules: costs, strengths, boulder positions, the action and reward contract. */
  spec: describeWorld,
  /** Start a run in step mode. { difficulty: 'easy'|'medium'|'hard', seed: integer, render: false to skip drawing }. */
  reset(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    beginAgentRun({ mode: o.difficulty, seed: o.seed, ui: false, draw: o.render !== false });
    return observe();
  },
  step: agentStep,
  observe,
  /** Resolves once the current state has been drawn, for anything that captures the page. */
  frame() {
    return new Promise((done) => { if (agent) agent.frames.push(done); else requestAnimationFrame(() => done()); });
  },
  /** The 3D view as an image data URL, drawn fresh from the current state. */
  screenshot(type = 'image/jpeg', quality = 0.85) {
    const dt = agent ? agent.pending : 0;
    if (agent) agent.pending = 0;
    present(dt);
    return canvas.toDataURL(type, quality);
  },
  /** End the agent run and go back to the title screen. */
  close() {
    if (!agent) return;
    endAgentRun();
    resetGame();
    setScreen('menu');
    renderAccount();
  },
};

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

/** Move the picture on by `dt` seconds and draw it: sky, lights, sparks, sound. Nothing here changes the game. */
function present(dt) {
  clock += dt;
  const wantNight = S.screen !== 'menu' && S.phase === 'night' ? 1 : 0;
  S.night += (wantNight - S.night) * Math.min(1, dt * 0.55);
  if (Math.abs(wantNight - S.night) < 0.004) S.night = wantNight;
  // The title screen sits at sunset, when the Martian sky turns blue around the sun.
  setEnvironment(S.screen === 'menu' ? 0.9 : S.dayT, S.night, clock);
  pulseGlow(clock, S.night);
  updateEffects(dt, clock);
  setListener(camera.position.x, camera.position.z, player.yaw);
  updateMusic({
    night: S.night,
    threat: S.phase === 'night' ? clamp((enemies.length + S.queue.length * 0.3) / 14, 0, 1) : 0,
    intensity: intensity(),
    playing: S.screen === 'playing',
    effort: player.effort,
  });
  render(clock);
}

function frame(now) {
  requestAnimationFrame(frame);
  const raw = (now - last) / 1000;
  last = now;
  frameNo++;
  if (agent) {
    // Step mode: the picture moves on exactly as far as the agent's steps moved the game, and holds still between them.
    for (const done of agent.frames.splice(0)) done();
    if (!agent.draw) return;
    const dt = agent.pending;
    agent.pending = 0;
    if (S.screen === 'playing' && (dt > 0 || frameNo % 30 === 0)) drawMap();
    present(dt);
    return;
  }
  const dt = Math.min(0.05, raw);
  if (S.screen === 'playing') {
    update(dt);
    watchFrameRate(raw);
    if (frameNo % 4 === 0) drawMap();
  } else if (S.screen !== 'paused') {
    orbitCamera(dt);
  }
  present(dt);
}

resetGame();
setScreen('menu');
onAccountChange(() => { if (S.screen === 'menu') renderAccount(); });
renderAccount();
initAccount();
requestAnimationFrame(frame);

// Handy when testing from the browser console.
window.__cam = camera;
window.__audio = { audioStats, audioContext, sfx, setListener, updateMusic };
window.__rf = { S, planNight, upgradeRifle, player, structures, enemies, input, startNight, addOre, damageStructure, damageEnemy, hurtPlayer, tick: update, account, saveNow, costOf, placementProblem, construct };
