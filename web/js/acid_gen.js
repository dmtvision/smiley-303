/**
 * Client-Side Researched Acid / TB-303 Sequence Generator & Pattern Transforms.
 * Full feature parity with acid303/generator.py:
 * 12 Electronic/Acid Genres, 14 Scales, 303 Accent Capacitor pairing, Slide micro-motifs,
 * 8-Variation Performance Arc, Euclidean Rhythm, Independent Lane Rotation & Polyrhythm Unroll.
 */

import {
  DEFAULT_PITCH,
  MAX_PITCH,
  MIN_PITCH,
  NOTE_NAMES,
  clampPitch,
  defaultAnalogPatch,
  sanitizePattern,
} from "./sysex_codec.js";

export const SCALES = {
  pentatonic_minor: { name: "Minor Pentatonic", intervals: [0, 3, 5, 7, 10], vibe: "Raw classic 303 acid" },
  acid_blues: { name: "Acid Blues", intervals: [0, 3, 5, 6, 7, 10], vibe: "Funky Chicago / Electro bite" },
  phrygian: { name: "Phrygian", intervals: [0, 1, 3, 5, 7, 8, 10], vibe: "Dark Techno / Psytrance tension" },
  phrygian_dominant: { name: "Phrygian Dominant", intervals: [0, 1, 4, 5, 7, 8, 10], vibe: "Goa / Psychedelic Eastern" },
  natural_minor: { name: "Natural Minor (Aeolian)", intervals: [0, 2, 3, 5, 7, 8, 10], vibe: "Deep / Acid Trance / EBM" },
  harmonic_minor: { name: "Harmonic Minor", intervals: [0, 2, 3, 5, 7, 8, 11], vibe: "Dramatic Goa / Trance" },
  dorian: { name: "Dorian", intervals: [0, 2, 3, 5, 7, 9, 10], vibe: "Hypnotic House / Dub / Minimal" },
  locrian: { name: "Locrian", intervals: [0, 1, 3, 5, 6, 8, 10], vibe: "Industrial / Hard Techno dread" },
  chromatic_tension: { name: "Chromatic Tension", intervals: [0, 1, 2, 3, 6, 7, 10, 11], vibe: "Relentless Schranz / Rave dissonance" },
  hirajoshi: { name: "Hirajoshi (Japanese)", intervals: [0, 2, 3, 7, 8], vibe: "Hypnotic Deep / Minimal" },
  whole_tone: { name: "Whole Tone", intervals: [0, 2, 4, 6, 8, 10], vibe: "Dreamy / Alien psychedelic" },
  mixolydian: { name: "Mixolydian", intervals: [0, 2, 4, 5, 7, 9, 10], vibe: "Driving 90s Rave / Funk" },
  raga_bhairav: { name: "Raga Bhairav", intervals: [0, 1, 4, 5, 7, 8, 11], vibe: "Mystical Goa / Forest" },
  gnawa_guembri: { name: "Gnawa Guembri", intervals: [0, 3, 5, 7, 10], vibe: "Trance-ritual polyrhythmic" },
};

