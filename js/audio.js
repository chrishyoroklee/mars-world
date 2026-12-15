// All sound is synthesised in the browser: effects, the ambient score, wind and suit breathing.
// Nothing is loaded from a file.

let ctx = null;
let master = null;
let sfxBus = null;
let sfxVerb = null;
let musicBus = null;
let noiseBuf = null;
let muted = false;
let M = null; // the running score
let limiter = null;
const stat = { voices: 0, layers: 0, dropped: 0 };

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

/** Must be called from a click or key handler, or the browser keeps the context suspended. */
export function initAudio() {
  if (ctx) {
    wake();
    return;
  }
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    // Only a safety limiter sits on the output. A heavier compressor here would flatten the crack of
    // a shot into a dull thud, so the effects reach it untouched.
    limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -3;
    limiter.knee.value = 3;
    limiter.ratio.value = 14;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.12;
    limiter.connect(ctx.destination);
    master = ctx.createGain();
    master.connect(limiter);
    sfxBus = ctx.createGain();
    sfxBus.gain.value = 0.42;
    sfxBus.connect(master);
    // A short, dark echo for the effects: open ground with hills a long way off.
    sfxVerb = ctx.createConvolver();
    sfxVerb.buffer = impulse(1.7, 3.2);
    const verbLP = ctx.createBiquadFilter();
    verbLP.type = 'lowpass';
    verbLP.frequency.value = 2600;
    sfxVerb.connect(verbLP).connect(sfxBus);
    musicBus = ctx.createGain();
    musicBus.gain.value = 0;
    musicBus.connect(master);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    buildScore();
    // Browsers put the sound to sleep on their own account: a tab left and come back to, a headset connecting,
    // a phone call. Nothing brings it back unless we ask, so ask whenever there is a chance it will be allowed.
    ctx.addEventListener('statechange', wake);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
    for (const ev of ['pointerdown', 'keydown', 'touchend']) window.addEventListener(ev, wake, { capture: true, passive: true });
  } catch (e) {
    ctx = null;
  }
}

let wokeAt = 0;
function wake() {
  if (!ctx || ctx.state === 'running' || ctx.state === 'closed' || document.hidden) return;
  const now = performance.now();
  if (now - wokeAt < 400) return;
  wokeAt = now;
  ctx.resume().catch(() => {});
}

export function toggleMute() {
  muted = !muted;
  if (master) master.gain.setTargetAtTime(muted ? 0 : 1, ctx.currentTime, 0.05);
  return muted;
}

// ---------------------------------------------------------------- effects

// Every effect is built from a few layers (a transient, a body, a tail), varied a little each time so
// repeats never sound stamped out. Effects with a place in the world are heard from the camera:
// quieter, duller, later and more echoing with distance, and panned to the side they come from.

const L = { x: 0, z: 0, rx: 1, rz: 0 }; // where the listener is, and which way is "right"

/** Tell the sound engine where the listener is. `yaw` is the view heading in radians. */
export function setListener(x, z, yaw) {
  L.x = x; L.z = z;
  L.rx = Math.cos(yaw); L.rz = -Math.sin(yaw);
}

const live = []; // sounds still playing: { nodes, until }
const CROWD_LITE = 12, CROWD_BUSY = 22, CROWD_MAX = 36;

const lastAt = Object.create(null);
/** True at most once per `gap` seconds for each name: keeps a crowd from becoming a wall of noise. */
function allow(name, gap) {
  const t = ctx.currentTime;
  if (t - (lastAt[name] || -9) < gap) return false;
  lastAt[name] = t;
  return true;
}

/**
 * Open a voice. Returns { in, t } to build layers into, or null when it would be inaudible.
 * With x and z the voice sits at that spot in the world; without them it is in the helmet.
 * Big, low sounds carry further: give them a longer `reach`.
 */
function voiceAt(vol, x, z, wet = 0.12, reach = 16) {
  if (!ctx || muted) return null;
  const now = ctx.currentTime;
  // Unhook the sounds that have finished, so a long fight does not leave thousands of dead ends wired in.
  for (let i = live.length - 1; i >= 0; i--) {
    if (live[i].until > now) continue;
    for (const n of live[i].nodes) n.disconnect();
    live.splice(i, 1);
  }
  const crowd = live.length;
  let gain = vol, pan = 0, cut = 0, delay = 0;
  if (x !== undefined) {
    const dx = x - L.x, dz = z - L.z, d = Math.hypot(dx, dz);
    gain *= 1 / (1 + (d / reach) ** 2); // `reach`: the distance at which it has lost half its level
    if (gain < 0.004) return null;
    // In a crowd the far and faint ones are the first to go: they would be buried anyway.
    if (crowd >= CROWD_MAX || (crowd >= CROWD_BUSY && gain < 0.09)) { stat.dropped++; return null; }
    if (d > 0.5) pan = Math.max(-1, Math.min(1, (dx * L.rx + dz * L.rz) / d)) * Math.min(1, d / 6) * 0.85;
    if (d > 3) cut = 17000 / (1 + d / 20); // thin air eats the top end
    delay = Math.min(0.3, d / 300);
    wet = Math.min(0.6, wet + d / 110);
  }
  stat.voices++;
  const g = ctx.createGain();
  g.gain.value = gain;
  const rec = { nodes: [g], until: now + delay + 0.25 };
  let node = g;
  if (cut) {
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = cut;
    node.connect(lp);
    node = lp;
    rec.nodes.push(lp);
  }
  if (pan && ctx.createStereoPanner) {
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    node.connect(p);
    node = p;
    rec.nodes.push(p);
  }
  node.connect(sfxBus);
  const send = ctx.createGain();
  send.gain.value = wet;
  node.connect(send).connect(sfxVerb);
  rec.nodes.push(send);
  live.push(rec);
  // `lite`: with this much going on, the quiet finishing touches of a sound are left out.
  return { in: g, t: now + delay, rec, lite: crowd >= CROWD_LITE };
}

/** A pitched layer: glides from f0 to f1 and dies away over `dur`. */
function osc(v, at, type, f0, f1, dur, vol, attack = 0.003) {
  if (v.lite && vol < 0.3) return null;
  stat.layers++;
  const t = v.t + at;
  if (v.rec && t + dur + 0.1 > v.rec.until) v.rec.until = t + dur + 0.1;
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(18, f1), t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(v.in);
  o.start(t);
  o.stop(t + dur + 0.03);
  return { o, g };
}

