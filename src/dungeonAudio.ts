// Web-Audio synth — procedural music + SFX for Striker Arena.
// All sounds are generated at runtime via OscillatorNodes, so no asset
// dependencies. Honours user settings (musicOn / sfxOn) read at start time.

import { loadData } from './storage';

let ac: AudioContext | null = null;
let masterGain: GainNode | null = null;
let musicGain: GainNode | null = null;
let sfxGain: GainNode | null = null;

let musicTimer: number | null = null;
let beatIdx = 0;
let nextBeatTime = 0;
let baseBpm = 110;
let bpmMul = 1;

const LOOKAHEAD_SEC = 0.12;
const TICK_MS = 30;

// Lazy — first call creates the context; subsequent calls just resume if
// suspended (iOS Safari blocks autoplay until a user gesture).
function ensureCtx(): AudioContext {
  if (!ac) {
    const Ctor = (window as any).AudioContext || (window as any).webkitAudioContext;
    ac = new Ctor() as AudioContext;
    masterGain = ac.createGain();
    masterGain.gain.value = 0.7;
    masterGain.connect(ac.destination);
    musicGain = ac.createGain();
    musicGain.gain.value = 0.32;
    musicGain.connect(masterGain);
    sfxGain = ac.createGain();
    sfxGain.gain.value = 0.65;
    sfxGain.connect(masterGain);
  }
  if (ac.state === 'suspended') {
    ac.resume().catch(() => {});
  }
  return ac;
}

function settings() {
  try { return loadData().settings; } catch { return { sfxOn: true, musicOn: true }; }
}

// ── Atomic sound primitives ──────────────────────────────────────────────

interface BlipOpts {
  freq: number;
  dur?: number;
  type?: OscillatorType;
  attack?: number;
  release?: number;
  peak?: number;
  pitchSlide?: number;        // freq Hz to slide to over the duration
  filter?: { freq: number; q?: number; sweepTo?: number };
  target?: 'sfx' | 'music';
  startOffset?: number;       // schedule N seconds in the future (for music)
}

function blip(o: BlipOpts) {
  const ctx = ensureCtx();
  const t = ctx.currentTime + (o.startOffset ?? 0);
  const dur = o.dur ?? 0.1;
  const peak = o.peak ?? 0.18;
  const targetGain = (o.target === 'music' ? musicGain : sfxGain)!;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = o.type ?? 'sine';
  osc.frequency.setValueAtTime(o.freq, t);
  if (o.pitchSlide !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.pitchSlide), t + dur);
  }
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + (o.attack ?? 0.005));
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  let last: AudioNode = osc;
  last.connect(g);
  if (o.filter) {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(o.filter.freq, t);
    f.Q.value = o.filter.q ?? 1;
    if (o.filter.sweepTo !== undefined) {
      f.frequency.exponentialRampToValueAtTime(Math.max(50, o.filter.sweepTo), t + dur);
    }
    g.disconnect();
    last.connect(g);
    g.connect(f);
    f.connect(targetGain);
  } else {
    g.connect(targetGain);
  }
  osc.start(t);
  osc.stop(t + dur + 0.05);
}

// White-noise burst — used for hi-hat + impact thud.
function noise(o: { dur: number; peak?: number; filterFreq?: number; sweepTo?: number; target?: 'sfx' | 'music'; startOffset?: number }) {
  const ctx = ensureCtx();
  const t = ctx.currentTime + (o.startOffset ?? 0);
  const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * o.dur), ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const g = ctx.createGain();
  const peak = o.peak ?? 0.2;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
  let chain: AudioNode = src;
  chain.connect(g);
  if (o.filterFreq !== undefined) {
    const f = ctx.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.setValueAtTime(o.filterFreq, t);
    if (o.sweepTo !== undefined) f.frequency.exponentialRampToValueAtTime(o.sweepTo, t + o.dur);
    g.disconnect();
    chain.connect(g);
    g.connect(f);
    f.connect((o.target === 'music' ? musicGain : sfxGain)!);
  } else {
    g.connect((o.target === 'music' ? musicGain : sfxGain)!);
  }
  src.start(t);
  src.stop(t + o.dur + 0.05);
}