export const GENRES = {
  acid_house: {
    key: "acid_house", name: "Acid House", era: "87 Chicago",
    description: "Bouncy Phuture-style syncopation with spacious rests, off-beat accents, and wide octave slides.",
    bpm: 122, default_scale: "pentatonic_minor", default_root: "A", base_octave: 1,
    step_weights: [0.7, 0.35, 0.78, 0.82, 0.5, 0.4, 0.8, 0.65, 0.68, 0.35, 0.85, 0.72, 0.45, 0.62, 0.82, 0.55],
    accent_weights: [0.15, 0.25, 0.45, 0.85, 0.2, 0.3, 0.75, 0.4, 0.2, 0.35, 0.85, 0.55, 0.25, 0.65, 0.75, 0.35],
    density: 0.64, root_anchor: 0.48, accent_density: 0.34, accent_pair_bias: 0.3, slide_density: 0.36, tie_density: 0.14,
    octave_jump: 0.38, motif_size: [3, 5], polymetric_lengths: [16], triplet_chance: 0, kick_avoid: false,
    octave_whip_bias: 0.45, liquid_dive_bias: 0.3,
    patch_defaults: { waveform: "saw", cutoff: 38, resonance: 76, env_mod: 66, decay: 48, accent: 78, overdrive: 25 },
  },
  acid_techno: {
    key: "acid_techno", name: "Acid Techno", era: "90s London",
    description: "Relentless 16th-note Phrygian drive with 3-3-3-3-4 tresillo accent pressure and screaming peaks.",
    bpm: 138, default_scale: "phrygian", default_root: "F", base_octave: 1,
    step_weights: [0.95, 0.88, 0.9, 0.96, 0.88, 0.9, 0.96, 0.88, 0.92, 0.96, 0.88, 0.9, 0.96, 0.88, 0.92, 0.9],
    accent_weights: [0.82, 0.2, 0.25, 0.9, 0.35, 0.2, 0.9, 0.3, 0.25, 0.88, 0.45, 0.25, 0.85, 0.35, 0.75, 0.4],
    density: 0.92, root_anchor: 0.52, accent_density: 0.4, accent_pair_bias: 0.45, slide_density: 0.34, tie_density: 0.06,
    octave_jump: 0.32, motif_size: [3, 4], polymetric_lengths: [16], triplet_chance: 0, kick_avoid: false,
    octave_whip_bias: 0.42, liquid_dive_bias: 0.25,
    patch_defaults: { waveform: "saw", cutoff: 44, resonance: 84, env_mod: 74, decay: 36, accent: 88, distortion_on: true, distortion_drive: 55, overdrive: 62, muffler: "soft", accent_sweep: "high" },
  },
  deep_techno: {
    key: "deep_techno", name: "Deep / Hypnotic Techno", era: "Berlin",
    description: "Polymetric odd-length loops (7-15 steps) phasing against 4/4 with dark hypnotic repetition.",
    bpm: 128, default_scale: "dorian", default_root: "D", base_octave: 1,
    step_weights: [0.85, 0.45, 0.75, 0.6, 0.55, 0.7, 0.82, 0.45, 0.72, 0.5, 0.78, 0.55, 0.65, 0.5, 0.75, 0.45],
    accent_weights: [0.45, 0.2, 0.55, 0.65, 0.2, 0.45, 0.7, 0.25, 0.4, 0.3, 0.75, 0.3, 0.4, 0.35, 0.6, 0.25],
    density: 0.68, root_anchor: 0.6, accent_density: 0.25, accent_pair_bias: 0.2, slide_density: 0.28, tie_density: 0.18,
    octave_jump: 0.18, motif_size: [2, 4], polymetric_lengths: [7, 9, 11, 12, 13, 15, 16], triplet_chance: 0, kick_avoid: false,
    octave_whip_bias: 0.25, liquid_dive_bias: 0.2,
    patch_defaults: { waveform: "square", cutoff: 28, resonance: 60, env_mod: 48, decay: 52, accent: 62, sub_osc_on: true, sub_osc_level: 55, overdrive: 20, soft_attack: 22 },
  },
  psytrance_rolling: {
    key: "psytrance_rolling", name: "Psytrance (Rolling)", era: "Modern Psy",
    description: "Classic K-b-b-b kick pocket (rest on 1, 5, 9, 13) with tight root rolls and sudden b2/+12 squelches.",
    bpm: 140, default_scale: "phrygian", default_root: "F", base_octave: 1,
    step_weights: [0, 0.98, 0.98, 0.98, 0, 0.98, 0.98, 0.98, 0, 0.98, 0.98, 0.98, 0, 0.98, 0.98, 0.98],
    accent_weights: [0, 0.2, 0.35, 0.78, 0, 0.2, 0.45, 0.75, 0, 0.25, 0.4, 0.8, 0, 0.3, 0.55, 0.85],
    density: 0.75, root_anchor: 0.72, accent_density: 0.28, accent_pair_bias: 0.25, slide_density: 0.2, tie_density: 0,
    octave_jump: 0.24, motif_size: [2, 4], polymetric_lengths: [16], triplet_chance: 0, kick_avoid: true,
    octave_whip_bias: 0.4, liquid_dive_bias: 0.2,
    patch_defaults: { waveform: "saw", cutoff: 35, resonance: 74, env_mod: 82, decay: 24, accent: 85, overdrive: 42, sweep_speed: "fast" },
  },
  psytrance_goa: {
    key: "psytrance_goa", name: "Goa / Forest Acid", era: "90s Goa",
    description: "Serpentine Phrygian Dominant 16ths & triplets with hypnotic Eastern glides and liquid filter sweeps.",
    bpm: 142, default_scale: "phrygian_dominant", default_root: "E", base_octave: 2,
    step_weights: [0.95, 0.9, 0.94, 0.92, 0.9, 0.94, 0.92, 0.9, 0.95, 0.92, 0.94, 0.92, 0.9, 0.94, 0.95, 0.92],
    accent_weights: [0.55, 0.3, 0.7, 0.45, 0.35, 0.75, 0.5, 0.4, 0.6, 0.35, 0.78, 0.5, 0.4, 0.75, 0.65, 0.55],
    density: 0.94, root_anchor: 0.4, accent_density: 0.38, accent_pair_bias: 0.35, slide_density: 0.46, tie_density: 0.05,
    octave_jump: 0.34, motif_size: [4, 6], polymetric_lengths: [12, 16], triplet_chance: 0.35, kick_avoid: false,
    octave_whip_bias: 0.35, liquid_dive_bias: 0.25,
    patch_defaults: { waveform: "saw", cutoff: 48, resonance: 86, env_mod: 78, decay: 32, accent: 86, filter_fm: 28, overdrive: 45 },
  },
  electro: {
    key: "electro", name: "Detroit Electro", era: "Drexciya",
    description: "Broken electro-funk rhythm (1, 4, 7, 11, 14), snappy un-tied 16ths, and aquatic downward dives.",
    bpm: 130, default_scale: "acid_blues", default_root: "C", base_octave: 1,
    step_weights: [0.95, 0.2, 0.45, 0.9, 0.25, 0.35, 0.88, 0.4, 0.45, 0.25, 0.92, 0.5, 0.35, 0.85, 0.6, 0.45],
    accent_weights: [0.75, 0.15, 0.3, 0.85, 0.15, 0.25, 0.8, 0.35, 0.25, 0.2, 0.88, 0.4, 0.2, 0.82, 0.5, 0.35],
    density: 0.58, root_anchor: 0.46, accent_density: 0.36, accent_pair_bias: 0.22, slide_density: 0.26, tie_density: 0.08,
    octave_jump: 0.42, motif_size: [3, 5], polymetric_lengths: [16], triplet_chance: 0, kick_avoid: false,
    octave_whip_bias: 0.25, liquid_dive_bias: 0.55,
    patch_defaults: { waveform: "square", cutoff: 46, resonance: 70, env_mod: 72, decay: 30, accent: 76, sub_osc_on: true, sub_osc_level: 40 },
  },
  hard_techno: {
    key: "hard_techno", name: "Hard Techno / Schranz", era: "Industrial",
    description: "Punishing high-BPM industrial assault with stacked double-accents and brutal low-end tension.",
    bpm: 146, default_scale: "locrian", default_root: "F#", base_octave: 1,
    step_weights: [0.96, 0.92, 0.94, 0.96, 0.92, 0.9, 0.95, 0.94, 0.96, 0.92, 0.95, 0.9, 0.94, 0.96, 0.94, 0.92],
    accent_weights: [0.85, 0.55, 0.35, 0.9, 0.65, 0.3, 0.88, 0.5, 0.4, 0.85, 0.7, 0.35, 0.88, 0.65, 0.82, 0.6],
    density: 0.95, root_anchor: 0.58, accent_density: 0.48, accent_pair_bias: 0.62, slide_density: 0.3, tie_density: 0.04,
    octave_jump: 0.28, motif_size: [2, 4], polymetric_lengths: [16], triplet_chance: 0, kick_avoid: false,
    octave_whip_bias: 0.35, liquid_dive_bias: 0.25,
    patch_defaults: { waveform: "saw", cutoff: 52, resonance: 90, env_mod: 85, decay: 28, accent: 96, distortion_on: true, distortion_drive: 85, overdrive: 88, muffler: "hard", accent_sweep: "high" },
  },
  minimal: {
    key: "minimal", name: "Minimal / Microhouse", era: "00s Cologne",
    description: "Ultra-sparse off-beat micro-pockets with crisp decay, subtle ties, and plenty of air.",
    bpm: 125, default_scale: "hirajoshi", default_root: "G", base_octave: 1,
    step_weights: [0.45, 0.25, 0.65, 0.4, 0.2, 0.35, 0.6, 0.3, 0.35, 0.25, 0.7, 0.35, 0.2, 0.45, 0.55, 0.25],
    accent_weights: [0.25, 0.2, 0.65, 0.45, 0.15, 0.25, 0.6, 0.3, 0.2, 0.25, 0.7, 0.4, 0.15, 0.5, 0.55, 0.25],
    density: 0.38, root_anchor: 0.55, accent_density: 0.24, accent_pair_bias: 0.15, slide_density: 0.22, tie_density: 0.16,
    octave_jump: 0.25, motif_size: [2, 4], polymetric_lengths: [16], triplet_chance: 0, kick_avoid: false,
    octave_whip_bias: 0.25, liquid_dive_bias: 0.2,
    patch_defaults: { waveform: "square", cutoff: 30, resonance: 54, env_mod: 52, decay: 26, accent: 58, overdrive: 10 },
  },
  acid_trance: {
    key: "acid_trance", name: "Acid Trance", era: "90s Frankfurt",
    description: "Hardfloor-inspired euphoric octave arpeggios, call-and-response phrases, and soaring resonant crests.",
    bpm: 138, default_scale: "natural_minor", default_root: "A", base_octave: 1,
    step_weights: [0.92, 0.8, 0.88, 0.85, 0.78, 0.82, 0.9, 0.84, 0.92, 0.8, 0.88, 0.85, 0.82, 0.86, 0.92, 0.88],
    accent_weights: [0.55, 0.25, 0.75, 0.5, 0.3, 0.45, 0.85, 0.4, 0.55, 0.25, 0.8, 0.55, 0.35, 0.55, 0.88, 0.45],
    density: 0.86, root_anchor: 0.42, accent_density: 0.36, accent_pair_bias: 0.35, slide_density: 0.42, tie_density: 0.08,
    octave_jump: 0.48, motif_size: [4, 5], polymetric_lengths: [16], triplet_chance: 0, kick_avoid: false,
    octave_whip_bias: 0.52, liquid_dive_bias: 0.35,
    patch_defaults: { waveform: "saw", cutoff: 50, resonance: 82, env_mod: 76, decay: 46, accent: 82, overdrive: 38, accent_sweep: "high" },
  },
  rave_breakbeat: {
    key: "rave_breakbeat", name: "Rave / Breakbeat Acid", era: "92 UK Rave",
    description: "Syncopated breakbeat pockets, gnarly blue-note bends, sustained ties, and raw warehouse energy.",
    bpm: 134, default_scale: "acid_blues", default_root: "E", base_octave: 1,
    step_weights: [0.92, 0.35, 0.75, 0.85, 0.4, 0.55, 0.88, 0.6, 0.5, 0.45, 0.9, 0.72, 0.55, 0.78, 0.85, 0.65],
    accent_weights: [0.65, 0.2, 0.55, 0.88, 0.25, 0.35, 0.82, 0.5, 0.3, 0.35, 0.86, 0.65, 0.35, 0.75, 0.8, 0.45],
    density: 0.72, root_anchor: 0.46, accent_density: 0.38, accent_pair_bias: 0.38, slide_density: 0.38, tie_density: 0.18,
    octave_jump: 0.4, motif_size: [3, 5], polymetric_lengths: [16], triplet_chance: 0, kick_avoid: false,
    octave_whip_bias: 0.35, liquid_dive_bias: 0.25,
    patch_defaults: { waveform: "saw", cutoff: 45, resonance: 80, env_mod: 72, decay: 44, accent: 84, distortion_on: true, distortion_drive: 60, overdrive: 58 },
  },
  dub_techno: {
    key: "dub_techno", name: "Dub Techno", era: "Basic Channel",
    description: "Spacious, meditative bass pulses with long tied sustains and deep sub-heavy filter breathing.",
    bpm: 120, default_scale: "dorian", default_root: "C", base_octave: 1,
    step_weights: [0.82, 0.2, 0.35, 0.72, 0.25, 0.25, 0.68, 0.35, 0.45, 0.2, 0.75, 0.3, 0.35, 0.3, 0.6, 0.25],
    accent_weights: [0.4, 0.15, 0.35, 0.72, 0.15, 0.2, 0.65, 0.25, 0.3, 0.15, 0.75, 0.25, 0.25, 0.25, 0.55, 0.2],
    density: 0.46, root_anchor: 0.64, accent_density: 0.22, accent_pair_bias: 0.12, slide_density: 0.34, tie_density: 0.34,
    octave_jump: 0.14, motif_size: [2, 3], polymetric_lengths: [12, 16], triplet_chance: 0, kick_avoid: false,
    octave_whip_bias: 0.2, liquid_dive_bias: 0.2,
    patch_defaults: { waveform: "square", cutoff: 22, resonance: 52, env_mod: 40, decay: 64, accent: 55, sub_osc_on: true, sub_osc_level: 68, soft_attack: 35, sweep_speed: "slow" },
  },
  ebm_industrial: {
    key: "ebm_industrial", name: "EBM / Industrial", era: "80s Belgium",
    description: "Relentless mechanical octave-pumping 16th basslines with rigid militant accents.",
    bpm: 126, default_scale: "natural_minor", default_root: "D", base_octave: 1,
    step_weights: [0.98, 0.75, 0.96, 0.8, 0.96, 0.72, 0.96, 0.78, 0.98, 0.75, 0.96, 0.8, 0.96, 0.75, 0.96, 0.85],
    accent_weights: [0.85, 0.15, 0.75, 0.25, 0.85, 0.15, 0.75, 0.25, 0.85, 0.15, 0.75, 0.3, 0.85, 0.2, 0.8, 0.45],
    density: 0.88, root_anchor: 0.62, accent_density: 0.42, accent_pair_bias: 0.28, slide_density: 0.16, tie_density: 0.05,
    octave_jump: 0.52, motif_size: [2, 4], polymetric_lengths: [16], triplet_chance: 0, kick_avoid: false,
    octave_whip_bias: 0.25, liquid_dive_bias: 0.2,
    patch_defaults: { waveform: "square", cutoff: 40, resonance: 68, env_mod: 68, decay: 28, accent: 82, distortion_on: true, distortion_drive: 48, overdrive: 52 },
  },
};

