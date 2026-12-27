/**
 * LIVE MOD: two tempo-synced LFOs, each with its own target, shape, rate and depth.
 *
 * JavaScript twin of acid303/modulation.py (same maths, same defaults): keep both in step.
 * tests/test_modulation.py and tests/test_web_modules.mjs check them against the same values.
 * Used by the interface of both editions and by the web edition's playback engine.
 *
 * - "Continuous" targets move all the time: cutoff (MIDI CC 74, TD-3-MO), pitch (MIDI pitch bend),
 *   resonance / env_mod / decay (built-in synth only: the TD-3 has no MIDI control for them).
 * - "Step" targets change the notes the app plays: accent, gate (note length), octave.
 */

import { MAX_PITCH, MIN_PITCH } from "./sparkline.js";

export const SHAPES = ["sine", "triangle", "ramp", "saw", "square", "random"];
export const STEP_TARGETS = ["accent", "gate", "octave"];
export const TARGETS = ["cutoff", "pitch", ...STEP_TARGETS, "resonance", "env_mod", "decay"];

export const defaultLfos = () => [
  { on: false, target: "cutoff", shape: "sine", rate: 1, depth: 60 },
  { on: false, target: "accent", shape: "sine", rate: 0.5, depth: 70 },
];

/** `base` with the valid settings of `patch` applied (anything invalid is ignored). */
export function cleanLfo(patch, base) {
  const out = { ...base };
  if (!patch || typeof patch !== "object") return out;
  if (patch.on !== undefined && patch.on !== null) out.on = Boolean(patch.on);
  if (TARGETS.includes(patch.target)) out.target = patch.target;
  if (SHAPES.includes(patch.shape)) out.shape = patch.shape;
  const num = (v, low, high) => Math.max(low, Math.min(high, Number(v)));
  const given = (v) => v !== undefined && v !== null && Number.isFinite(Number(v));
  if (given(patch.rate)) out.rate = num(patch.rate, 1 / 16, 16);
  if (given(patch.depth)) out.depth = Math.round(num(patch.depth, 0, 100));
  return out;
}

/** Value (-1..1) of an LFO after `cycles` cycles. Random holds one value per cycle. */
export function wave(shape, cycles, seed = 0) {
  const c = cycles + 1e-6; // a step that falls exactly on a cycle boundary belongs to the new cycle
  const n = Math.floor(c);
  const phase = c - n;
  if (shape === "triangle") return 1 - 4 * Math.abs(phase - 0.5);
  if (shape === "ramp") return 2 * phase - 1;
  if (shape === "saw") return 1 - 2 * phase;
  if (shape === "square") return phase < 0.5 ? 1 : -1;
  if (shape === "random") {
    const x = Math.sin(n * 127.1 + (seed + 1) * 311.7) * 43758.5453;
    return 2 * (x - Math.floor(x)) - 1;
  }
  return Math.sin(phase * 2 * Math.PI);
}

/** How far a continuous target moves at this depth: CC steps, semitones or knob points. */
export function depthRange(target, depth) {
  const d = depth / 100;
  // Pitch: squared, so that the low half of the slider gives fine vibrato.
  return target === "cutoff" ? 64 * d : target === "pitch" ? 12 * d * d : 50 * d;
}

/** Offsets of the continuous targets at song position `bars` (only targets in use). */
export function continuousMods(lfos, bars) {
  const out = {};
  lfos.forEach((lfo, i) => {
    if (!lfo.on || STEP_TARGETS.includes(lfo.target)) return;
    out[lfo.target] = (out[lfo.target] || 0) + depthRange(lfo.target, lfo.depth) * wave(lfo.shape, bars / lfo.rate, i);
  });
  return out;
}

/** The rate really used: a step target takes one value per step, so 1/16 only makes sense for random. */
export function effectiveRate(lfo) {
  return STEP_TARGETS.includes(lfo.target) && lfo.shape !== "random" ? Math.max(0.125, lfo.rate) : lfo.rate;
}

/** { pitch, accent, gate } of the note played at `bars` (pass the middle of the step). gate = offset. */
export function applyToStep(lfos, bars, pitch, accent) {
  let gate = 0;
  lfos.forEach((lfo, i) => {
    if (!lfo.on || !STEP_TARGETS.includes(lfo.target) || lfo.depth <= 0) return;
    const depth = lfo.depth / 100;
    const w = wave(lfo.shape, bars / effectiveRate(lfo), i);
    if (lfo.target === "gate") {
      gate += 0.45 * depth * w;
      return;
    }
    // The deeper, the more of the wave takes effect; the middle leaves the note as written.
    const side = w > 1 - depth ? 1 : w < depth - 1 ? -1 : 0;
    if (lfo.target === "accent" && side) accent = side > 0;
    else if (lfo.target === "octave" && pitch + 12 * side >= MIN_PITCH && pitch + 12 * side <= MAX_PITCH) pitch += 12 * side;
  });
  return { pitch, accent, gate };
}

export const gateActive = (lfos) => lfos.some((l) => l.on && l.target === "gate" && l.depth > 0);