// ── SFX ──────────────────────────────────────────────────────────────────

function ifSfxOn(fn: () => void) { if (settings().sfxOn) fn(); }

export const sfx = {
  fire: () => ifSfxOn(() => blip({ freq: 1800, dur: 0.04, type: 'square', peak: 0.06, pitchSlide: 900 })),
  hit:  () => ifSfxOn(() => blip({ freq: 600, dur: 0.06, type: 'triangle', peak: 0.10 })),
  crit: () => ifSfxOn(() => {
    blip({ freq: 1400, dur: 0.10, type: 'sawtooth', peak: 0.12, pitchSlide: 2400, filter: { freq: 4000, sweepTo: 1800, q: 2 } });
    blip({ freq: 2200, dur: 0.08, type: 'square', peak: 0.06, startOffset: 0.02 });
  }),
  kill: () => ifSfxOn(() => {
    blip({ freq: 420, dur: 0.18, type: 'sawtooth', peak: 0.14, pitchSlide: 120, filter: { freq: 1800, sweepTo: 400 } });
  }),
  goalDamage: () => ifSfxOn(() => {
    noise({ dur: 0.20, peak: 0.45, filterFreq: 200 });
    blip({ freq: 80, dur: 0.45, type: 'sine', peak: 0.5, pitchSlide: 40 });
  }),
  levelUp: () => ifSfxOn(() => {
    const notes = [523, 659, 784, 1046];   // C E G C arpeggio
    notes.forEach((n, i) => blip({ freq: n, dur: 0.18, type: 'triangle', peak: 0.18, startOffset: i * 0.06 }));
  }),
  combo: (level: number) => ifSfxOn(() => {
    const f = 600 + Math.min(20, level) * 50;
    blip({ freq: f, dur: 0.08, type: 'square', peak: 0.10, filter: { freq: 2400, q: 1 } });
  }),
  banner: () => ifSfxOn(() => {
    blip({ freq: 110, dur: 0.4, type: 'sawtooth', peak: 0.30, pitchSlide: 220, filter: { freq: 600, sweepTo: 2400 } });
    noise({ dur: 0.6, peak: 0.18, filterFreq: 800, sweepTo: 4000, startOffset: 0.04 });
  }),
  pickup: () => ifSfxOn(() => {
    blip({ freq: 880, dur: 0.06, type: 'square', peak: 0.07, pitchSlide: 1320 });
  }),
  victory: () => ifSfxOn(() => {
    [392, 523, 659, 784, 1046].forEach((n, i) => blip({ freq: n, dur: 0.30, type: 'triangle', peak: 0.18, startOffset: i * 0.10 }));
  }),
  defeat: () => ifSfxOn(() => {
    blip({ freq: 220, dur: 0.5, type: 'sawtooth', peak: 0.30, pitchSlide: 60, filter: { freq: 1800, sweepTo: 200 } });
    noise({ dur: 0.7, peak: 0.18, filterFreq: 200, startOffset: 0.05 });
  }),
};

// ── Procedural music ─────────────────────────────────────────────────────
// 4/4 at ~110 BPM. 16 8th notes per bar. 4-bar progression in A minor:
// Am, F, C, G — root frequencies (Hz) for the bass line:
const ROOTS = [110, 87.31, 130.81, 98.00];
// A simple 5-note arp on top — Am pentatonic-ish.
const ARP =   [0, 3, 7, 10, 12, 7, 3, 0]; // semitone offsets from root, per 8th

function midiHz(rootHz: number, semitones: number) {
  return rootHz * Math.pow(2, semitones / 12);
}