/** A noise layer through one filter, which can sweep from f0 to f1. */
function hiss(v, at, dur, vol, type, f0, q = 0.8, f1 = 0, attack = 0.003) {
  if (v.lite && vol < 0.3) return null;
  stat.layers++;
  const t = v.t + at;
  if (v.rec && t + dur + 0.1 > v.rec.until) v.rec.until = t + dur + 0.1;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.Q.value = q;
  f.frequency.setValueAtTime(f0, t);
  if (f1) f.frequency.exponentialRampToValueAtTime(f1, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(v.in);
  src.start(t, Math.random() * 1.5);
  src.stop(t + dur + 0.03);
  return g;
}

/** A few milliseconds of bright noise: the edge on anything hard. */
function tick(v, at, vol, freq = 3500) {
  hiss(v, at, 0.012, vol, 'highpass', freq, 0.7, 0, 0.0008);
}

/** Struck metal: a stack of partials that are not multiples of each other, the high ones dying first. */
function metal(v, at, base, dur, vol) {
  for (const [mult, level, life] of [[1, 1, 1], [1.51, 0.6, 0.8], [2.09, 0.5, 0.62], [2.83, 0.36, 0.46], [3.97, 0.26, 0.32], [5.43, 0.16, 0.2]]) {
    const f = base * mult * rand(0.995, 1.005);
    if (f < 14000) osc(v, at, 'sine', f, f * 0.994, dur * life, vol * level, 0.001);
  }
}

/** Wobble a layer's loudness: growls, rattles, flutter. */
function tremble(layer, v, at, dur, rate, depth) {
  if (!layer) return;
  const t = v.t + at;
  const l = ctx.createOscillator();
  l.type = 'square';
  l.frequency.value = rate;
  const d = ctx.createGain();
  d.gain.value = depth;
  const am = ctx.createGain();
  am.gain.value = 1 - depth;
  l.connect(d).connect(am.gain);
  layer.g.disconnect();
  layer.g.connect(am).connect(v.in);
  l.start(t);
  l.stop(t + dur + 0.03);
}

/** A run of dry clicks, the sound an exoskeleton makes. */
function rattle(v, at, count, rate, freq, vol) {
  for (let i = 0; i < count; i++) {
    const when = at + i / rate + rand(0, 0.006);
    hiss(v, when, rand(0.01, 0.018), vol * rand(0.6, 1), 'bandpass', freq * rand(0.85, 1.2), 9, 0, 0.001);
  }
}

let stepSide = 1;
let lastKind = '';

export const sfx = {
  // ---- the rifle and the turrets
  /** The pilot's rifle. `mark` is how far it has been rebuilt: each one adds weight to the report. */
  shoot(mark = 0) {
    const m = Math.min(1, mark / 9);
    const v = voiceAt(0.8 + 0.12 * m, undefined, undefined, 0.2 + 0.06 * m);
    if (!v) return;
    v.lite = false; // the pilot's own rifle always sounds whole
    const k = rand(0.93, 1.07) * (1 - 0.22 * m);
    tick(v, 0, 0.9, 4200);                                        // the crack of the round leaving
    hiss(v, 0, 0.075 + 0.03 * m, 0.85, 'bandpass', 1900 * k, 0.7); // muzzle blast
    hiss(v, 0, 0.17 + 0.1 * m, 0.6, 'lowpass', 1100, 0.6, 180);   // the body of the report
    osc(v, 0, 'sine', 170 * k, 46, 0.13 + 0.06 * m, 0.9);         // chest thump
    osc(v, 0, 'triangle', 340 * k, 95, 0.05, 0.3);
    if (mark > 0) {
      osc(v, 0, 'sine', 96 * k, 34, 0.2 + 0.1 * m, 0.35 + 0.4 * m); // the heavier charge behind it
      osc(v, 0, 'sawtooth', 900 + 500 * m, 240, 0.07, 0.05 + 0.1 * m, 0.002); // a hot, electric edge
    }
    hiss(v, 0.02, 0.55 + 0.25 * m, 0.13 + 0.05 * m, 'lowpass', 1500, 0.5, 260, 0.02); // the report rolling off across the plain
    tick(v, 0.058, 0.22, 2600);                                   // the action cycling
    metal(v, 0.06, 1750 * k, 0.05, 0.05);
  },
  /** The rifle rebuilt to its next mark: seated, charged, ready. */
  upgrade(mark = 1) {
    const v = voiceAt(0.8, undefined, undefined, 0.3);
    if (!v) return;
    v.lite = false;
    for (let i = 0; i < 4; i++) { tick(v, i * 0.055, 0.4, 2600 + i * 300); metal(v, i * 0.055, 1500 + i * 180, 0.04, 0.12); }
    const lp = hissless(v, 2400);
    osc(lp, 0.2, 'sawtooth', 110, 440, 0.45, 0.22, 0.05);          // the capacitor taking charge
    osc(lp, 0.2, 'sawtooth', 165, 660, 0.45, 0.12, 0.05);
    const top = 880 * Math.pow(2, Math.min(mark, 9) / 12);         // a note higher for each mark
    osc(v, 0.66, 'sine', top, top, 0.6, 0.3, 0.004);
    osc(v, 0.66, 'sine', top * 1.5, top * 1.5, 0.45, 0.14, 0.004);
    metal(v, 0.66, 2100, 0.2, 0.12);
    osc(v, 0.66, 'sine', 120, 50, 0.2, 0.5, 0.004);
  },
  turret(x, z) {
    if (!ctx || !allow('turret', 0.045)) return;
    const v = voiceAt(0.6, x, z, 0.22, 22);
    if (!v) return;
    const k = rand(0.9, 1.1);
    tick(v, 0, 0.7, 3000);
    hiss(v, 0, 0.09, 0.8, 'bandpass', 1050 * k, 0.8);
    hiss(v, 0, 0.2, 0.55, 'lowpass', 800, 0.6, 140);
    osc(v, 0, 'sine', 118 * k, 38, 0.18, 1);                      // a heavier, slower gun than the rifle
    hiss(v, 0.02, 0.5, 0.1, 'lowpass', 1100, 0.5, 220, 0.02);
    osc(v, 0.05, 'sawtooth', 620, 380, 0.07, 0.04);               // the breech motor
  },

  // ---- rounds arriving
  /**
   * The pilot's own round landing, heard at the pilot whatever the range. `left` is the share of the creature's
   * health still there: the knock climbs in pitch as it weakens, and a kill rings.
   */
  confirm(left = 1, killed = false, big = false) {
    if (!ctx || (!killed && !allow('confirm', 0.04))) return;
    const v = voiceAt(killed ? 0.8 : 0.6);
    if (!v) return;
    v.lite = false;
    const k = (1.7 - 0.7 * left) * (big ? 0.62 : 1) * rand(0.97, 1.03);
    hiss(v, 0, 0.05, 1, 'lowpass', 560 * k, 1.4);                 // the round going into the body
    osc(v, 0, 'triangle', 640 * k, 300 * k, 0.055, 0.55, 0.002);  // the knock that says it landed
    tick(v, 0, 0.55, 5200);
    if (big) osc(v, 0, 'sine', 150, 60, 0.12, 0.6, 0.003);        // a brute's bulk taking it
    if (killed) {
      hiss(v, 0, 0.14, 0.8, 'lowpass', 380, 1, 110);              // the body giving way
      osc(v, 0.03, 'sine', 1320, 1320, 0.2, 0.3, 0.003);          // and a clear two-note ring
      osc(v, 0.085, 'sine', 1980, 1980, 0.22, 0.24, 0.003);
    }
  },
  hit(x, z) {
    if (!ctx || !allow('hit', 0.03)) return;
    const v = voiceAt(2, x, z);
    if (!v) return;
    hiss(v, 0, 0.05, 0.9, 'lowpass', 750, 0.8);                   // the thud into the body
    hiss(v, 0, 0.03, 0.5, 'bandpass', rand(2800, 3800), 3.5);     // shell cracking
    hiss(v, 0.01, 0.09, 0.4, 'bandpass', 1000, 2, 320);           // something wet behind it
  },
  dirt(x, z) {
    if (!ctx || !allow('dirt', 0.04)) return;
    const v = voiceAt(1.8, x, z);
    if (!v) return;
    hiss(v, 0, 0.07, 0.8, 'lowpass', 520, 0.7);
    hiss(v, 0.01, 0.16, 0.2, 'bandpass', rand(2000, 3000), 0.5);  // grit thrown up
    if (Math.random() < 0.18) {                                   // now and then one skips off a stone
      const f = rand(1900, 3100);
      osc(v, 0.01, 'sine', f, f * rand(0.35, 0.55), rand(0.25, 0.45), 0.14, 0.005);
    }
  },
  clank(x, z) {
    if (!ctx || !allow('clank', 0.05)) return;
    const v = voiceAt(0.6, x, z);
    if (!v) return;
    tick(v, 0, 0.5, 3000);
    metal(v, 0, rand(900, 1500), 0.22, 0.35);
  },

  // ---- the things that come at night
  emerge(x, z, kind) {
    if (!ctx || !allow('emerge', 0.12)) return;
    const big = kind === 'brute';
    const v = voiceAt(big ? 1.2 : 2.4, x, z, 0.2, 45);
    if (!v) return;
    hiss(v, 0, big ? 1.3 : 0.7, 0.8, 'lowpass', big ? 110 : 170, 0.9, 0, big ? 0.5 : 0.25); // ground heaving
    hiss(v, 0.1, 0.6, 0.25, 'bandpass', 2100, 0.5, 900, 0.2);                               // stones sliding off
    if (big) sfx.voice(x, z, kind, true);
    else rattle(v, 0.35, 6, 26, 3100, 0.3);
  },
  /** A creature calling: clicks from crawlers, a wet gargle from spitters, a growl from brutes. */
  voice(x, z, kind, force) {
    if (!ctx || (!force && (!allow('voice', 0.22) || (kind === lastKind && !allow('voice-' + kind, 0.5))))) return;
    lastKind = kind;
    const v = voiceAt(kind === 'brute' ? 1 : kind === 'spitter' ? 1.6 : 3, x, z, 0.18, kind === 'brute' ? 35 : 18);
    if (!v) return;
    if (kind === 'brute') {
      const f = rand(52, 68), dur = rand(0.8, 1.2);
      const lp = hissless(v);
      const a = osc(lp, 0, 'sawtooth', f * 1.25, f * 0.8, dur, 0.9, 0.12);
      osc(lp, 0, 'sawtooth', f * 1.25 * 1.5, f * 0.8 * 1.48, dur, 0.4, 0.15);
      tremble(a, lp, 0, dur, rand(17, 24), 0.55);
      hiss(v, 0, dur, 0.3, 'bandpass', 420, 1.2, 250, 0.15);
    } else if (kind === 'spitter') {
      const dur = rand(0.35, 0.55);
      const a = osc(v, 0, 'sawtooth', rand(210, 260), rand(150, 180), dur, 0.25, 0.04);
      tremble(a, v, 0, dur, rand(28, 36), 0.7);
      hiss(v, 0, dur, 0.5, 'bandpass', rand(1300, 1700), 2.2, 800, 0.05);
      rattle(v, 0.05, 4, 20, 2200, 0.25);
    } else {
      rattle(v, 0, Math.floor(rand(5, 10)), rand(22, 34), rand(2900, 4300), 0.6);
      if (Math.random() < 0.4) osc(v, 0, 'square', rand(1500, 2100), rand(900, 1200), 0.12, 0.05, 0.02); // a thin squeal
    }
  },
  bite(x, z) {
    if (!ctx || !allow('bite', 0.06)) return;
    const v = voiceAt(0.8, x, z);
    if (!v) return;
    tick(v, 0, 0.8, 2600);
    hiss(v, 0, 0.04, 0.8, 'bandpass', 2300, 4);                   // mandibles closing
    hiss(v, 0.005, 0.09, 0.7, 'lowpass', 420, 0.8);
  },
  /** Claws or acid on a wall, a turret, the hub. */
  maul(x, z, heavy) {
    if (!ctx || !allow('maul', 0.07)) return;
    const v = voiceAt(heavy ? 0.7 : 0.45, x, z, 0.2);
    if (!v) return;
    tick(v, 0, 0.6, 2500);
    metal(v, 0, rand(heavy ? 170 : 330, heavy ? 260 : 560), heavy ? 0.6 : 0.32, 0.5);  // the plating ringing
    osc(v, 0, 'sine', heavy ? 90 : 130, 45, 0.14, 0.8);
    hiss(v, 0.03, 0.16, 0.22, 'bandpass', rand(2600, 3600), 7);                        // a scrape along it
  },
  spit(x, z) {
    if (!ctx || !allow('spit', 0.08)) return;
    const v = voiceAt(0.9, x, z);
    if (!v) return;
    osc(v, 0, 'sine', 520, 130, 0.09, 0.6, 0.01);
    hiss(v, 0, 0.11, 0.7, 'bandpass', 1250, 1.6, 600, 0.01);
    hiss(v, 0.03, 0.22, 0.2, 'highpass', 4200, 0.7, 0, 0.03);
  },
  splash(x, z) {
    if (!ctx || !allow('splash', 0.06)) return;
    const v = voiceAt(0.9, x, z);
    if (!v) return;
    hiss(v, 0, 0.07, 0.8, 'lowpass', 650, 1);                                          // the slap
    hiss(v, 0.02, 0.6, 0.3, 'highpass', 3600, 0.7, 0, 0.04);                           // then it eats in
    for (let i = 0; i < 7; i++) tick(v, rand(0.05, 0.5), rand(0.1, 0.3), rand(4000, 7000));
  },
  kill(x, z, kind) {
    if (!ctx || (kind !== 'brute' && !allow('kill', 0.04))) return;
    const big = kind === 'brute';
    const v = voiceAt(big ? 1.1 : 2.1, x, z, 0.22, big ? 35 : 20);
    if (!v) return;
    if (big) {
      const lp = hissless(v);
      const a = osc(lp, 0, 'sawtooth', 120, 38, 1.3, 0.9, 0.05);                       // a long falling bellow
      tremble(a, lp, 0, 1.3, 21, 0.5);
      osc(v, 0.55, 'sine', 70, 28, 0.6, 1);                                            // the body coming down
      hiss(v, 0.55, 0.7, 0.8, 'lowpass', 300, 0.8, 90);
      for (let i = 0; i < 6; i++) hiss(v, 0.5 + rand(0, 0.5), 0.05, 0.4, 'bandpass', rand(1800, 3600), 4);
      return;
    }
    const f = kind === 'spitter' ? rand(700, 900) : rand(1100, 1500);
    const a = osc(v, 0, 'sawtooth', f, f * 0.3, 0.26, 0.22, 0.01);                     // a shriek that drops away
    tremble(a, v, 0, 0.26, rand(34, 46), 0.6);
    hiss(v, 0, 0.2, 0.8, 'lowpass', 700, 1, 200);                                      // the shell giving way
    for (let i = 0; i < 4; i++) hiss(v, rand(0.01, 0.18), 0.03, 0.5, 'bandpass', rand(2200, 4200), 4);
    if (kind === 'spitter') hiss(v, 0.05, 0.4, 0.2, 'highpass', 3500, 0.7, 0, 0.05);
  },
  /** A brute's footfall. */
  stomp(x, z) {
    if (!ctx || !allow('stomp', 0.12)) return;
    const v = voiceAt(1, x, z, 0.2, 30);
    if (!v) return;
    osc(v, 0, 'sine', 58, 30, 0.24, 1);
    hiss(v, 0, 0.2, 0.7, 'lowpass', 190, 0.8);
    hiss(v, 0.03, 0.2, 0.12, 'bandpass', 1800, 0.5);
  },

  // ---- building
  select() {
    const v = voiceAt(0.35);
    if (!v) return;
    tick(v, 0, 0.5, 3000);
    osc(v, 0, 'sine', 1250, 1250, 0.035, 0.4, 0.002);
  },
  rotate() {
    const v = voiceAt(0.3);
    if (!v) return;
    tick(v, 0, 0.5, 2200);
    metal(v, 0, 1400, 0.04, 0.15);
  },
  deny() {
    const v = voiceAt(0.45);
    if (!v) return;
    const lp = hissless(v);
    osc(lp, 0, 'square', 150, 150, 0.09, 0.6, 0.005);
    osc(lp, 0.12, 'square', 118, 118, 0.14, 0.6, 0.005);
  },
  /** A structure being raised: the ground breaking, the lift motor, the latches, then power. */
  build(x, z, type) {
    const v = voiceAt(0.72, x, z, 0.18);
    if (!v) return;
    hiss(v, 0, 0.4, 0.9, 'lowpass', 210, 0.8, 0, 0.03);                                // regolith parting
    hiss(v, 0, 0.45, 0.2, 'bandpass', 2300, 0.5, 1100, 0.03);
    hiss(v, 0.02, 0.5, 0.3, 'highpass', 2800, 0.7, 0, 0.03);                           // pneumatics venting
    const lp = hissless(v);
    osc(lp, 0.05, 'sawtooth', 85, 210, 0.85, 0.16, 0.08);                              // the lift motor winding up
    osc(lp, 0.05, 'sawtooth', 171, 424, 0.85, 0.07, 0.08);
    for (let i = 0; i < 9; i++) {                                                      // ratchet
      tick(v, 0.1 + i * 0.085, 0.22, 2400);
      osc(v, 0.1 + i * 0.085, 'sine', 950 + i * 22, 900, 0.02, 0.07, 0.001);
    }
    const heavy = type === 'dome' || type === 'drill';
    tick(v, 0.92, 0.8, 2200);                                                          // seating and locking
    metal(v, 0.92, heavy ? 190 : 270, heavy ? 0.7 : 0.45, 0.55);
    osc(v, 0.92, 'sine', 85, 38, 0.2, 1);
    hiss(v, 0.92, 0.12, 0.5, 'lowpass', 300, 0.8);
    if (type === 'turret') {                                                           // the gun testing its traverse
      osc(lp, 1.1, 'sawtooth', 300, 520, 0.16, 0.12, 0.02);
      osc(lp, 1.3, 'sawtooth', 520, 300, 0.16, 0.12, 0.02);
      tick(v, 1.48, 0.3, 2800);
    } else if (type === 'drill') {                                                     // the bit spinning up and biting
      osc(lp, 1.05, 'sawtooth', 38, 115, 0.8, 0.3, 0.15);
      hiss(v, 1.3, 0.7, 0.25, 'bandpass', 900, 1.5, 1500, 0.2);
    } else if (type === 'dome') {                                                      // air filling the hab
      hiss(v, 1.05, 1.1, 0.3, 'bandpass', 1800, 0.8, 600, 0.2);
      osc(v, 1.9, 'sine', 660, 660, 0.25, 0.1, 0.02);
    } else {
      metal(v, 1.08, 340, 0.3, 0.3);                                                   // a barrier's second latch
      tick(v, 1.08, 0.5, 2200);
    }
    osc(v, 1.0, 'sine', 110, 220, 0.5, 0.12, 0.2);                                     // power coming on
  },
  /** A drill bringing up a load of ore. */
  haul(x, z) {
    if (!ctx || !allow('haul', 0.3)) return;
    const v = voiceAt(0.3, x, z);
    if (!v) return;
    osc(v, 0, 'sine', 95, 50, 0.12, 0.9);
    hiss(v, 0, 0.1, 0.5, 'lowpass', 400, 0.8);
    hiss(v, 0.06, 0.3, 0.25, 'highpass', 3000, 0.7, 0, 0.02);
    for (let i = 0; i < 3; i++) metal(v, 0.1 + i * 0.07, rand(2200, 3200), 0.08, 0.12);
  },
  /** A structure blown apart. */
  wreck(x, z) {
    const v = voiceAt(0.95, x, z, 0.35, 40);
    if (!v) return;
    tick(v, 0, 1, 2000);
    osc(v, 0, 'sine', 95, 26, 1.0, 1.2, 0.005);                                        // the blast
    hiss(v, 0, 1.2, 1, 'lowpass', 2600, 0.6, 140, 0.005);
    hiss(v, 0, 0.25, 0.7, 'bandpass', 900, 0.6);
    for (let i = 0; i < 9; i++) {                                                      // plating and struts landing
      const at = rand(0.15, 1.3);
      metal(v, at, rand(300, 1400), rand(0.15, 0.4), rand(0.1, 0.3));
      tick(v, at, 0.3, 2500);
    }
    hiss(v, 0.3, 1.6, 0.15, 'bandpass', 2400, 0.5, 700, 0.3);                          // debris raining back
  },

  // ---- the pilot
  step(sprint) {
    const v = voiceAt(sprint ? 1.7 : 1.3, undefined, undefined, 0.05);
    if (!v) return;
    stepSide = -stepSide;
    const k = rand(0.85, 1.2);
    hiss(v, 0, 0.07, 0.9, 'lowpass', 170 * k, 0.8);                                    // boot coming down
    hiss(v, 0.006, 0.06, 0.45, 'bandpass', 1100 * k, 0.7);                             // grit crushing under it
    hiss(v, 0.05, 0.07, 0.16, 'bandpass', 2400 * k, 0.6, 0, 0.02);                     // and rolling off the toe
    if (Math.random() < 0.3) hiss(v, 0.02, 0.08, 0.05, 'highpass', 5000, 0.7, 0, 0.02); // suit fabric
  },
  jump() {
    const v = voiceAt(1.2, undefined, undefined, 0.05);
    if (!v) return;
    hiss(v, 0, 0.1, 0.8, 'lowpass', 240, 0.8);
    hiss(v, 0, 0.14, 0.3, 'bandpass', 1500, 0.6, 0, 0.02);
  },
  land() {
    const v = voiceAt(0.6, undefined, undefined, 0.08);
    if (!v) return;
    osc(v, 0, 'sine', 88, 42, 0.13, 0.9);
    hiss(v, 0, 0.14, 0.9, 'lowpass', 230, 0.8);
    hiss(v, 0.01, 0.2, 0.3, 'bandpass', 1500, 0.5);
    tick(v, 0.02, 0.15, 3000);                                                         // gear rattling on the pack
  },
  hurt() {
    const v = voiceAt(0.9);
    if (!v) return;
    osc(v, 0, 'sine', 130, 48, 0.2, 1);                                                // the blow through the suit
    hiss(v, 0, 0.1, 0.8, 'bandpass', 800, 1);
    metal(v, 0, 620, 0.12, 0.2);
    hiss(v, 0.12, 0.3, 0.16, 'bandpass', 1350, 1.4, 900, 0.08);                        // a sharp breath in
    osc(v, 0.1, 'square', 1480, 1480, 0.05, 0.07, 0.003);                              // the suit's fault tone
    osc(v, 0.19, 'square', 1480, 1480, 0.05, 0.07, 0.003);
  },
  /** The low-pressure warning, while the suit is nearly gone. */
  alarm() {
    const v = voiceAt(1.1);
    if (!v) return;
    osc(v, 0, 'square', 980, 980, 0.08, 0.2, 0.003);
    osc(v, 0.14, 'square', 740, 740, 0.12, 0.2, 0.003);
  },
  pickup() {
    if (!ctx || !allow('pickup', 0.04)) return;
    const v = voiceAt(0.5, undefined, undefined, 0.2);
    if (!v) return;
    const f = rand(1700, 2300);
    tick(v, 0, 0.3, 5000);
    metal(v, 0, f, 0.22, 0.3);                                                         // crystal against the collector
    osc(v, 0.03, 'sine', f * 1.5, f * 1.5, 0.12, 0.12, 0.004);
  },

  // ---- the outpost
  /** Dusk: the perimeter klaxon, and something moving a long way down. */
  dusk() {
    const v = voiceAt(0.8, undefined, undefined, 0.5);
    if (!v) return;
    const lp = hissless(v, 1500);
    for (let i = 0; i < 3; i++) {
      const at = i * 0.78;
      osc(lp, at, 'sawtooth', 392, 372, 0.6, 0.22, 0.05);
      osc(lp, at, 'sawtooth', 294, 279, 0.6, 0.22, 0.05);
      osc(lp, at, 'square', 196, 186, 0.6, 0.1, 0.05);
    }
    osc(v, 0.3, 'sine', 44, 30, 3.2, 0.9, 1.4);
    hiss(v, 0.3, 3.2, 0.5, 'lowpass', 90, 0.9, 0, 1.6);
  },
  /** Dawn: the all-clear. */
  dawn() {
    const v = voiceAt(1.25, undefined, undefined, 0.5);
    if (!v) return;
    [[293.7, 0], [440, 0.32], [587.3, 0.64]].forEach(([f, at]) => {
      osc(v, at, 'sine', f, f, 1.5, 0.22, 0.01);
      osc(v, at, 'sine', f * 2.76, f * 2.76, 0.7, 0.05, 0.005);
      osc(v, at, 'triangle', f * 0.5, f * 0.5, 1.0, 0.08, 0.02);
    });
  },
  /** The run ending: power bleeding out of the outpost. */
  crash() {
    const v = voiceAt(0.85, undefined, undefined, 0.4);
    if (!v) return;
    const lp = hissless(v, 1400);
    osc(lp, 0, 'sawtooth', 220, 26, 1.7, 0.5, 0.01);
    osc(lp, 0, 'sawtooth', 331, 39, 1.7, 0.25, 0.01);
    osc(v, 0, 'sine', 90, 24, 1.1, 1.1, 0.005);
    hiss(v, 0, 0.9, 0.9, 'lowpass', 2000, 0.6, 120, 0.005);
    for (let i = 0; i < 10; i++) hiss(v, rand(0.1, 1.5), rand(0.02, 0.06), rand(0.2, 0.5), 'highpass', rand(2500, 6000), 0.7); // shorting
  },
  click() {
    const v = voiceAt(0.3);
    if (!v) return;
    tick(v, 0, 0.6, 2500);
    osc(v, 0, 'sine', 700, 500, 0.04, 0.5, 0.002);
  },
};

/** A branch of a voice with the top end rolled off, for motors, horns and throats. */
function hissless(v, cutoff = 900) {
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = cutoff;
  lp.Q.value = 0.7;
  lp.connect(v.in);
  if (v.rec) v.rec.nodes.push(lp);
  return { in: lp, t: v.t, rec: v.rec, lite: v.lite };
}

/** One filtered noise burst straight to a bus: used by the score for far-off creaks. */
function noise(dur, vol, freq, delay = 0, q = 0.8, dest = sfxBus, type = 'bandpass') {
  if (!ctx || muted) return;
  const t = ctx.currentTime + delay;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(f).connect(g).connect(dest);
  src.start(t, Math.random() * 1.5);
  src.stop(t + dur + 0.02);
}

// ---------------------------------------------------------------- the score

// D with a flattened second and fifth: the notes that never quite resolve.
const BAND_LEVEL = 1.2; // the band against the ambience
const NOTES = [146.83, 155.56, 174.61, 207.65, 220.0, 261.63, 293.66, 311.13, 349.23, 415.3];
const CALM = [146.83, 174.61, 220.0, 261.63, 293.66, 349.23];

function impulse(seconds, decay) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  return buf;
}

