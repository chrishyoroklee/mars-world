// Synthesised sound effects. Nothing is loaded; every sound is an oscillator or a burst of noise.

let ctx = null;
let master = null;
let noiseBuf = null;
let muted = false;

/** Must be called from a click or key handler, or the browser keeps the context suspended. */
export function initAudio() {
  if (ctx) {
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return;
  }
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.22;
    master.connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  } catch (e) {
    ctx = null;
  }
}

export function toggleMute() {
  muted = !muted;
  if (master) master.gain.value = muted ? 0 : 0.22;
  return muted;
}

function tone(type, f0, f1, dur, vol, delay = 0) {
  if (!ctx || muted) return;
  const t = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(f0, t);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  osc.connect(g).connect(master);
  osc.start(t);
  osc.stop(t + dur + 0.02);
}

function noise(dur, vol, freq, delay = 0) {
  if (!ctx || muted) return;
  const t = ctx.currentTime + delay;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const f = ctx.createBiquadFilter();
  f.type = 'bandpass';
  f.frequency.value = freq;
  f.Q.value = 0.8;
  const g = ctx.createGain();
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(f).connect(g).connect(master);
  src.start(t);
  src.stop(t + dur + 0.02);
}

export const sfx = {
  shoot() { tone('sawtooth', 900, 180, 0.09, 0.22); noise(0.05, 0.18, 2400); },
  turret() { tone('square', 520, 240, 0.07, 0.07); },
  hit() { noise(0.05, 0.2, 1400); },
  kill() { tone('triangle', 320, 50, 0.28, 0.3); noise(0.18, 0.2, 500); },
  pickup() { tone('sine', 880, 1560, 0.09, 0.16); },
  build() { tone('triangle', 150, 330, 0.16, 0.3); noise(0.12, 0.2, 800); },
  deny() { tone('square', 150, 110, 0.12, 0.12); },
  hurt() { tone('sawtooth', 160, 60, 0.22, 0.3); },
  crash() { noise(0.45, 0.4, 260); tone('sawtooth', 110, 30, 0.5, 0.3); },
  dusk() { tone('sawtooth', 220, 220, 0.3, 0.16); tone('sawtooth', 165, 165, 0.45, 0.16, 0.32); },
  dawn() { tone('sine', 440, 440, 0.18, 0.18); tone('sine', 660, 660, 0.18, 0.18, 0.16); tone('sine', 880, 880, 0.3, 0.18, 0.32); },
};