function kick(t: number) {
  const ctx = ensureCtx();
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(140, t);
  osc.frequency.exponentialRampToValueAtTime(40, t + 0.18);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(0.45, t + 0.005);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.20);
  osc.connect(g).connect(musicGain!);
  osc.start(t);
  osc.stop(t + 0.25);
}

function hat(t: number, open = false) {
  noise({
    dur: open ? 0.16 : 0.06,
    peak: open ? 0.10 : 0.08,
    filterFreq: 7000,
    target: 'music',
    startOffset: t - ensureCtx().currentTime,
  });
}

function snare(t: number) {
  noise({ dur: 0.16, peak: 0.18, filterFreq: 1600, sweepTo: 600, target: 'music', startOffset: t - ensureCtx().currentTime });
  blip({ freq: 220, dur: 0.10, type: 'triangle', peak: 0.12, pitchSlide: 110, target: 'music', startOffset: t - ensureCtx().currentTime });
}

function bass(t: number, freq: number) {
  blip({ freq, dur: 0.32, type: 'sawtooth', peak: 0.14, filter: { freq: 600, q: 4 }, target: 'music', startOffset: t - ensureCtx().currentTime });
}

function lead(t: number, freq: number) {
  blip({ freq, dur: 0.12, type: 'square', peak: 0.06, filter: { freq: 3000, q: 2 }, target: 'music', startOffset: t - ensureCtx().currentTime });
}

function scheduler() {
  const ctx = ensureCtx();
  if (!musicGain) return;
  const eighth = (60 / (baseBpm * bpmMul)) / 2;
  while (nextBeatTime < ctx.currentTime + LOOKAHEAD_SEC) {
    const beatInBar = beatIdx % 16;          // 0..15 (16 8ths)
    const barIdx = Math.floor(beatIdx / 16) % ROOTS.length;
    const root = ROOTS[barIdx];

    // Drums (8th-note resolution)
    if (beatInBar % 8 === 0) kick(nextBeatTime);                                      // 1, 3
    if (beatInBar === 8 || beatInBar === 12) kick(nextBeatTime);                      // syncopation
    if (beatInBar === 4 || beatInBar === 12) snare(nextBeatTime);                     // 2 and 4
    hat(nextBeatTime, beatInBar % 2 === 1);                                           // hat every 8th, open on offbeat

    // Bass — quarter-note pulse on root.
    if (beatInBar % 4 === 0) bass(nextBeatTime, root);
    if (beatInBar === 14)    bass(nextBeatTime, midiHz(root, 7));                     // pickup

    // Lead arp — quieter, every 8th.
    const arpStep = ARP[beatInBar % ARP.length];
    if (beatInBar % 2 === 0) lead(nextBeatTime, midiHz(root * 4, arpStep));

    nextBeatTime += eighth;
    beatIdx++;
  }
}

export function startMusic(bpm = 110) {
  if (!settings().musicOn) return;
  ensureCtx();
  if (musicTimer !== null) return;
  baseBpm = bpm;
  bpmMul = 1;
  beatIdx = 0;
  nextBeatTime = ac!.currentTime + 0.1;
  musicTimer = window.setInterval(scheduler, TICK_MS);
}

export function stopMusic() {
  if (musicTimer !== null) {
    clearInterval(musicTimer);
    musicTimer = null;
  }
}

export function setMusicTempo(mul: number) {
  bpmMul = Math.max(0.5, Math.min(2, mul));
}

export function duckMusic(durSec: number) {
  if (!musicGain || !ac) return;
  const t = ac.currentTime;
  const original = musicGain.gain.value || 0.32;
  musicGain.gain.cancelScheduledValues(t);
  musicGain.gain.setValueAtTime(original, t);
  musicGain.gain.linearRampToValueAtTime(original * 0.4, t + 0.05);
  musicGain.gain.linearRampToValueAtTime(original, t + durSec);
}

// Used to bring the audio context back from a 'suspended' state — e.g. after
// the user backgrounded the app or before any sound has been requested.
export function resumeAudio() {
  ensureCtx();
}