function voice(type, freq, level, dest) {
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.value = freq;
  const g = ctx.createGain();
  g.gain.value = level;
  osc.connect(g).connect(dest);
  osc.start();
  return osc;
}

function lfo(freq, depth, param) {
  const osc = ctx.createOscillator();
  osc.frequency.value = freq;
  const g = ctx.createGain();
  g.gain.value = depth;
  osc.connect(g).connect(param);
  osc.start();
}

function loopNoise(type, freq, q, dest) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  const g = ctx.createGain();
  g.gain.value = 0;
  src.connect(f).connect(g).connect(dest);
  src.start();
  return { filter: f, gain: g };
}

function buildScore() {
  const reverb = ctx.createConvolver();
  reverb.buffer = impulse(5, 2.4);
  const wet = ctx.createGain();
  wet.gain.value = 0.85;
  reverb.connect(wet).connect(musicBus);
  const dry = ctx.createGain();
  dry.gain.value = 0.7;
  dry.connect(musicBus);
  // The held layers (drone, its octaves, the night's wrong notes) share one fader.
  const amb = ctx.createGain();
  amb.gain.value = 1;
  amb.connect(dry);
  amb.connect(reverb);

  // A low drone that breathes: two detuned saws and their octave under a slow filter sweep.
  const droneLP = ctx.createBiquadFilter();
  droneLP.type = 'lowpass';
  droneLP.frequency.value = 150;
  droneLP.Q.value = 2.5;
  const drone = ctx.createGain();
  drone.gain.value = 0.5;
  droneLP.connect(drone).connect(amb);
  voice('sawtooth', 36.71, 0.34, droneLP);
  voice('sawtooth', 36.71 * 1.007, 0.34, droneLP);
  voice('sine', 73.42, 0.4, droneLP);
  voice('sine', 110.0, 0.1, droneLP);
  lfo(0.043, 45, droneLP.frequency);
  lfo(0.071, 0.12, drone.gain);

  // The same notes an octave or two up, very quietly. Small speakers cannot reproduce the drone at all, and
  // without this the score seems to drop out between phrases.
  const bed = ctx.createGain();
  bed.gain.value = 0.5;
  bed.connect(amb);
  voice('triangle', 146.83, 0.075, bed);
  voice('sine', 220.0 * 1.002, 0.045, bed);
  voice('sine', 293.66 * 0.998, 0.025, bed);
  lfo(0.05, 0.18, bed.gain);

  // The band: drums, bass line, strings, horns and the build-ups. It has its own path to the output, evened
  // out a little on the way, so the constant drone and wind cannot push it down.
  const band = ctx.createGain();
  band.gain.value = BAND_LEVEL;
  const bandComp = ctx.createDynamicsCompressor();
  bandComp.threshold.value = -14;
  bandComp.knee.value = 8;
  bandComp.ratio.value = 3;
  bandComp.attack.value = 0.008;
  bandComp.release.value = 0.2;
  band.connect(bandComp).connect(musicBus);
  const bandWet = ctx.createGain();
  bandWet.gain.value = 0.16;
  band.connect(bandWet).connect(reverb);

  // Night adds the wrong notes underneath: a semitone and a tritone against the root.
  const darkLP = ctx.createBiquadFilter();
  darkLP.type = 'lowpass';
  darkLP.frequency.value = 240;
  const dark = ctx.createGain();
  dark.gain.value = 0;
  darkLP.connect(dark).connect(amb);
  voice('sawtooth', 77.78, 0.3, darkLP);
  voice('sawtooth', 103.83, 0.2, darkLP);
  voice('sine', 38.89, 0.45, darkLP);
  lfo(0.09, 60, darkLP.frequency);

  // A thin, trembling high cluster that rises with the number of hostiles.
  const shimmerBP = ctx.createBiquadFilter();
  shimmerBP.type = 'bandpass';
  shimmerBP.frequency.value = 1700;
  shimmerBP.Q.value = 0.7;
  const tremolo = ctx.createGain();
  tremolo.gain.value = 0.6;
  const shimmer = ctx.createGain();
  shimmer.gain.value = 0;
  shimmerBP.connect(tremolo).connect(shimmer).connect(reverb);
  for (const f of [587.33, 622.25, 880.0, 932.33]) voice('sawtooth', f * rand(0.997, 1.003), 0.05, shimmerBP);
  lfo(6.3, 0.4, tremolo.gain);

  const wind = loopNoise('bandpass', 320, 0.5, musicBus);
  const whistle = loopNoise('bandpass', 1900, 7, reverb);
  const breath = loopNoise('bandpass', 900, 1.1, musicBus);

  const now = ctx.currentTime;
  M = {
    reverb, dry, amb, dark, shimmer, wind, whistle, breath, droneLP, band,
    nextTone: now + 3, nextBreath: now + 1, nextCreak: now + rand(8, 16), nextGust: now,
    night: 0, threat: 0, moodAt: 0,
    drive: 0, step: 0, nextStep: 0, rise: null, // how hard the rhythm is driving, and where the sequencer is
    lift: 1, liftNext: 1,                        // the key the band is in, as a ratio to its home key
  };
}

