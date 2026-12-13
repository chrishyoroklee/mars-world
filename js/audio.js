// All sound is synthesised in the browser: effects, the ambient score, wind and suit breathing.
// Nothing is loaded from a file.

let ctx = null;
let master = null;
let sfxBus = null;
let musicBus = null;
let noiseBuf = null;
let muted = false;
let M = null; // the running score

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

/** Must be called from a click or key handler, or the browser keeps the context suspended. */
export function initAudio() {
  if (ctx) {
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return;
  }
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.ratio.value = 4;
    comp.connect(ctx.destination);
    master = ctx.createGain();
    master.connect(comp);
    sfxBus = ctx.createGain();
    sfxBus.gain.value = 0.24;
    sfxBus.connect(master);
    musicBus = ctx.createGain();
    musicBus.gain.value = 0;
    musicBus.connect(master);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    buildScore();
  } catch (e) {
    ctx = null;
  }
}

export function toggleMute() {
  muted = !muted;
  if (master) master.gain.setTargetAtTime(muted ? 0 : 1, ctx.currentTime, 0.05);
  return muted;
}

// ---------------------------------------------------------------- effects

function tone(type, f0, f1, dur, vol, delay = 0, dest = sfxBus) {
  if (!ctx || muted) return;
  const t = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(f0, t);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  osc.connect(g).connect(dest);
  osc.start(t);
  osc.stop(t + dur + 0.02);
}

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

export const sfx = {
  shoot() { tone('sawtooth', 820, 150, 0.1, 0.2); tone('sine', 150, 50, 0.12, 0.35); noise(0.07, 0.22, 2600); },
  turret() { tone('square', 500, 220, 0.07, 0.06); noise(0.04, 0.06, 3000); },
  hit() { noise(0.06, 0.2, 1300); },
  kill() { tone('triangle', 300, 45, 0.3, 0.3); noise(0.22, 0.22, 420); },
  pickup() { tone('sine', 880, 1560, 0.09, 0.14); },
  build() { tone('triangle', 130, 300, 0.2, 0.28); noise(0.3, 0.25, 500, 0, 0.6); tone('sine', 60, 40, 0.5, 0.3, 0.1); },
  deny() { tone('square', 150, 110, 0.12, 0.1); },
  hurt() { tone('sawtooth', 170, 55, 0.25, 0.3); noise(0.12, 0.2, 700); },
  crash() { noise(0.7, 0.45, 220, 0, 0.5); tone('sawtooth', 100, 28, 0.6, 0.3); },
  step() { noise(0.09, 0.1, 150, 0, 0.7, sfxBus, 'lowpass'); },
  land() { noise(0.16, 0.2, 130, 0, 0.7, sfxBus, 'lowpass'); },
  dusk() { tone('sawtooth', 220, 218, 0.5, 0.12); tone('sawtooth', 155.6, 154, 0.9, 0.14, 0.45); tone('sine', 55, 36, 1.6, 0.4, 0.4); },
  dawn() { tone('sine', 293.7, 293.7, 0.5, 0.12); tone('sine', 440, 440, 0.6, 0.12, 0.3); tone('sine', 587.3, 587.3, 1.1, 0.12, 0.6); },
};

// ---------------------------------------------------------------- the score

// D with a flattened second and fifth: the notes that never quite resolve.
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

  // A low drone that breathes: two detuned saws and their octave under a slow filter sweep.
  const droneLP = ctx.createBiquadFilter();
  droneLP.type = 'lowpass';
  droneLP.frequency.value = 150;
  droneLP.Q.value = 2.5;
  const drone = ctx.createGain();
  drone.gain.value = 0.5;
  droneLP.connect(drone);
  drone.connect(dry);
  drone.connect(reverb);
  voice('sawtooth', 36.71, 0.34, droneLP);
  voice('sawtooth', 36.71 * 1.007, 0.34, droneLP);
  voice('sine', 73.42, 0.4, droneLP);
  voice('sine', 110.0, 0.1, droneLP);
  lfo(0.043, 45, droneLP.frequency);
  lfo(0.071, 0.12, drone.gain);

  // Night adds the wrong notes underneath: a semitone and a tritone against the root.
  const darkLP = ctx.createBiquadFilter();
  darkLP.type = 'lowpass';
  darkLP.frequency.value = 240;
  const dark = ctx.createGain();
  dark.gain.value = 0;
  darkLP.connect(dark);
  dark.connect(dry);
  dark.connect(reverb);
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
    reverb, dry, dark, shimmer, wind, whistle, breath, droneLP,
    nextTone: now + 3, nextPulse: now, nextBreath: now + 1, nextCreak: now + rand(8, 16), nextGust: now,
    night: 0, threat: 0, moodAt: 0,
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

function thump(at, vol) {
  const o = ctx.createOscillator();
  o.frequency.setValueAtTime(62, at);
  o.frequency.exponentialRampToValueAtTime(34, at + 0.22);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.linearRampToValueAtTime(vol, at + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, at + 0.32);
  o.connect(g).connect(M.dry);
  o.start(at);
  o.stop(at + 0.4);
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
  if (!ctx || !M || ctx.state !== 'running') return;
  const t = ctx.currentTime;
  M.night = mood.night;
  M.threat = mood.threat;

  if (t - M.moodAt > 0.25) {
    M.moodAt = t;
    musicBus.gain.setTargetAtTime(mood.playing ? 0.62 : 0.4, t, 1.5);
    M.dark.gain.setTargetAtTime(mood.night * 0.34, t, 2.5);
    M.shimmer.gain.setTargetAtTime(mood.night * mood.threat * 0.3, t, 1.5);
    M.droneLP.frequency.setTargetAtTime(150 + mood.threat * 140, t, 2);
  }
  if (t >= M.nextGust) {
    const gust = rand(0.1, 0.42) * (1 + mood.night * 0.3);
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
  if (mood.night > 0.5 && mood.playing && t >= M.nextPulse) {
    // A slow double thump, like a pulse heard through the suit. It quickens as they close in.
    const v = 0.22 + mood.threat * 0.3;
    thump(t + 0.02, v);
    thump(t + 0.27, v * 0.6);
    M.nextPulse = t + 1.55 - mood.threat * 0.7;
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