export function listGenres() {
  return Object.values(GENRES).map((g) => ({
    key: g.key, name: g.name, era: g.era, description: g.description, bpm: g.bpm,
    default_scale: g.default_scale, default_root: g.default_root, density: g.density,
    accent_density: g.accent_density, slide_density: g.slide_density, octave_jump: g.octave_jump,
    root_anchor: g.root_anchor, polymetric_lengths: g.polymetric_lengths,
  }));
}

export function listScales() {
  return Object.entries(SCALES).map(([key, v]) => ({ key, name: v.name, intervals: v.intervals, vibe: v.vibe }));
}

function makeRng(seed) {
  let s = (seed !== null && seed !== undefined ? Number(seed) : Math.floor(Math.random() * 2147483647)) >>> 0;
  if (s === 0) s = 30303;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function euclideanRhythm(steps, pulses, rotation = 0) {
  const n = Math.max(1, Math.min(16, Math.trunc(steps)));
  const k = Math.max(0, Math.min(n, Math.trunc(pulses)));
  if (k === 0) return new Array(n).fill(false);
  if (k === n) return new Array(n).fill(true);
  let pat = [];
  let bucket = 0;
  for (let i = 0; i < n; i++) {
    bucket += k;
    if (bucket >= n) {
      bucket -= n;
      pat.push(true);
    } else {
      pat.push(false);
    }
  }
  const rot = ((rotation % n) + n) % n;
  if (rot) pat = [...pat.slice(-rot), ...pat.slice(0, -rot)];
  return pat;
}

function rootPitch(rootNote, baseOct = 1) {
  const idx = NOTE_NAMES.indexOf(String(rootNote || "C").toUpperCase());
  return clampPitch(baseOct * 12 + (idx >= 0 ? idx : 0));
}

export function generatePattern(opts = {}) {
  const preset = GENRES[opts.genre] || GENRES.acid_house;
  const rng = makeRng(opts.seed);
  const choice = (arr) => arr[Math.floor(rng() * arr.length)];
  const chaos = Math.max(0, Math.min(1, Number(opts.chaos ?? 0.35)));
  const rn = NOTE_NAMES.includes(String(opts.root_note || "").toUpperCase())
    ? String(opts.root_note).toUpperCase()
    : preset.default_root;
  const sk = SCALES[opts.scale] ? opts.scale : preset.default_scale;
  const scaleIv = SCALES[sk].intervals;

  let patLen = 16;
  if (opts.length !== null && opts.length !== undefined) {
    patLen = Math.max(1, Math.min(16, Math.trunc(opts.length)));
  } else if (preset.polymetric_lengths.length > 1 && rng() < 0.45 + chaos * 0.4) {
    patLen = choice(preset.polymetric_lengths);
  }
  const isTriplet = opts.triplet !== null && opts.triplet !== undefined
    ? Boolean(opts.triplet)
    : preset.triplet_chance > 0 && rng() < preset.triplet_chance;
  if (isTriplet && opts.length == null && patLen === 16) patLen = 12;

  const effDensity = Math.max(0.15, Math.min(1.0, opts.density ?? preset.density));
  const effAccent = Math.max(0.0, Math.min(0.85, opts.accent_density ?? preset.accent_density));
  const effSlide = Math.max(0.0, Math.min(0.80, opts.slide_density ?? preset.slide_density));
  const effOct = Math.max(0.0, Math.min(0.85, opts.octave_jump ?? preset.octave_jump));
  const effRoot = Math.max(0.15, Math.min(0.90, opts.root_anchor ?? preset.root_anchor));

  const baseRoot = rootPitch(rn, preset.base_octave);
  const nonZero = scaleIv.filter((iv) => iv !== 0);
  const magnetic = { 1: 1.5, 3: 1.4, 5: 1.2, 6: 1.2, 7: 1.4, 10: 1.5 };
  const lo = Math.max(1, preset.motif_size[0] - 1);
  const hi = Math.min(nonZero.length, Math.max(lo, preset.motif_size[1] - 1 + (chaos > 0.65 ? 1 : 0)));
  const k = lo + Math.floor(rng() * (hi - lo + 1));
  const sortedPool = [...nonZero].sort((a, b) => rng() * (magnetic[b] || 1) - rng() * (magnetic[a] || 1));
  const hookIv = sortedPool.slice(0, k).length ? sortedPool.slice(0, k) : [0];

  const euclidMask = opts.euclidean_hits > 0
    ? euclideanRhythm(patLen, opts.euclidean_hits, Math.floor(rng() * patLen))
    : null;

  const phraseLen = chaos < 0.35 && patLen >= 8 ? 4 : patLen >= 12 ? 8 : patLen;
  const phrasePitches = [];
  for (let i = 0; i < phraseLen; i++) {
    const iv = rng() < effRoot ? 0 : choice(hookIv);
    let octShift = 0;
    if (rng() < effOct) {
      octShift = baseRoot + iv + 12 <= MAX_PITCH ? 12 : 0;
      if (chaos > 0.65 && rng() < 0.25 && baseRoot + iv + 24 <= MAX_PITCH) octShift = 24;
    } else if (preset.base_octave >= 2 && rng() < 0.22 && baseRoot + iv - 12 >= MIN_PITCH) {
      octShift = -12;
    }
    phrasePitches.push(clampPitch(baseRoot + iv + octShift));
  }

  const existing = opts.existing || null;
  const steps = [];
  let prevAccent = false;
  let prevGate = "rest";

  for (let i = 0; i < 16; i++) {
    if (existing && existing.steps && existing.steps[i]?.locked) {
      const s = { ...existing.steps[i] };
      steps.push(s);
      prevAccent = s.accent;
      prevGate = s.gate;
      continue;
    }
    if (i >= patLen) {
      steps.push({ pitch: baseRoot, gate: "rest", accent: false, slide: false, locked: false });
      continue;
    }

    let gate = "rest";
    if (preset.kick_avoid && i % 4 === 0) {
      gate = "rest";
    } else if (euclidMask) {
      gate = euclidMask[i] ? "note" : "rest";
    } else {
      const prob = preset.step_weights[i % 16] * (0.45 + 0.75 * effDensity);
      if (rng() < prob) {
        gate = i > 0 && prevGate !== "rest" && rng() < preset.tie_density * (0.7 + chaos * 0.6) ? "tie" : "note";
      }
    }

    let pitch = baseRoot;
    if (gate === "tie" && i > 0) {
      pitch = steps[i - 1].pitch;
    } else if (gate === "note") {
      const isTurn = i >= patLen - 2;
      const mutP = 0.18 + chaos * 0.55 + (isTurn ? 0.25 : 0);
      if (i >= phraseLen && rng() < mutP) {
        const iv = rng() < effRoot * 0.85 ? 0 : choice(hookIv);
        const octShift = rng() < effOct && baseRoot + iv + 12 <= MAX_PITCH ? 12 : 0;
        pitch = clampPitch(baseRoot + iv + octShift);
      } else {
        pitch = phrasePitches[i % phraseLen];
      }
      if (preset.key === "ebm_industrial" && i % 2 === 1 && rng() < 0.55) {
        pitch = clampPitch(baseRoot + (baseRoot + 12 <= MAX_PITCH ? 12 : 0));
      }
    }

    let accent = false;
    if (gate === "note") {
      let accP = preset.accent_weights[i % 16] * (0.35 + 1.15 * effAccent);
      if (prevAccent && rng() < preset.accent_pair_bias * effAccent) accP = Math.max(accP, 0.65);
      accent = rng() < Math.min(0.92, accP);
    }

    steps.push({ pitch, gate, accent, slide: false, locked: false });
    prevAccent = accent;
    prevGate = gate;
  }

  if (steps.slice(0, patLen).every((s) => s.gate === "rest")) {
    steps[0] = { pitch: baseRoot, gate: "note", accent: true, slide: false, locked: false };
    if (patLen > 2) steps[2] = { pitch: clampPitch(baseRoot + 12), gate: "note", accent: false, slide: false, locked: false };
  }

  // Slide micro-motifs
  for (let i = 0; i < patLen; i++) {
    const st = steps[i];
    if (st.locked || st.gate === "rest") continue;
    const nxt = steps[(i + 1) % patLen];
    if (nxt.gate === "rest") continue;
    const iv = nxt.pitch - st.pitch;
    let bp = effSlide * 0.85;
    if (Math.abs(iv) >= 7) bp *= 1.35;
    else if (iv === 0) bp *= 0.45;
    if (rng() < Math.min(0.88, bp)) {
      st.slide = true;
      if (!nxt.locked && nxt.gate === "note") {
        const r = rng();
        if (r < preset.octave_whip_bias * 0.55 && st.pitch + 12 <= MAX_PITCH) {
          nxt.pitch = clampPitch(st.pitch + 12);
          nxt.accent = true;
        } else if (r < (preset.octave_whip_bias + preset.liquid_dive_bias) * 0.55 && st.pitch >= baseRoot + 12) {
          nxt.pitch = clampPitch(baseRoot + choice([0, Math.max(...scaleIv)]));
        }
      }
    }
  }

  return sanitizePattern({
    group: opts.group ?? 0,
    pattern: opts.pattern_idx ?? 0,
    length: patLen,
    triplet: isTriplet,
    steps,
    name: `${preset.name} ${rn}`,
    genre: preset.key,
    tags: [preset.key, rn, sk],
    patch: defaultAnalogPatch(preset.patch_defaults),
  });
}

export function generateVariationArc(opts = {}) {
  const preset = GENRES[opts.genre] || GENRES.acid_house;
  const baseSeed = opts.seed ?? Math.floor(Math.random() * 10000000);
  const group = opts.group ?? 0;
  const secOff = String(opts.section || "A").toUpperCase() === "A" ? 0 : 8;
  const rn = NOTE_NAMES.includes(String(opts.root_note || "").toUpperCase())
    ? String(opts.root_note).toUpperCase()
    : preset.default_root;
  const sk = SCALES[opts.scale] ? opts.scale : preset.default_scale;
  const baseRoot = rootPitch(rn, preset.base_octave);
  const scaleIv = SCALES[sk].intervals;

  const core = generatePattern({ ...opts, seed: baseSeed, group, pattern_idx: secOff + 1 });
  const labels = ["Intro", "Core", "Accent Lift", "Liquid Slides", "Octave Peak", "Rotated Twist", "Tension Break", "Climax Fill"];

  return labels.map((label, idx) => {
    let p = JSON.parse(JSON.stringify(core));
    p.group = group;
    p.pattern = secOff + idx;
    const rng = makeRng(baseSeed + (idx + 1) * 997);

    if (idx === 0) {
      for (let i = 0; i < p.length; i++) {
        const st = p.steps[i];
        if (st.gate !== "rest") {
          if (st.pitch >= baseRoot + 12) st.pitch = clampPitch(st.pitch - 12);
          if (i % 2 === 1 && rng() < 0.42) {
            st.gate = "rest"; st.accent = false; st.slide = false;
          } else if (rng() < 0.45) st.accent = false;
        }
      }
    } else if (idx === 2) {
      for (let i = 0; i < p.length; i++) {
        if (p.steps[i].gate === "note" && !p.steps[i].accent && rng() < 0.32) p.steps[i].accent = true;
      }
    } else if (idx === 3) {
      for (let i = 0; i < p.length; i++) {
        const nxt = p.steps[(i + 1) % p.length];
        if (p.steps[i].gate !== "rest" && nxt.gate !== "rest" && rng() < 0.48) p.steps[i].slide = true;
      }
    } else if (idx === 4) {
      for (let i = 0; i < p.length; i++) {
        const st = p.steps[i];
        if (st.gate === "note" && (st.accent || rng() < 0.28) && st.pitch + 12 <= MAX_PITCH) {
          st.pitch = clampPitch(st.pitch + 12); st.accent = true;
        }
      }
    } else if (idx === 5) {
      p = rotateLane(p, "pitch", 2);
      p = mutatePattern(p, 0.22, rn, sk, baseSeed + 55);
    } else if (idx === 6) {
      for (let i = 0; i < p.length; i++) {
        const st = p.steps[i];
        if (i < Math.floor(p.length / 2) && i % 4 !== 0 && i % 4 !== 3 && rng() < 0.55) {
          st.gate = "rest"; st.accent = false; st.slide = false;
        } else if (i >= p.length - 4) {
          st.gate = "note";
          st.pitch = clampPitch(baseRoot + scaleIv[(i - (p.length - 4)) % scaleIv.length] + (i >= p.length - 2 ? 12 : 0));
          st.accent = true;
          st.slide = i < p.length - 1;
        }
      }
    } else if (idx === 7) {
      for (let i = 0; i < p.length; i++) {
        const st = p.steps[i];
        if (st.gate === "rest" && !(preset.kick_avoid && i % 4 === 0) && rng() < 0.55) {
          st.gate = "note";
          st.pitch = clampPitch(baseRoot + scaleIv[Math.floor(rng() * scaleIv.length)]);
        }
        if (i >= p.length - 4 && st.gate === "note") {
          st.accent = true;
          st.slide = i < p.length - 1;
          if (i === p.length - 1 && baseRoot + 12 <= MAX_PITCH) st.pitch = clampPitch(baseRoot + 12);
        }
      }
    }

    p.name = `${preset.name.slice(0, 14)} ${rn} · ${label}`;
    p.genre = preset.key;
    return sanitizePattern(p, group, secOff + idx);
  });
}

// ---------------- Pattern Transforms ----------------

export function shiftPattern(pat, delta) {
  const p = JSON.parse(JSON.stringify(pat));
  const n = p.length;
  if (n <= 1) return sanitizePattern(p);
  const d = ((delta % n) + n) % n;
  const active = p.steps.slice(0, n);
  p.steps = [...(d ? [...active.slice(-d), ...active.slice(0, -d)] : active), ...p.steps.slice(n)];
  return sanitizePattern(p);
}

export function rotateLane(pat, lane, delta) {
  const p = JSON.parse(JSON.stringify(pat));
  const n = p.length;
  if (n <= 1 || !["pitch", "gate", "accent", "slide"].includes(lane)) return sanitizePattern(p);
  const d = ((delta % n) + n) % n;
  const vals = p.steps.slice(0, n).map((s) => s[lane]);
  const rot = d ? [...vals.slice(-d), ...vals.slice(0, -d)] : vals;
  for (let i = 0; i < n; i++) {
    if (!p.steps[i].locked) p.steps[i][lane] = rot[i];
  }
  return sanitizePattern(p);
}

export function polyrhythmUnroll(pat, pitchCycle = 5, rhythmCycle = 4) {
  const p = JSON.parse(JSON.stringify(pat));
  const pc = Math.max(2, Math.min(15, pitchCycle));
  const rc = Math.max(2, Math.min(15, rhythmCycle));
  const srcP = pat.steps.slice(0, pc).map((s) => s.pitch);
  const srcG = pat.steps.slice(0, rc).map((s) => s.gate);
  const srcA = pat.steps.slice(0, rc).map((s) => s.accent);
  const srcS = pat.steps.slice(0, rc).map((s) => s.slide);
  p.length = 16;
  let cur = 0;
  for (let i = 0; i < 16; i++) {
    if (p.steps[i].locked) continue;
    const gate = srcG[i % rc];
    p.steps[i].gate = gate;
    p.steps[i].accent = gate === "note" ? srcA[i % rc] : false;
    p.steps[i].slide = gate !== "rest" ? srcS[i % rc] : false;
    if (gate === "note") {
      p.steps[i].pitch = srcP[cur % pc];
      cur++;
    } else if (gate === "tie" && i > 0) {
      p.steps[i].pitch = p.steps[i - 1].pitch;
    }
  }
  return sanitizePattern(p);
}

export function reversePattern(pat) {
  const p = JSON.parse(JSON.stringify(pat));
  const n = p.length;
  p.steps = [...p.steps.slice(0, n).reverse(), ...p.steps.slice(n)];
  return sanitizePattern(p);
}

export function transposePattern(pat, semitones) {
  const p = JSON.parse(JSON.stringify(pat));
  for (let i = 0; i < p.length; i++) {
    if (!p.steps[i].locked) p.steps[i].pitch = clampPitch(p.steps[i].pitch + semitones);
  }
  return sanitizePattern(p);
}

export function invertPatternPitch(pat) {
  const p = JSON.parse(JSON.stringify(pat));
  const pitches = p.steps.slice(0, p.length).filter((s) => s.gate !== "rest").map((s) => s.pitch);
  if (!pitches.length) return sanitizePattern(p);
  const lo = Math.min(...pitches);
  const hi = Math.max(...pitches);
  for (let i = 0; i < p.length; i++) {
    if (!p.steps[i].locked && p.steps[i].gate !== "rest") {
      p.steps[i].pitch = clampPitch(lo + hi - p.steps[i].pitch);
    }
  }
  return sanitizePattern(p);
}

export function quantizePatternToScale(pat, rootNote, scaleKey) {
  const p = JSON.parse(JSON.stringify(pat));
  const ivs = (SCALES[scaleKey] || SCALES.pentatonic_minor).intervals;
  const rpc = Math.max(0, NOTE_NAMES.indexOf(String(rootNote || "C").toUpperCase()));
  const valid = [];
  for (let m = MIN_PITCH; m <= MAX_PITCH; m++) {
    if (ivs.includes((((m - rpc) % 12) + 12) % 12)) valid.push(m);
  }
  for (let i = 0; i < p.length; i++) {
    if (!p.steps[i].locked && p.steps[i].gate !== "rest") {
      const cur = p.steps[i].pitch;
      p.steps[i].pitch = valid.reduce((best, v) => (Math.abs(v - cur) < Math.abs(best - cur) ? v : best), valid[0]);
    }
  }
  return sanitizePattern(p);
}

export function mutatePattern(pat, amount = 0.25, rootNote = "C", scaleKey = "pentatonic_minor", seed = null) {
  const p = JSON.parse(JSON.stringify(pat));
  const rng = makeRng(seed);
  const ivs = (SCALES[scaleKey] || SCALES.pentatonic_minor).intervals;
  const rpc = Math.max(0, NOTE_NAMES.indexOf(String(rootNote || "C").toUpperCase()));
  const valid = [];
  for (let m = MIN_PITCH; m <= MAX_PITCH; m++) {
    if (ivs.includes((((m - rpc) % 12) + 12) % 12)) valid.push(m);
  }
  for (let i = 0; i < p.length; i++) {
    const st = p.steps[i];
    if (st.locked) continue;
    if (rng() < amount * 0.75 && valid.length) {
      if (rng() < 0.35) st.pitch = clampPitch(st.pitch + (rng() < 0.5 ? -12 : 12));
      else {
        const near = valid.filter((v) => Math.abs(v - st.pitch) <= 7);
        const pool = near.length ? near : valid;
        st.pitch = pool[Math.floor(rng() * pool.length)];
      }
    }
    if (rng() < amount * 0.45) st.accent = st.gate === "note" ? !st.accent : false;
    if (rng() < amount * 0.45) st.slide = st.gate !== "rest" ? !st.slide : false;
    if (rng() < amount * 0.25) st.gate = ["note", "rest", "note", "tie"][Math.floor(rng() * 4)];
  }
  return sanitizePattern(p);
}

export function randomizeLane(pat, lane, rootNote = "C", scaleKey = "pentatonic_minor", seed = null) {
  const p = JSON.parse(JSON.stringify(pat));
  const rng = makeRng(seed);
  const ivs = (SCALES[scaleKey] || SCALES.pentatonic_minor).intervals;
  const rpc = Math.max(0, NOTE_NAMES.indexOf(String(rootNote || "C").toUpperCase()));
  for (let i = 0; i < p.length; i++) {
    const st = p.steps[i];
    if (st.locked) continue;
    if (lane === "pitch") {
      const iv = rng() < 0.45 ? 0 : ivs[Math.floor(rng() * ivs.length)];
      const oct = Math.floor((st.pitch - MIN_PITCH) / 12) * 12;
      st.pitch = clampPitch(MIN_PITCH + oct + ((rpc + iv) % 12));
    } else if (lane === "octave") {
      const oct = [1, 1, 2, 2, 3][Math.floor(rng() * 5)];
      st.pitch = clampPitch(oct * 12 + (st.pitch % 12));
    } else if (lane === "accent") {
      st.accent = st.gate === "note" && rng() < 0.32;
    } else if (lane === "slide") {
      st.slide = st.gate !== "rest" && rng() < 0.3;
    } else if (lane === "gate") {
      const r = rng();
      st.gate = r < 0.65 ? "note" : r < 0.8 && i > 0 ? "tie" : "rest";
      if (st.gate === "rest") { st.accent = false; st.slide = false; }
      if (st.pitch < MIN_PITCH) st.pitch = DEFAULT_PITCH;
    }
  }
  return sanitizePattern(p);
}