/** A soft sustained note with slow vibrato, mostly heard through the reverb. */
function pad(freq, at, dur, vol) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.linearRampToValueAtTime(vol, at + dur * 0.45);
  g.gain.linearRampToValueAtTime(0.0001, at + dur);
  g.connect(M.reverb);
  const vib = ctx.createOscillator();
  vib.frequency.value = rand(3.5, 5);
  const vibDepth = ctx.createGain();
  vibDepth.gain.value = freq * 0.004;
  vib.connect(vibDepth);
  vib.start(at);
  vib.stop(at + dur + 0.1);
  for (const [type, mult, level] of [['sine', 1, 1], ['sine', 2.003, 0.18], ['triangle', 0.5, 0.35]]) {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq * mult;
    vibDepth.connect(o.frequency);
    const og = ctx.createGain();
    og.gain.value = level;
    o.connect(og).connect(g);
    o.start(at);
    o.stop(at + dur + 0.1);
  }
}

/** A glassy strike with an inharmonic overtone, like something struck far away. */
function bell(freq, at, vol) {
  for (const [mult, level, decay] of [[1, 1, 5], [2.76, 0.35, 2.5], [5.4, 0.12, 1.2]]) {
    const o = ctx.createOscillator();
    o.frequency.value = freq * mult;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.linearRampToValueAtTime(vol * level, at + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, at + decay);
    o.connect(g).connect(M.reverb);
    o.start(at);
    o.stop(at + decay + 0.1);
  }
}

/** A big skin drum. The low thud carries it on good speakers, the knock above it on small ones. */
function drum(at, vol, pitch = 1, dest = M.band) {
  const o = ctx.createOscillator();
  o.frequency.setValueAtTime(118 * pitch, at);
  o.frequency.exponentialRampToValueAtTime(46 * pitch, at + 0.17);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.linearRampToValueAtTime(vol * 0.85, at + 0.006);
  g.gain.exponentialRampToValueAtTime(0.0001, at + 0.36);
  o.connect(g).connect(dest);
  o.start(at);
  o.stop(at + 0.4);
  const o2 = ctx.createOscillator();
  o2.type = 'triangle';
  o2.frequency.setValueAtTime(236 * pitch, at);
  o2.frequency.exponentialRampToValueAtTime(100 * pitch, at + 0.09);
  const g2 = ctx.createGain();
  g2.gain.setValueAtTime(0.0001, at);
  g2.gain.linearRampToValueAtTime(vol * 0.5, at + 0.004);
  g2.gain.exponentialRampToValueAtTime(0.0001, at + 0.13);
  o2.connect(g2).connect(dest);
  o2.start(at);
  o2.stop(at + 0.16);
  const n = ctx.createBufferSource();
  n.buffer = noiseBuf;
  const f = ctx.createBiquadFilter();
  f.type = 'bandpass';
  f.frequency.value = 300 * pitch;
  f.Q.value = 1.1;
  const gn = ctx.createGain();
  gn.gain.setValueAtTime(vol * 0.8, at);
  gn.gain.exponentialRampToValueAtTime(0.0001, at + 0.07);
  n.connect(f).connect(gn).connect(dest);
  n.start(at, Math.random() * 1.5);
  n.stop(at + 0.09);
}

/** A closed or half-open hat: a tick of filtered noise that keeps the time between the drums. */
function hat(at, vol, open = 0) {
  const n = ctx.createBufferSource();
  n.buffer = noiseBuf;
  const f = ctx.createBiquadFilter();
  f.type = 'highpass';
  f.frequency.value = 6500;
  const g = ctx.createGain();
  g.gain.setValueAtTime(vol, at);
  g.gain.exponentialRampToValueAtTime(0.0001, at + 0.035 + open * 0.16);
  n.connect(f).connect(g).connect(M.band);
  n.start(at, Math.random() * 1.5);
  n.stop(at + 0.06 + open * 0.18);
}

/** The backbeat: a crack of noise over a short low knock. */
function snare(at, vol) {
  const n = ctx.createBufferSource();
  n.buffer = noiseBuf;
  const f = ctx.createBiquadFilter();
  f.type = 'bandpass';
  f.frequency.value = 1900;
  f.Q.value = 0.6;
  const g = ctx.createGain();
  g.gain.setValueAtTime(vol, at);
  g.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
  n.connect(f).connect(g).connect(M.band);
  n.start(at, Math.random() * 1.5);
  n.stop(at + 0.18);
  const o = ctx.createOscillator();
  o.type = 'triangle';
  o.frequency.setValueAtTime(210, at);
  o.frequency.exponentialRampToValueAtTime(140, at + 0.07);
  const og = ctx.createGain();
  og.gain.setValueAtTime(vol * 0.7, at);
  og.gain.exponentialRampToValueAtTime(0.0001, at + 0.1);
  o.connect(og).connect(M.band);
  o.start(at);
  o.stop(at + 0.12);
}

/** One plucked note of the running figure: a square wave that opens and snaps shut. */
function pluck(at, freq, dur, vol, bright) {
  const f = ctx.createBiquadFilter();
  f.type = 'lowpass';
  f.Q.value = 4;
  f.frequency.setValueAtTime(500 + 3200 * bright, at);
  f.frequency.exponentialRampToValueAtTime(380, at + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.linearRampToValueAtTime(vol, at + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  const o = ctx.createOscillator();
  o.type = 'square';
  o.frequency.value = freq;
  o.connect(f).connect(g).connect(M.band);
  o.start(at);
  o.stop(at + dur + 0.02);
}

/** A note of the theme: a singing lead with a little vibrato, for when the fight is at its height. */
function lead(at, freq, dur, vol) {
  const f = ctx.createBiquadFilter();
  f.type = 'lowpass';
  f.Q.value = 1.4;
  f.frequency.setValueAtTime(900, at);
  f.frequency.linearRampToValueAtTime(3000, at + Math.min(0.12, dur * 0.4));
  f.frequency.exponentialRampToValueAtTime(1100, at + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.linearRampToValueAtTime(vol, at + 0.03);
  g.gain.setValueAtTime(vol, at + dur * 0.7);
  g.gain.linearRampToValueAtTime(0.0001, at + dur);
  f.connect(g).connect(M.band);
  const vib = ctx.createOscillator();
  vib.frequency.value = 5.6;
  const depth = ctx.createGain();
  depth.gain.setValueAtTime(0, at);
  depth.gain.linearRampToValueAtTime(freq * 0.006, at + Math.min(0.3, dur));
  vib.connect(depth);
  vib.start(at);
  vib.stop(at + dur + 0.05);
  for (const [type, mult, level] of [['sawtooth', 1, 1], ['sawtooth', 1.005, 0.7], ['square', 0.5, 0.35]]) {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq * mult;
    depth.connect(o.frequency);
    const og = ctx.createGain();
    og.gain.value = level;
    o.connect(og).connect(f);
    o.start(at);
    o.stop(at + dur + 0.05);
  }
}

/** One note of the bass line: a plucked, growling low string. `bright` opens it up as the fight heats. */
function bassNote(at, freq, dur, vol, bright) {
  const f = ctx.createBiquadFilter();
  f.type = 'lowpass';
  f.Q.value = 3;
  f.frequency.setValueAtTime(freq * (4 + bright * 7), at);
  f.frequency.exponentialRampToValueAtTime(freq * 1.6, at + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.linearRampToValueAtTime(vol, at + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  f.connect(g).connect(M.band);
  for (const [mult, level] of [[1, 1], [2.004, 0.45]]) {
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = freq * mult;
    const og = ctx.createGain();
    og.gain.value = level;
    o.connect(og).connect(f);
    o.start(at);
    o.stop(at + dur + 0.03);
  }
}

/** A short bowed stab: the nervous repeated figure in the strings. */
function stab(at, freq, dur, vol) {
  const f = ctx.createBiquadFilter();
  f.type = 'lowpass';
  f.frequency.value = 2600;
  f.Q.value = 0.8;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.linearRampToValueAtTime(vol, at + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  f.connect(g).connect(M.band);
  for (const mult of [0.996, 1.004, 2.002]) {
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = freq * mult;
    const og = ctx.createGain();
    og.gain.value = mult > 1.5 ? 0.3 : 1;
    o.connect(og).connect(f);
    o.start(at);
    o.stop(at + dur + 0.03);
  }
}

/** A low horn swell: it opens up as it grows and closes again as it dies. */
function brass(at, freq, dur, vol) {
  const f = ctx.createBiquadFilter();
  f.type = 'lowpass';
  f.Q.value = 1.2;
  f.frequency.setValueAtTime(170, at);
  f.frequency.exponentialRampToValueAtTime(1300, at + dur * 0.4);
  f.frequency.exponentialRampToValueAtTime(240, at + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.linearRampToValueAtTime(vol, at + dur * 0.38);
  g.gain.linearRampToValueAtTime(vol * 0.7, at + dur * 0.6);
  g.gain.linearRampToValueAtTime(0.0001, at + dur);
  f.connect(g).connect(M.band);
  for (const [mult, level] of [[1, 1], [1.006, 0.8], [1.498, 0.4], [2.003, 0.45]]) {
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = freq * mult;
    const og = ctx.createGain();
    og.gain.value = level;
    o.connect(og).connect(f);
    o.start(at);
    o.stop(at + dur + 0.05);
  }
}

/** The blow a build-up lands on: a deep boom, a rush of air, and a low wrong chord left hanging. */
function impactAt(at, dest, size = 1) {
  const o = ctx.createOscillator();
  o.frequency.setValueAtTime(64, at);
  o.frequency.exponentialRampToValueAtTime(26, at + 1.5);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.linearRampToValueAtTime(0.62 * size, at + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, at + 2);
  o.connect(g).connect(dest);
  o.start(at);
  o.stop(at + 2.1);
  drum(at, 0.6 * size, 0.8, dest);
  const n = ctx.createBufferSource();
  n.buffer = noiseBuf;
  n.loop = true;
  const nf = ctx.createBiquadFilter();
  nf.type = 'lowpass';
  nf.frequency.setValueAtTime(2400, at);
  nf.frequency.exponentialRampToValueAtTime(120, at + 1.1);
  const ng = ctx.createGain();
  ng.gain.setValueAtTime(0.4 * size, at);
  ng.gain.exponentialRampToValueAtTime(0.0001, at + 1.3);
  n.connect(nf).connect(ng).connect(dest);
  n.start(at, Math.random() * 1.5);
  n.stop(at + 1.4);
  // The root with its tritone on top: the chord that never resolves.
  const cf = ctx.createBiquadFilter();
  cf.type = 'lowpass';
  cf.frequency.setValueAtTime(1000, at);
  cf.frequency.exponentialRampToValueAtTime(170, at + 2.6);
  const cg = ctx.createGain();
  cg.gain.setValueAtTime(0.0001, at);
  cg.gain.linearRampToValueAtTime(0.11 * size, at + 0.03);
  cg.gain.exponentialRampToValueAtTime(0.0001, at + 3.2);
  cf.connect(cg).connect(dest);
  for (const f of [73.42, 103.83, 146.83 * 1.004]) {
    const c = ctx.createOscillator();
    c.type = 'sawtooth';
    c.frequency.value = f;
    c.connect(cf);
    c.start(at);
    c.stop(at + 3.3);
  }
}

/** Let go of a build-up that is still climbing. */
function dropRise(t) {
  if (!M.rise) return;
  const out = M.rise.out;
  out.gain.cancelScheduledValues(t);
  out.gain.setTargetAtTime(0, t, 0.05);
  M.rise = null;
}

/**
 * A build-up `lead` seconds long: air rushing upward, a rising drone, and a drum roll that tightens,
 * all landing on one blow at the end.
 */
function rise(lead, size) {
  const t = ctx.currentTime + 0.03, end = t + lead;
  // One that is about to land is left to land; one still climbing gives way to this.
  if (M.rise && M.rise.end - t > 0.7) dropRise(t);
  const out = ctx.createGain();
  out.gain.value = 1;
  out.connect(M.band);
  M.rise = { out, end };
  setTimeout(() => out.disconnect(), (lead + 6) * 1000);

  const n = ctx.createBufferSource();
  n.buffer = noiseBuf;
  n.loop = true;
  const nf = ctx.createBiquadFilter();
  nf.type = 'bandpass';
  nf.Q.value = 1.2;
  nf.frequency.setValueAtTime(240, t);
  nf.frequency.exponentialRampToValueAtTime(5200, end);
  const ng = ctx.createGain();
  ng.gain.setValueAtTime(0.0001, t);
  ng.gain.exponentialRampToValueAtTime(0.11 * size, end);
  ng.gain.linearRampToValueAtTime(0.0001, end + 0.06);
  n.connect(nf).connect(ng).connect(out);
  n.start(t, Math.random() * 1.5);
  n.stop(end + 0.1);

  const pf = ctx.createBiquadFilter();
  pf.type = 'lowpass';
  pf.Q.value = 1.5;
  pf.frequency.setValueAtTime(260, t);
  pf.frequency.exponentialRampToValueAtTime(3000, end);
  const pg = ctx.createGain();
  pg.gain.setValueAtTime(0.0001, t);
  pg.gain.exponentialRampToValueAtTime(0.05 * size, end);
  pg.gain.linearRampToValueAtTime(0.0001, end + 0.06);
  pf.connect(pg).connect(out);
  for (const f of [146.83, 207.65, 220.0 * 1.003]) { // root, tritone and fifth, sliding up an octave together
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(f, t);
    o.frequency.exponentialRampToValueAtTime(f * 2, end);
    o.connect(pf);
    o.start(t);
    o.stop(end + 0.1);
  }

  let at = t + Math.min(0.4, lead * 0.1), gap = Math.min(0.62, lead / 7);
  while (at < end - 0.06) {
    const k = (at - t) / lead;
    drum(at, (0.1 + 0.34 * k * k) * size, 0.75 + 0.5 * k, out);
    gap = Math.max(0.075, gap * 0.87);
    at += gap;
  }
  impactAt(end, out, size);
}

/**
 * A moment in the game the score should mark.
 * 'rise' (with `lead` seconds until the moment, and `size` 0..1), 'wave' (with `lead` the wave's number,
 * from 0), 'impact', 'brute', 'fallback', 'dawn'.
 */
export function cue(name, lead = 0, size = 1) {
  if (!ctx || !M) return;
  const t = ctx.currentTime;
  if (name === 'rise') {
    rise(Math.max(0.8, lead), size);
  } else if (name === 'wave') {
    // Each wave of a night plays a step higher than the last. The change waits for the next bar.
    M.liftNext = Math.pow(2, LIFT[Math.min(LIFT.length - 1, Math.max(0, lead))] / 12);
  } else if (name === 'impact') {
    if (M.rise && Math.abs(M.rise.end - t) < 0.7) return; // the build-up in flight lands here anyway
    dropRise(t);
    impactAt(t + 0.03, M.band, size);
  } else if (name === 'brute') {
    // Two horns a semitone apart: something big has arrived.
    brass(t + 0.05, 73.42 * M.lift, 3.4, 0.17);
    brass(t + 0.05, 77.78 * M.lift, 3.4, 0.11);
    drum(t + 0.05, 0.5, 0.6);
  } else if (name === 'fallback') {
    // The pressure lets go: two notes falling away.
    pad(293.66, t + 0.1, 5, 0.1);
    pad(220.0, t + 1.0, 6, 0.1);
  } else if (name === 'dawn') {
    M.liftNext = 1;
    // The one bright chord in the score, kept for a night survived.
    pad(146.83, t + 0.3, 9, 0.11);
    pad(220.0, t + 0.7, 9, 0.09);
    pad(293.66, t + 1.3, 8, 0.08);
    pad(369.99, t + 2.1, 7, 0.06);
  }
}

// The rhythm is a sixteen-step bar that fills in as the fight heats up: a heartbeat, then a march with a
// ticking hat, then a driving 3+3+2 with a backbeat, a bass line, a running figure, strings and horns,
// and at its height a theme over the top.
const DRIVE = [0, 3, 6, 8, 11, 14];
const LIFT = [0, 2, 3, 5, 7];                                                  // semitones up, wave by wave
const BASS = [73.42, 73.42, 77.78, 73.42, 73.42, 87.31, 77.78, 73.42];        // D D Eb D | D F Eb D
const FIGURE = [293.66, 293.66, 311.13, 293.66, 349.23, 293.66, 311.13, 293.66];
const HORNS = [146.83, 174.61, 155.56, 146.83];
// The running figure: root, fifth and octave above each bass note, never still.
const RUN = [1, 2, 1.5, 2, 3, 2, 1.5, 2, 1, 2, 1.5, 2, 3, 4, 3, 2];
// The theme, a bar at a time: [step, frequency, length in steps]. It follows the bass: D D Eb D | D F Eb D.
const THEME = [
  [[0, 587.33, 6], [6, 440.0, 2], [8, 587.33, 4], [12, 698.46, 4]],
  [[0, 622.25, 2], [2, 587.33, 6], [8, 440.0, 8]],
  [[0, 466.16, 6], [6, 622.25, 2], [8, 783.99, 8]],
  [[0, 698.46, 4], [4, 587.33, 4], [8, 440.0, 8]],
  [[0, 587.33, 6], [6, 440.0, 2], [8, 587.33, 4], [12, 698.46, 4]],
  [[0, 880.0, 8], [8, 783.99, 4], [12, 698.46, 4]],
  [[0, 783.99, 6], [6, 622.25, 2], [8, 466.16, 8]],
  [[0, 587.33, 12]],
];

function playStep(n, at, d, len) {
  const s = n % 16, bar = (n >> 4) % 8;
  if (s === 0) M.lift = M.liftNext;                                            // key changes land on a downbeat
  const up = M.lift;
  if (d < 0.25) {
    if (s === 0) drum(at, 0.3, 0.6);                                           // lub
    if (s === 3) drum(at, 0.17, 0.6);                                          // dub
    if (d > 0.14 && s % 4 === 2) hat(at, 0.025);
  } else if (d < 0.5) {
    if (s === 0 || s === 8) drum(at, 0.36, 0.8);
    if (s === 6 || s === 14) drum(at, 0.2, 0.8);
    if (s % 2 === 0) hat(at, s % 4 === 0 ? 0.05 : 0.03);
    if (d > 0.4 && (s === 4 || s === 12)) snare(at, 0.1);
  } else {
    const k = (d - 0.5) * 2;
    if (DRIVE.includes(s)) drum(at, (s === 0 ? 0.44 : s === 8 ? 0.38 : 0.27) * (0.85 + 0.25 * k), 0.85);
    if (s === 4 || s === 12) snare(at, 0.16 + 0.1 * k);
    hat(at, (s % 4 === 2 ? 0.075 : s % 2 === 0 ? 0.05 : 0.028) * (0.7 + 0.5 * k), s === 14 && d > 0.7 ? 1 : 0);
    if (d > 0.75 && bar % 4 === 3 && s >= 12) drum(at, 0.16 + (s - 12) * 0.05, 1.15 + (s - 12) * 0.1); // a fill into the next phrase
    if (d > 0.75 && bar % 4 === 3 && s >= 12) snare(at, 0.08 + (s - 12) * 0.03);
  }
  if (d >= 0.35) {
    const sparse = d < 0.6;
    if (s % (sparse ? 4 : 2) === 0) bassNote(at, BASS[bar] * up, len * (sparse ? 3.2 : 1.7), 0.25 + 0.16 * d + (DRIVE.includes(s) ? 0.08 : 0), d);
  }
  // The running figure comes in with the march, in eighths, and doubles to sixteenths when the drive starts.
  if (d >= 0.3 && (d >= 0.5 || s % 2 === 0)) {
    pluck(at, BASS[bar] * 2 * RUN[s] * up, len * (d >= 0.5 ? 1.3 : 2.2), (0.045 + 0.05 * d) * (s % 4 === 0 ? 1.25 : 1), d);
  }
  if (d >= 0.55 && s % 2 === 0) stab(at, FIGURE[s >> 1] * up, 0.14, 0.09 + 0.1 * (d - 0.55) / 0.45 + (s % 8 === 0 ? 0.035 : 0));
  if (d >= 0.7 && s === 0 && bar % 2 === 0) brass(at, HORNS[bar >> 1] * up, len * 28, 0.09 + 0.07 * (d - 0.7) / 0.3);
  if (d >= 0.78) {
    for (const [step, freq, steps] of THEME[bar]) if (step === s) lead(at, freq * up, len * steps * 0.95, 0.055 + 0.07 * (d - 0.78) / 0.22);
  }
}

function phrase(at) {
  const night = M.night;
  const scale = Math.random() < 0.25 + night * 0.6 ? NOTES : CALM;
  const note = pick(scale);
  const vol = 0.07 + night * 0.03;
  const roll = Math.random();
  if (roll < 0.3) {
    pad(note, at, rand(7, 10), vol);
  } else if (roll < 0.55) {
    // Two notes a semitone or a tritone apart, left to grind against each other.
    pad(note, at, rand(8, 11), vol);
    pad(note * (Math.random() < 0.5 ? 16 / 15 : Math.SQRT2), at + rand(1.5, 3), rand(6, 8), vol * 0.8);
  } else if (roll < 0.8) {
    bell(note * 2, at, 0.07);
    bell(note * 2 * 15 / 16, at + rand(0.9, 1.6), 0.055);
    if (Math.random() < 0.4) bell(note * 2 * 0.75, at + rand(2.4, 3.2), 0.04);
  } else {
    pad(note * 0.5, at, rand(9, 12), vol * 1.2);
    pad(note * 0.5 * 1.5, at + 2, rand(6, 8), vol * 0.5);
  }
}

/**
 * Drive the score. Call every frame.
 * `mood` is { night: 0..1, threat: 0..1, playing: bool, effort: 0..1 }.
 */
export function updateMusic(mood) {
  if (!ctx || !M || ctx.state === 'closed') return;
  const t = ctx.currentTime;
  M.night = mood.night;
  M.threat = mood.threat;

  if (t - M.moodAt > 0.25) {
    M.moodAt = t;
    musicBus.gain.setTargetAtTime(mood.playing ? 0.62 : 0.4, t, 1.5);
    M.dark.gain.setTargetAtTime(mood.night * 0.34, t, 2.5);
    if (mood.night < 0.1) M.liftNext = 1; // by day the band is back in its home key
    M.shimmer.gain.setTargetAtTime(mood.night * mood.threat * 0.3, t, 1.5);
    M.droneLP.frequency.setTargetAtTime(150 + mood.threat * 140, t, 2);
    // The drive climbs quickly and lets go slowly, so the rhythm outlasts the moment that raised it.
    const want = mood.playing ? (mood.intensity !== undefined ? mood.intensity : mood.night * mood.threat) : 0;
    M.drive += (want - M.drive) * (want > M.drive ? 0.3 : 0.09);
  }
  if (mood.playing && (M.drive > 0.12 || mood.night > 0.5)) {
    if (M.nextStep < t - 0.25) { M.nextStep = t + 0.06; M.step = 0; }           // starting, or back from a stall: begin on a downbeat
    while (M.nextStep < t + 0.3) {
      const len = 60 / (94 + 54 * M.drive) / 4;                                // the tempo rises with the drive
      playStep(M.step, M.nextStep, M.drive, len);
      M.nextStep += len;
      M.step = (M.step + 1) % 128;
    }
  }
  if (t >= M.nextGust) {
    const gust = rand(0.1, 0.42) * (1 + mood.night * 0.3) * (1 - 0.55 * M.drive); // the wind gives way when the band is driving
    M.wind.gain.gain.setTargetAtTime(gust, t, rand(1.2, 3));
    M.wind.filter.frequency.setTargetAtTime(rand(200, 520), t, 2);
    M.whistle.gain.gain.setTargetAtTime(gust > 0.3 ? rand(0.02, 0.07) : 0.004, t, 2);
    M.whistle.filter.frequency.setTargetAtTime(rand(1300, 2600), t, 3);
    M.nextGust = t + rand(2, 6);
  }
  if (t >= M.nextTone) {
    phrase(t + 0.05);
    M.nextTone = t + (mood.night > 0.5 ? rand(3.5, 7) : rand(7, 13));
  }
  if (t >= M.nextCreak) {
    // Far-off metal settling in the cold.
    const f = rand(380, 1100);
    noise(rand(0.5, 1.2), 0.5, f, 0, 28, M.reverb);
    if (Math.random() < 0.5) noise(0.8, 0.35, f * rand(1.3, 1.6), rand(0.3, 0.7), 28, M.reverb);
    M.nextCreak = t + rand(14, 32);
  }
  if (mood.playing && t >= M.nextBreath) {
    // Breathing inside the helmet: in, a short hold, then a longer breath out.
    const period = 4.2 - mood.effort * 2.2;
    const g = M.breath.gain.gain, f = M.breath.filter.frequency;
    const peak = 0.035 + mood.effort * 0.05;
    g.cancelScheduledValues(t);
    g.setValueAtTime(0.0001, t);
    f.setValueAtTime(1150, t);
    g.linearRampToValueAtTime(peak, t + period * 0.26);
    g.linearRampToValueAtTime(0.0001, t + period * 0.36);
    f.setValueAtTime(720, t + period * 0.42);
    g.linearRampToValueAtTime(peak * 0.8, t + period * 0.56);
    g.linearRampToValueAtTime(0.0001, t + period * 0.92);
    M.nextBreath = t + period;
  } else if (!mood.playing && t >= M.nextBreath) {
    M.breath.gain.gain.setTargetAtTime(0, t, 0.2);
    M.nextBreath = t + 1;
  }
}

/** Numbers for checking the sound engine's health: how many sounds were started, and how hard the limiter is working. */
export function audioStats() {
  return ctx ? { state: ctx.state, time: ctx.currentTime, reduction: limiter.reduction, ...stat } : null;
}
export function audioContext() { return ctx; }
export function audioDebug() { return { ctx, M, musicBus, sfxBus }; }
