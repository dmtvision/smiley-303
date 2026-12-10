"""Researched Acid / TB-303 Sequence Generator & Pattern Transform Engine.

Designed around authentic 303 musical idioms:
- Rhythm-first architecture with genre-specific pocket templates & Euclidean seeding
- Constrained 3-5 note motif pools derived from 14 curated electronic/modal scales
- Root-note anchoring (40-70% depending on genre) with octave-jump hooks
- 303 Accent Capacitor choreography (syncopated pockets & charged consecutive pairs)
- Idiom-accurate Slide micro-motifs (Octave Whip, Liquid Dive, Same-Pitch Legato)
- Coherent 8-Variation Performance Arc (A1 Intro -> A8 Full Climax) from one seed
- Independent lane rotation (pitch / gate / accent / slide) & Polyrhythm Unroll
"""

from __future__ import annotations

import random
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .models import (
    MAX_PITCH,
    MIN_PITCH,
    NOTE_NAMES,
    AnalogPatch,
    Pattern,
    Step,
    clamp_pitch,
)

# ---------------------------------------------------------------------------
# Curated Scales (intervals in semitones from root)
# ---------------------------------------------------------------------------

SCALES: Dict[str, Dict[str, Any]] = {
    "pentatonic_minor": {
        "name": "Minor Pentatonic",
        "intervals": [0, 3, 5, 7, 10],
        "vibe": "Raw classic 303 acid",
    },
    "acid_blues": {
        "name": "Acid Blues",
        "intervals": [0, 3, 5, 6, 7, 10],
        "vibe": "Funky Chicago / Electro bite",
    },
    "phrygian": {
        "name": "Phrygian",
        "intervals": [0, 1, 3, 5, 7, 8, 10],
        "vibe": "Dark Techno / Psytrance tension",
    },
    "phrygian_dominant": {
        "name": "Phrygian Dominant",
        "intervals": [0, 1, 4, 5, 7, 8, 10],
        "vibe": "Goa / Psychedelic Eastern",
    },
    "natural_minor": {
        "name": "Natural Minor (Aeolian)",
        "intervals": [0, 2, 3, 5, 7, 8, 10],
        "vibe": "Deep / Acid Trance / EBM",
    },
    "harmonic_minor": {
        "name": "Harmonic Minor",
        "intervals": [0, 2, 3, 5, 7, 8, 11],
        "vibe": "Dramatic Goa / Trance",
    },
    "dorian": {
        "name": "Dorian",
        "intervals": [0, 2, 3, 5, 7, 9, 10],
        "vibe": "Hypnotic House / Dub / Minimal",
    },
    "locrian": {
        "name": "Locrian",
        "intervals": [0, 1, 3, 5, 6, 8, 10],
        "vibe": "Industrial / Hard Techno dread",
    },
    "chromatic_tension": {
        "name": "Chromatic Tension",
        "intervals": [0, 1, 2, 3, 6, 7, 10, 11],
        "vibe": "Relentless Schranz / Rave dissonance",
    },
    "hirajoshi": {
        "name": "Hirajoshi (Japanese)",
        "intervals": [0, 2, 3, 7, 8],
        "vibe": "Hypnotic Deep / Minimal",
    },
    "whole_tone": {
        "name": "Whole Tone",
        "intervals": [0, 2, 4, 6, 8, 10],
        "vibe": "Dreamy / Alien psychedelic",
    },
    "mixolydian": {
        "name": "Mixolydian",
        "intervals": [0, 2, 4, 5, 7, 9, 10],
        "vibe": "Driving 90s Rave / Funk",
    },
    "raga_bhairav": {
        "name": "Raga Bhairav",
        "intervals": [0, 1, 4, 5, 7, 8, 11],
        "vibe": "Mystical Goa / Forest",
    },
    "gnawa_guembri": {
        "name": "Gnawa Guembri",
        "intervals": [0, 3, 5, 7, 10],
        "vibe": "Trance-ritual polyrhythmic",
    },
}


# ---------------------------------------------------------------------------
# 12 Researched Electronic / Acid Genre Presets
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class GenrePreset:
    key: str
    name: str
    era: str
    description: str
    bpm: int
    default_scale: str
    default_root: str
    base_octave: int                  # 1 (C1) or 2 (C2)
    step_weights: Tuple[float, ...]   # 16 weights (0.0..1.0) for sounding note
    accent_weights: Tuple[float, ...] # 16 weights (0.0..1.0) for accent pockets
    density: float                    # 0.0..1.0
    root_anchor: float                # probability of landing on root
    accent_density: float             # 0.0..1.0
    accent_pair_bias: float           # probability of charging 303 accent cap on adjacent step
    slide_density: float              # 0.0..1.0
    tie_density: float                # 0.0..1.0
    octave_jump: float                # 0.0..1.0
    motif_size: Tuple[int, int]       # (min, max) unique pitch classes
    polymetric_lengths: Tuple[int, ...] = (16,)
    triplet_chance: float = 0.0
    kick_avoid: bool = False          # True for Psytrance rolling K-b-b-b
    octave_whip_bias: float = 0.35    # Root -> Slide -> +12 Accent
    liquid_dive_bias: float = 0.25    # +12 -> Slide -> Root/b7
    patch_defaults: Dict[str, Any] = field(default_factory=dict)


GENRES: Dict[str, GenrePreset] = {
    "acid_house": GenrePreset(
        key="acid_house",
        name="Acid House",
        era="87 Chicago",
        description="Bouncy Phuture-style syncopation with spacious rests, off-beat accents, and wide octave slides.",
        bpm=122,
        default_scale="pentatonic_minor",
        default_root="A",
        base_octave=1,
        step_weights=(0.70, 0.35, 0.78, 0.82, 0.50, 0.40, 0.80, 0.65, 0.68, 0.35, 0.85, 0.72, 0.45, 0.62, 0.82, 0.55),
        accent_weights=(0.15, 0.25, 0.45, 0.85, 0.20, 0.30, 0.75, 0.40, 0.20, 0.35, 0.85, 0.55, 0.25, 0.65, 0.75, 0.35),
        density=0.64,
        root_anchor=0.48,
        accent_density=0.34,
        accent_pair_bias=0.30,
        slide_density=0.36,
        tie_density=0.14,
        octave_jump=0.38,
        motif_size=(3, 5),
        octave_whip_bias=0.45,
        liquid_dive_bias=0.30,
        patch_defaults={
            "waveform": "saw", "cutoff": 38, "resonance": 76, "env_mod": 66,
            "decay": 48, "accent": 78, "overdrive": 25, "muffler": "off",
        },
    ),
    "acid_techno": GenrePreset(
        key="acid_techno",
        name="Acid Techno",
        era="90s London",
        description="Relentless 16th-note Phrygian drive with 3-3-3-3-4 tresillo accent pressure and screaming peaks.",
        bpm=138,
        default_scale="phrygian",
        default_root="F",
        base_octave=1,
        step_weights=(0.95, 0.88, 0.90, 0.96, 0.88, 0.90, 0.96, 0.88, 0.92, 0.96, 0.88, 0.90, 0.96, 0.88, 0.92, 0.90),
        # 3-3-3-3-4 tresillo accent overlay (steps 0, 3, 6, 9, 12 + turnarounds)
        accent_weights=(0.82, 0.20, 0.25, 0.90, 0.35, 0.20, 0.90, 0.30, 0.25, 0.88, 0.45, 0.25, 0.85, 0.35, 0.75, 0.40),
        density=0.92,
        root_anchor=0.52,
        accent_density=0.40,
        accent_pair_bias=0.45,
        slide_density=0.34,
        tie_density=0.06,
        octave_jump=0.32,
        motif_size=(3, 4),
        octave_whip_bias=0.42,
        liquid_dive_bias=0.25,
        patch_defaults={
            "waveform": "saw", "cutoff": 44, "resonance": 84, "env_mod": 74,
            "decay": 36, "accent": 88, "distortion_on": True, "distortion_drive": 55,
            "overdrive": 62, "muffler": "soft", "accent_sweep": "high",
        },
    ),
    "deep_techno": GenrePreset(
        key="deep_techno",
        name="Deep / Hypnotic Techno",
        era="Berlin",
        description="Polymetric odd-length loops (5-13 steps) phasing against 4/4 with dark hypnotic repetition.",
        bpm=128,
        default_scale="dorian",
        default_root="D",
        base_octave=1,
        step_weights=(0.85, 0.45, 0.75, 0.60, 0.55, 0.70, 0.82, 0.45, 0.72, 0.50, 0.78, 0.55, 0.65, 0.50, 0.75, 0.45),
        accent_weights=(0.45, 0.20, 0.55, 0.65, 0.20, 0.45, 0.70, 0.25, 0.40, 0.30, 0.75, 0.30, 0.40, 0.35, 0.60, 0.25),
        density=0.68,
        root_anchor=0.60,
        accent_density=0.25,
        accent_pair_bias=0.20,
        slide_density=0.28,
        tie_density=0.18,
        octave_jump=0.18,
        motif_size=(2, 4),
        polymetric_lengths=(7, 9, 11, 12, 13, 15, 16),
        patch_defaults={
            "waveform": "square", "cutoff": 28, "resonance": 60, "env_mod": 48,
            "decay": 52, "accent": 62, "sub_osc_on": True, "sub_osc_level": 55,
            "overdrive": 20, "soft_attack": 22,
        },
    ),
    "psytrance_rolling": GenrePreset(
        key="psytrance_rolling",
        name="Psytrance (Rolling)",
        era="Modern Psy",
        description="Classic K-b-b-b kick pocket (rest on 1, 5, 9, 13) with tight root rolls and sudden b2/+12 squelches.",
        bpm=140,
        default_scale="phrygian",
        default_root="F",
        base_octave=1,
        step_weights=(0.0, 0.98, 0.98, 0.98, 0.0, 0.98, 0.98, 0.98, 0.0, 0.98, 0.98, 0.98, 0.0, 0.98, 0.98, 0.98),
        accent_weights=(0.0, 0.20, 0.35, 0.78, 0.0, 0.20, 0.45, 0.75, 0.0, 0.25, 0.40, 0.80, 0.0, 0.30, 0.55, 0.85),
        density=0.75,
        root_anchor=0.72,
        accent_density=0.28,
        accent_pair_bias=0.25,
        slide_density=0.20,
        tie_density=0.0,
        octave_jump=0.24,
        motif_size=(2, 4),
        kick_avoid=True,
        octave_whip_bias=0.40,
        liquid_dive_bias=0.20,
        patch_defaults={
            "waveform": "saw", "cutoff": 35, "resonance": 74, "env_mod": 82,
            "decay": 24, "accent": 85, "overdrive": 42, "sweep_speed": "fast",
        },
    ),
    "psytrance_goa": GenrePreset(
        key="psytrance_goa",
        name="Goa / Forest Acid",
        era="90s Goa",
        description="Serpentine Phrygian Dominant 16ths & triplets with hypnotic Eastern glides and liquid filter sweeps.",
        bpm=142,
        default_scale="phrygian_dominant",
        default_root="E",
        base_octave=2,
        step_weights=(0.95, 0.90, 0.94, 0.92, 0.90, 0.94, 0.92, 0.90, 0.95, 0.92, 0.94, 0.92, 0.90, 0.94, 0.95, 0.92),
        accent_weights=(0.55, 0.30, 0.70, 0.45, 0.35, 0.75, 0.50, 0.40, 0.60, 0.35, 0.78, 0.50, 0.40, 0.75, 0.65, 0.55),
        density=0.94,
        root_anchor=0.40,
        accent_density=0.38,
        accent_pair_bias=0.35,
        slide_density=0.46,
        tie_density=0.05,
        octave_jump=0.34,
        motif_size=(4, 6),
        polymetric_lengths=(12, 16),
        triplet_chance=0.35,
        patch_defaults={
            "waveform": "saw", "cutoff": 48, "resonance": 86, "env_mod": 78,
            "decay": 32, "accent": 86, "filter_fm": 28, "overdrive": 45,
        },
    ),
    "electro": GenrePreset(
        key="electro",
        name="Detroit Electro",
        era="Drexciya",
        description="Broken electro-funk rhythm (1, 4, 7, 11, 14), snappy un-tied 16ths, and aquatic downward dives.",
        bpm=130,
        default_scale="acid_blues",
        default_root="C",
        base_octave=1,
        step_weights=(0.95, 0.20, 0.45, 0.90, 0.25, 0.35, 0.88, 0.40, 0.45, 0.25, 0.92, 0.50, 0.35, 0.85, 0.60, 0.45),
        accent_weights=(0.75, 0.15, 0.30, 0.85, 0.15, 0.25, 0.80, 0.35, 0.25, 0.20, 0.88, 0.40, 0.20, 0.82, 0.50, 0.35),
        density=0.58,
        root_anchor=0.46,
        accent_density=0.36,
        accent_pair_bias=0.22,
        slide_density=0.26,
        tie_density=0.08,
        octave_jump=0.42,
        motif_size=(3, 5),
        octave_whip_bias=0.25,
        liquid_dive_bias=0.55,
        patch_defaults={
            "waveform": "square", "cutoff": 46, "resonance": 70, "env_mod": 72,
            "decay": 30, "accent": 76, "sub_osc_on": True, "sub_osc_level": 40,
        },
    ),
    "hard_techno": GenrePreset(
        key="hard_techno",
        name="Hard Techno / Schranz",
        era="Industrial",
        description="Punishing high-BPM industrial assault with stacked double-accents and brutal low-end tension.",
        bpm=146,
        default_scale="locrian",
        default_root="F#",
        base_octave=1,
        step_weights=(0.96, 0.92, 0.94, 0.96, 0.92, 0.90, 0.95, 0.94, 0.96, 0.92, 0.95, 0.90, 0.94, 0.96, 0.94, 0.92),
        accent_weights=(0.85, 0.55, 0.35, 0.90, 0.65, 0.30, 0.88, 0.50, 0.40, 0.85, 0.70, 0.35, 0.88, 0.65, 0.82, 0.60),
        density=0.95,
        root_anchor=0.58,
        accent_density=0.48,
        accent_pair_bias=0.62,
        slide_density=0.30,
        tie_density=0.04,
        octave_jump=0.28,
        motif_size=(2, 4),
        patch_defaults={
            "waveform": "saw", "cutoff": 52, "resonance": 90, "env_mod": 85,
            "decay": 28, "accent": 96, "distortion_on": True, "distortion_drive": 85,
            "overdrive": 88, "muffler": "hard", "accent_sweep": "high",
        },
    ),
    "minimal": GenrePreset(
        key="minimal",
        name="Minimal / Microhouse",
        era="00s Cologne",
        description="Ultra-sparse off-beat micro-pockets with crisp decay, subtle ties, and plenty of air.",
        bpm=125,
        default_scale="hirajoshi",
        default_root="G",
        base_octave=1,
        step_weights=(0.45, 0.25, 0.65, 0.40, 0.20, 0.35, 0.60, 0.30, 0.35, 0.25, 0.70, 0.35, 0.20, 0.45, 0.55, 0.25),
        accent_weights=(0.25, 0.20, 0.65, 0.45, 0.15, 0.25, 0.60, 0.30, 0.20, 0.25, 0.70, 0.40, 0.15, 0.50, 0.55, 0.25),
        density=0.38,
        root_anchor=0.55,
        accent_density=0.24,
        accent_pair_bias=0.15,
        slide_density=0.22,
        tie_density=0.16,
        octave_jump=0.25,
        motif_size=(2, 4),
        patch_defaults={
            "waveform": "square", "cutoff": 30, "resonance": 54, "env_mod": 52,
            "decay": 26, "accent": 58, "overdrive": 10,
        },
    ),
    "acid_trance": GenrePreset(
        key="acid_trance",
        name="Acid Trance",
        era="90s Frankfurt",
        description="Hardfloor-inspired euphoric octave arpeggios, call-and-response phrases, and soaring resonant crests.",
        bpm=138,
        default_scale="natural_minor",
        default_root="A",
        base_octave=1,
        step_weights=(0.92, 0.80, 0.88, 0.85, 0.78, 0.82, 0.90, 0.84, 0.92, 0.80, 0.88, 0.85, 0.82, 0.86, 0.92, 0.88),
        accent_weights=(0.55, 0.25, 0.75, 0.50, 0.30, 0.45, 0.85, 0.40, 0.55, 0.25, 0.80, 0.55, 0.35, 0.55, 0.88, 0.45),
        density=0.86,
        root_anchor=0.42,
        accent_density=0.36,
        accent_pair_bias=0.35,
        slide_density=0.42,
        tie_density=0.08,
        octave_jump=0.48,
        motif_size=(4, 5),
        octave_whip_bias=0.52,
        liquid_dive_bias=0.35,
        patch_defaults={
            "waveform": "saw", "cutoff": 50, "resonance": 82, "env_mod": 76,
            "decay": 46, "accent": 82, "overdrive": 38, "accent_sweep": "high",
        },
    ),
    "rave_breakbeat": GenrePreset(
        key="rave_breakbeat",
        name="Rave / Breakbeat Acid",
        era="92 UK Rave",
        description="Syncopated breakbeat pockets, gnarly blue-note bends, sustained ties, and raw warehouse energy.",
        bpm=134,
        default_scale="acid_blues",
        default_root="E",
        base_octave=1,
        step_weights=(0.92, 0.35, 0.75, 0.85, 0.40, 0.55, 0.88, 0.60, 0.50, 0.45, 0.90, 0.72, 0.55, 0.78, 0.85, 0.65),
        accent_weights=(0.65, 0.20, 0.55, 0.88, 0.25, 0.35, 0.82, 0.50, 0.30, 0.35, 0.86, 0.65, 0.35, 0.75, 0.80, 0.45),
        density=0.72,
        root_anchor=0.46,
        accent_density=0.38,
        accent_pair_bias=0.38,
        slide_density=0.38,
        tie_density=0.18,
        octave_jump=0.40,
        motif_size=(3, 5),
        patch_defaults={
            "waveform": "saw", "cutoff": 45, "resonance": 80, "env_mod": 72,
            "decay": 44, "accent": 84, "distortion_on": True, "distortion_drive": 60,
            "overdrive": 58,
        },
    ),
    "dub_techno": GenrePreset(
        key="dub_techno",
        name="Dub Techno",
        era="Basic Channel",
        description="Spacious, meditative bass pulses with long tied sustains and deep sub-heavy filter breathing.",
        bpm=120,
        default_scale="dorian",
        default_root="C",
        base_octave=1,
        step_weights=(0.82, 0.20, 0.35, 0.72, 0.25, 0.25, 0.68, 0.35, 0.45, 0.20, 0.75, 0.30, 0.35, 0.30, 0.60, 0.25),
        accent_weights=(0.40, 0.15, 0.35, 0.72, 0.15, 0.20, 0.65, 0.25, 0.30, 0.15, 0.75, 0.25, 0.25, 0.25, 0.55, 0.20),
        density=0.46,
        root_anchor=0.64,
        accent_density=0.22,
        accent_pair_bias=0.12,
        slide_density=0.34,
        tie_density=0.34,
        octave_jump=0.14,
        motif_size=(2, 3),
        polymetric_lengths=(12, 16),
        patch_defaults={
            "waveform": "square", "cutoff": 22, "resonance": 52, "env_mod": 40,
            "decay": 64, "accent": 55, "sub_osc_on": True, "sub_osc_level": 68,
            "soft_attack": 35, "sweep_speed": "slow",
        },
    ),
    "ebm_industrial": GenrePreset(
        key="ebm_industrial",
        name="EBM / Industrial",
        era="80s Belgium",
        description="Relentless mechanical octave-pumping 16th basslines with rigid militant accents.",
        bpm=126,
        default_scale="natural_minor",
        default_root="D",
        base_octave=1,
        step_weights=(0.98, 0.75, 0.96, 0.80, 0.96, 0.72, 0.96, 0.78, 0.98, 0.75, 0.96, 0.80, 0.96, 0.75, 0.96, 0.85),
        accent_weights=(0.85, 0.15, 0.75, 0.25, 0.85, 0.15, 0.75, 0.25, 0.85, 0.15, 0.75, 0.30, 0.85, 0.20, 0.80, 0.45),
        density=0.88,
        root_anchor=0.62,
        accent_density=0.42,
        accent_pair_bias=0.28,
        slide_density=0.16,
        tie_density=0.05,
        octave_jump=0.52,
        motif_size=(2, 4),
        patch_defaults={
            "waveform": "square", "cutoff": 40, "resonance": 68, "env_mod": 68,
            "decay": 28, "accent": 82, "distortion_on": True, "distortion_drive": 48,
            "overdrive": 52,
        },
    ),
}


def list_genres() -> List[Dict[str, Any]]:
    return [
        {
            "key": g.key,
            "name": g.name,
            "era": g.era,
            "description": g.description,
            "bpm": g.bpm,
            "default_scale": g.default_scale,
            "default_root": g.default_root,
            "density": g.density,
            "accent_density": g.accent_density,
            "slide_density": g.slide_density,
            "octave_jump": g.octave_jump,
            "root_anchor": g.root_anchor,
            "polymetric_lengths": list(g.polymetric_lengths),
        }
        for g in GENRES.values()
    ]


def list_scales() -> List[Dict[str, Any]]:
    return [
        {"key": k, "name": v["name"], "intervals": v["intervals"], "vibe": v["vibe"]}
        for k, v in SCALES.items()
    ]


# ---------------------------------------------------------------------------
# Euclidean Rhythm Helper (Bjorklund algorithm)
# ---------------------------------------------------------------------------

def euclidean_rhythm(steps: int, pulses: int, rotation: int = 0) -> List[bool]:
    """Generate a maximally even Euclidean rhythm of length `steps` with `pulses` hits."""
    steps = max(1, min(16, int(steps)))
    pulses = max(0, min(steps, int(pulses)))
    if pulses == 0:
        return [False] * steps
    if pulses == steps:
        return [True] * steps

    pattern: List[bool] = []
    bucket = 0
    for _ in range(steps):
        bucket += pulses
        if bucket >= steps:
            bucket -= steps
            pattern.append(True)
        else:
            pattern.append(False)
    if rotation:
        rot = rotation % steps
        pattern = pattern[-rot:] + pattern[:-rot]
    return pattern


# ---------------------------------------------------------------------------
# Core Generator
# ---------------------------------------------------------------------------

def _root_pitch(root_note: str, base_octave: int = 1) -> int:
    rn = root_note.strip().upper()
    idx = NOTE_NAMES.index(rn) if rn in NOTE_NAMES else 0
    return clamp_pitch(base_octave * 12 + idx)


def _pick_motif_intervals(
    scale_intervals: Sequence[int],
    min_size: int,
    max_size: int,
    rng: random.Random,
    chaos: float,
) -> List[int]:
    """Choose a tight 303 motif pool (always anchored on 0 = root) from the scale."""
    pool = [iv for iv in scale_intervals if iv != 0]
    if not pool:
        return [0]
    lo = max(1, min_size - 1)
    hi = min(len(pool), max(lo, max_size - 1 + (1 if chaos > 0.65 else 0)))
    k = rng.randint(lo, hi)
    # Prefer musically magnetic 303 acid intervals (b2, b3, 4, 5, b7)
    magnetic = {1: 1.5, 3: 1.4, 5: 1.2, 6: 1.2, 7: 1.4, 10: 1.5}
    weighted = sorted(pool, key=lambda iv: rng.random() * magnetic.get(iv, 1.0), reverse=True)
    return sorted([0] + weighted[:k])


def generate_pattern(
    genre_key: str = "acid_house",
    root_note: Optional[str] = None,
    scale_key: Optional[str] = None,
    chaos: float = 0.35,
    density: Optional[float] = None,
    accent_density: Optional[float] = None,
    slide_density: Optional[float] = None,
    octave_jump: Optional[float] = None,
    root_anchor: Optional[float] = None,
    length: Optional[int] = None,
    triplet: Optional[bool] = None,
    euclidean_hits: Optional[int] = None,
    seed: Optional[int] = None,
    existing: Optional[Pattern] = None,
    group: int = 0,
    pattern_idx: int = 0,
) -> Pattern:
    """Generate an idiom-accurate TD-3 / TD-3-MO pattern while honoring locked steps."""
    preset = GENRES.get(genre_key, GENRES["acid_house"])
    rng = random.Random(seed)
    chaos = max(0.0, min(1.0, float(chaos)))

    rn = (root_note or preset.default_root).strip().upper()
    if rn not in NOTE_NAMES:
        rn = preset.default_root
    sk = scale_key if (scale_key in SCALES) else preset.default_scale
    scale_intervals = SCALES[sk]["intervals"]

    # Determine pattern length & triplet
    if length is not None:
        pat_len = max(1, min(16, int(length)))
    elif len(preset.polymetric_lengths) > 1 and rng.random() < (0.45 + chaos * 0.4):
        pat_len = rng.choice(preset.polymetric_lengths)
    else:
        pat_len = 16

    is_triplet = bool(triplet) if triplet is not None else (
        preset.triplet_chance > 0 and rng.random() < preset.triplet_chance
    )
    if is_triplet and length is None and pat_len == 16:
        pat_len = 12  # 4 beats of 3 triplets = 12 steps

    # Effective control values
    eff_density = max(0.15, min(1.0, density if density is not None else preset.density))
    eff_accent = max(0.0, min(0.85, accent_density if accent_density is not None else preset.accent_density))
    eff_slide = max(0.0, min(0.80, slide_density if slide_density is not None else preset.slide_density))
    eff_oct = max(0.0, min(0.85, octave_jump if octave_jump is not None else preset.octave_jump))
    eff_root = max(0.15, min(0.90, root_anchor if root_anchor is not None else preset.root_anchor))

    base_root = _root_pitch(rn, preset.base_octave)
    motif = _pick_motif_intervals(scale_intervals, preset.motif_size[0], preset.motif_size[1], rng, chaos)
    hook_intervals = [iv for iv in motif if iv != 0] or [0]

    # Optional Euclidean rhythm mask
    euclid_mask: Optional[List[bool]] = None
    if euclidean_hits is not None and euclidean_hits > 0:
        euclid_mask = euclidean_rhythm(pat_len, euclidean_hits, rotation=rng.randint(0, pat_len - 1))

    # Build a 4- or 8-step core phrase that repeats with controlled mutation (call & response!)
    phrase_len = 4 if (chaos < 0.35 and pat_len >= 8) else (8 if pat_len >= 12 else pat_len)
    phrase_pitches: List[int] = []
    for i in range(phrase_len):
        if rng.random() < eff_root:
            iv = 0
        else:
            iv = rng.choice(hook_intervals)
        oct_shift = 0
        if rng.random() < eff_oct:
            oct_shift = 12 if (base_root + iv + 12 <= MAX_PITCH) else 0
            if chaos > 0.65 and rng.random() < 0.25 and base_root + iv + 24 <= MAX_PITCH:
                oct_shift = 24
        elif preset.base_octave >= 2 and rng.random() < 0.22 and base_root + iv - 12 >= MIN_PITCH:
            oct_shift = -12
        phrase_pitches.append(clamp_pitch(base_root + iv + oct_shift))

    steps: List[Step] = []
    prev_accent = False
    prev_gate = "rest"

    for i in range(16):
        # Preserve locked steps from existing pattern
        if existing is not None and i < len(existing.steps) and existing.steps[i].locked:
            st = existing.steps[i]
            steps.append(Step(pitch=st.pitch, gate=st.gate, accent=st.accent, slide=st.slide, locked=True))
            prev_accent = st.accent
            prev_gate = st.gate
            continue

        if i >= pat_len:
            steps.append(Step(pitch=base_root, gate="rest"))
            continue

        # 1. Rhythm / Gate decision
        if preset.kick_avoid and (i % 4 == 0):
            gate = "rest"
        elif euclid_mask is not None:
            gate = "note" if euclid_mask[i] else "rest"
        else:
            w = preset.step_weights[i % 16]
            prob = w * (0.45 + 0.75 * eff_density)
            if rng.random() < prob:
                # Possible tie from previous sounding step (never on step 0 or after rest)
                if i > 0 and prev_gate != "rest" and rng.random() < preset.tie_density * (0.7 + chaos * 0.6):
                    gate = "tie"
                else:
                    gate = "note"
            else:
                gate = "rest"

        # 2. Pitch decision (phrase call-and-response + controlled turnaround mutation)
        if gate == "tie" and i > 0:
            pitch = steps[i - 1].pitch
        elif gate == "note":
            base_p = phrase_pitches[i % phrase_len]
            # Second half / turnaround variation
            is_turnaround = i >= pat_len - 2
            mutate_prob = (0.18 + chaos * 0.55) + (0.25 if is_turnaround else 0.0)
            if i >= phrase_len and rng.random() < mutate_prob:
                iv = 0 if rng.random() < (eff_root * 0.85) else rng.choice(hook_intervals)
                oct_shift = 12 if (rng.random() < eff_oct and base_root + iv + 12 <= MAX_PITCH) else 0
                pitch = clamp_pitch(base_root + iv + oct_shift)
            else:
                pitch = base_p

            # EBM mechanical octave bounce on alternating 16ths/8ths
            if preset.key == "ebm_industrial" and (i % 2 == 1) and rng.random() < 0.55:
                pitch = clamp_pitch(base_root + (12 if base_root + 12 <= MAX_PITCH else 0))
        else:
            pitch = base_root

        # 3. Accent choreography (syncopated pockets + 303 capacitor pairing)
        accent = False
        if gate == "note":
            aw = preset.accent_weights[i % 16]
            acc_prob = aw * (0.35 + 1.15 * eff_accent)
            if prev_accent and rng.random() < preset.accent_pair_bias * eff_accent:
                acc_prob = max(acc_prob, 0.65)
            accent = rng.random() < min(0.92, acc_prob)

        steps.append(Step(pitch=pitch, gate=gate, accent=accent, slide=False, locked=False))
        prev_accent = accent
        prev_gate = gate

    # Ensure pattern isn't completely silent
    if all(s.gate == "rest" for s in steps[:pat_len]):
        steps[0] = Step(pitch=base_root, gate="note", accent=True)
        if pat_len > 2:
            steps[2] = Step(pitch=clamp_pitch(base_root + 12), gate="note", accent=False)

    # 4. Second Pass: Idiom-Accurate Slide Micro-Motifs (never slide into Rest!)
    for i in range(pat_len):
        st = steps[i]
        if st.locked or st.gate == "rest":
            continue
        nxt = steps[(i + 1) % pat_len]
        if nxt.gate == "rest":
            st.slide = False
            continue

        # Check for natural interval glide
        interval = nxt.pitch - st.pitch
        base_prob = eff_slide * 0.85
        if abs(interval) >= 7:
            base_prob *= 1.35  # Slides across big intervals sound unmistakably 303
        elif interval == 0:
            # Same-pitch slide acts as sustained legato glide (great for Dub/Goa/Acid)
            base_prob *= 0.45

        if rng.random() < min(0.88, base_prob):
            st.slide = True
            # Apply iconic 303 micro-motifs when next step isn't locked
            if not nxt.locked and nxt.gate == "note":
                roll = rng.random()
                if roll < preset.octave_whip_bias * 0.55 and st.pitch + 12 <= MAX_PITCH:
                    # Octave Whip: Root -> Slide -> +12 Accent!
                    nxt.pitch = clamp_pitch(st.pitch + 12)
                    nxt.accent = True
                elif roll < (preset.octave_whip_bias + preset.liquid_dive_bias) * 0.55 and st.pitch >= base_root + 12:
                    # Liquid Dive: +12 -> Slide -> Root or b7
                    dive_iv = rng.choice([0, max(scale_intervals)])
                    nxt.pitch = clamp_pitch(base_root + dive_iv)

    # Guarantee at least one screaming accent if accent_density > 0.1
    if eff_accent >= 0.15 and not any(s.accent for s in steps[:pat_len]):
        sounding = [idx for idx in range(pat_len) if steps[idx].gate == "note" and not steps[idx].locked]
        if sounding:
            pick = max(sounding, key=lambda idx: preset.accent_weights[idx % 16])
            steps[pick].accent = True

    patch = AnalogPatch.from_dict(preset.patch_defaults)
    pat = Pattern(
        group=group,
        pattern=pattern_idx,
        length=pat_len,
        triplet=is_triplet,
        steps=steps,
        name=f"{preset.name} {rn}",
        genre=preset.key,
        tags=[preset.key, rn, sk],
        patch=patch,
    )
    pat.sanitize_hardware_edge_cases()
    return pat


# ---------------------------------------------------------------------------
# Coherent 8-Variation Performance Arc (A1..A8 or B1..B8)
# ---------------------------------------------------------------------------

ARC_STAGES = [
    ("Intro", 0.58, 0.55, 0.50, 0.45, 0.15),
    ("Core", 1.00, 0.90, 0.90, 0.85, 0.25),
    ("Accent Lift", 1.00, 1.30, 0.95, 1.00, 0.35),
    ("Liquid Slides", 1.00, 1.00, 1.45, 1.10, 0.42),
    ("Octave Peak", 1.05, 1.25, 1.20, 1.50, 0.50),
    ("Rotated Twist", 1.00, 1.15, 1.15, 1.15, 0.55),
    ("Tension Break", 0.65, 1.35, 1.30, 0.70, 0.45),
    ("Climax Fill", 1.12, 1.50, 1.35, 1.55, 0.70),
]


def generate_variation_arc(
    genre_key: str = "acid_house",
    root_note: Optional[str] = None,
    scale_key: Optional[str] = None,
    chaos: float = 0.35,
    group: int = 0,
    section: str = "A",
    seed: Optional[int] = None,
) -> List[Pattern]:
    """Generate 8 musically cohesive patterns (Intro -> Climax) from one core acid seed."""
    preset = GENRES.get(genre_key, GENRES["acid_house"])
    rng = random.Random(seed)
    base_seed = rng.randint(1, 10_000_000)
    sec_offset = 0 if section.upper() == "A" else 8

    # Generate core groove (stage 2) as our musical DNA
    core = generate_pattern(
        genre_key=genre_key,
        root_note=root_note,
        scale_key=scale_key,
        chaos=chaos,
        seed=base_seed,
        group=group,
        pattern_idx=sec_offset + 1,
    )
    rn = (root_note or preset.default_root).strip().upper()
    sk = scale_key if (scale_key in SCALES) else preset.default_scale
    base_root = _root_pitch(rn, preset.base_octave)
    scale_iv = SCALES[sk]["intervals"]

    out: List[Pattern] = []
    for idx, (label, d_mul, a_mul, s_mul, o_mul, mut_amt) in enumerate(ARC_STAGES):
        p = core.clone(group=group, pattern=sec_offset + idx)
        stage_rng = random.Random(base_seed + (idx + 1) * 997)

        if idx == 0:
            # Intro: strip high notes & thin sparse pockets toward root
            for i in range(p.length):
                st = p.steps[i]
                if st.gate != "rest":
                    if st.pitch >= base_root + 12:
                        st.pitch = clamp_pitch(st.pitch - 12)
                    if i % 2 == 1 and stage_rng.random() < 0.42:
                        st.gate = "rest"
                        st.accent = False
                        st.slide = False
                    elif stage_rng.random() < 0.45:
                        st.accent = False
        elif idx == 1:
            # Core groove untouched!
            pass
        elif idx == 2:
            # Accent Lift: add syncopated charged accents
            for i in range(p.length):
                st = p.steps[i]
                if st.gate == "note" and not st.accent and stage_rng.random() < 0.25 * a_mul:
                    st.accent = True
        elif idx == 3:
            # Liquid Slides: connect adjacent notes with glides
            for i in range(p.length):
                st = p.steps[i]
                nxt = p.steps[(i + 1) % p.length]
                if st.gate != "rest" and nxt.gate != "rest" and stage_rng.random() < 0.35 * s_mul:
                    st.slide = True
        elif idx == 4:
            # Octave Peak: lift accented notes +12 for acid scream
            for i in range(p.length):
                st = p.steps[i]
                if st.gate == "note" and (st.accent or stage_rng.random() < 0.28) and st.pitch + 12 <= MAX_PITCH:
                    st.pitch = clamp_pitch(st.pitch + 12)
                    st.accent = True
        elif idx == 5:
            # Rotated Twist: rotate pitch lane by 2 steps + slight mutation
            p = rotate_lane(p, lane="pitch", steps=2)
            p = mutate_pattern(p, amount=0.22, root_note=rn, scale_key=sk, seed=base_seed + 55)
        elif idx == 6:
            # Tension Break: carve rests in first half, build upward slide into bar end
            for i in range(p.length):
                st = p.steps[i]
                if i < p.length // 2 and i % 4 not in (0, 3) and stage_rng.random() < 0.55:
                    st.gate = "rest"
                    st.accent = False
                    st.slide = False
                elif i >= p.length - 4:
                    st.gate = "note"
                    iv = scale_iv[(i - (p.length - 4)) % len(scale_iv)]
                    st.pitch = clamp_pitch(base_root + iv + (12 if i >= p.length - 2 else 0))
                    st.accent = True
                    st.slide = i < p.length - 1
        elif idx == 7:
            # Climax Fill: high density, turnaround octave whip + dense accents
            for i in range(p.length):
                st = p.steps[i]
                if st.gate == "rest" and not (preset.kick_avoid and i % 4 == 0) and stage_rng.random() < 0.55:
                    st.gate = "note"
                    st.pitch = clamp_pitch(base_root + stage_rng.choice(scale_iv))
                if i >= p.length - 4 and st.gate == "note":
                    st.accent = True
                    st.slide = (i < p.length - 1)
                    if i == p.length - 1 and st.pitch + 12 <= MAX_PITCH:
                        st.pitch = clamp_pitch(base_root + 12)

        p.name = f"{preset.name[:14]} {rn} · {label}"
        p.genre = preset.key
        p.tags = [preset.key, rn, label.lower().replace(" ", "_")]
        p.sanitize_hardware_edge_cases()
        out.append(p)

    return out


# ---------------------------------------------------------------------------
# Pattern Transforms, Lane Rotations, Polyrhythm Unroll & Mutation
# ---------------------------------------------------------------------------

def shift_pattern(pattern: Pattern, delta: int) -> Pattern:
    """Circularly shift all active steps (respecting pattern length)."""
    p = pattern.clone()
    n = p.length
    if n <= 1:
        return p
    d = delta % n
    active = p.steps[:n]
    rotated = active[-d:] + active[:-d] if d else active
    p.steps = rotated + p.steps[n:]
    p.sanitize_hardware_edge_cases()
    return p


def rotate_lane(pattern: Pattern, lane: str, steps: int = 1) -> Pattern:
    """Independently rotate ONE lane ('pitch', 'gate', 'accent', or 'slide') within active length."""
    p = pattern.clone()
    n = p.length
    if n <= 1 or lane not in ("pitch", "gate", "accent", "slide"):
        return p
    d = steps % n
    vals = [getattr(p.steps[i], lane) for i in range(n)]
    rotated = vals[-d:] + vals[:-d] if d else vals
    for i in range(n):
        if not p.steps[i].locked:
            setattr(p.steps[i], lane, rotated[i])
    p.sanitize_hardware_edge_cases()
    return p


def polyrhythm_unroll(pattern: Pattern, pitch_cycle: int = 5, rhythm_cycle: int = 4) -> Pattern:
    """Classic TB-303 pitch/time decoupling: unroll a pitch_cycle over a rhythm_cycle across 16 steps."""
    p = pattern.clone()
    pc = max(2, min(15, int(pitch_cycle)))
    rc = max(2, min(15, int(rhythm_cycle)))

    src_pitches = [s.pitch for s in pattern.steps[:pc]]
    src_gates = [s.gate for s in pattern.steps[:rc]]
    src_accents = [s.accent for s in pattern.steps[:rc]]
    src_slides = [s.slide for s in pattern.steps[:rc]]

    p.length = 16
    pitch_cursor = 0
    for i in range(16):
        if p.steps[i].locked:
            continue
        gate = src_gates[i % rc]
        p.steps[i].gate = gate
        p.steps[i].accent = src_accents[i % rc] if gate == "note" else False
        p.steps[i].slide = src_slides[i % rc] if gate != "rest" else False
        if gate == "note":
            p.steps[i].pitch = src_pitches[pitch_cursor % pc]
            pitch_cursor += 1
        elif gate == "tie" and i > 0:
            p.steps[i].pitch = p.steps[i - 1].pitch
    p.sanitize_hardware_edge_cases()
    return p


def reverse_pattern(pattern: Pattern) -> Pattern:
    p = pattern.clone()
    n = p.length
    p.steps = list(reversed(p.steps[:n])) + p.steps[n:]
    p.sanitize_hardware_edge_cases()
    return p


def transpose_pattern(pattern: Pattern, semitones: int) -> Pattern:
    p = pattern.clone()
    for i in range(p.length):
        if not p.steps[i].locked:
            p.steps[i].pitch = clamp_pitch(p.steps[i].pitch + semitones)
    return p


def invert_pattern_pitch(pattern: Pattern) -> Pattern:
    """Mirror pitches around the pattern's median sounding pitch."""
    p = pattern.clone()
    sounding = [s.pitch for s in p.steps[: p.length] if s.gate != "rest"]
    if not sounding:
        return p
    lo, hi = min(sounding), max(sounding)
    for i in range(p.length):
        if not p.steps[i].locked and p.steps[i].gate != "rest":
            p.steps[i].pitch = clamp_pitch(lo + hi - p.steps[i].pitch)
    return p


def quantize_pattern_to_scale(pattern: Pattern, root_note: str, scale_key: str) -> Pattern:
    p = pattern.clone()
    intervals = SCALES.get(scale_key, SCALES["pentatonic_minor"])["intervals"]
    root_pc = NOTE_NAMES.index(root_note.upper()) if root_note.upper() in NOTE_NAMES else 0

    # Build all valid pitches in MIN_PITCH..MAX_PITCH
    valid = [
        midi
        for midi in range(MIN_PITCH, MAX_PITCH + 1)
        if ((midi - root_pc) % 12) in intervals
    ]
    if not valid:
        return p
    for i in range(p.length):
        if not p.steps[i].locked and p.steps[i].gate != "rest":
            cur = p.steps[i].pitch
            p.steps[i].pitch = min(valid, key=lambda v: (abs(v - cur), v))
    return p


def mutate_pattern(
    pattern: Pattern,
    amount: float = 0.25,
    root_note: str = "C",
    scale_key: str = "pentatonic_minor",
    seed: Optional[int] = None,
) -> Pattern:
    """Controlled evolutionary mutation of unlocked steps."""
    p = pattern.clone()
    rng = random.Random(seed)
    amt = max(0.0, min(1.0, float(amount)))
    intervals = SCALES.get(scale_key, SCALES["pentatonic_minor"])["intervals"]
    root_pc = NOTE_NAMES.index(root_note.upper()) if root_note.upper() in NOTE_NAMES else 0
    valid = [m for m in range(MIN_PITCH, MAX_PITCH + 1) if ((m - root_pc) % 12) in intervals]

    for i in range(p.length):
        st = p.steps[i]
        if st.locked:
            continue
        if rng.random() < amt * 0.75 and valid:
            # Nudge pitch to a nearby scale degree or +/- 12
            if rng.random() < 0.35:
                st.pitch = clamp_pitch(st.pitch + rng.choice([-12, 12]))
            else:
                nearby = [v for v in valid if abs(v - st.pitch) <= 7] or valid
                st.pitch = rng.choice(nearby)
        if rng.random() < amt * 0.45:
            st.accent = not st.accent if st.gate == "note" else False
        if rng.random() < amt * 0.45:
            st.slide = not st.slide if st.gate != "rest" else False
        if rng.random() < amt * 0.25:
            st.gate = rng.choice(["note", "rest", "note", "tie"])

    p.sanitize_hardware_edge_cases()
    return p


def randomize_lane(
    pattern: Pattern,
    lane: str,
    root_note: str = "C",
    scale_key: str = "pentatonic_minor",
    seed: Optional[int] = None,
) -> Pattern:
    """Randomize a single lane ('pitch', 'octave', 'accent', 'slide', 'gate') on unlocked steps."""
    p = pattern.clone()
    rng = random.Random(seed)
    intervals = SCALES.get(scale_key, SCALES["pentatonic_minor"])["intervals"]
    root_pc = NOTE_NAMES.index(root_note.upper()) if root_note.upper() in NOTE_NAMES else 0
    base_root = _root_pitch(root_note, 1)

    for i in range(p.length):
        st = p.steps[i]
        if st.locked:
            continue
        if lane == "pitch":
            iv = 0 if rng.random() < 0.45 else rng.choice(intervals)
            oct_off = ((st.pitch - MIN_PITCH) // 12) * 12
            st.pitch = clamp_pitch(MIN_PITCH + oct_off + ((root_pc + iv) % 12))
        elif lane == "octave":
            pc = st.pitch % 12
            oct_choice = rng.choice([1, 1, 2, 2, 3])
            st.pitch = clamp_pitch(oct_choice * 12 + pc)
        elif lane == "accent":
            st.accent = (rng.random() < 0.32) if st.gate == "note" else False
        elif lane == "slide":
            st.slide = (rng.random() < 0.30) if st.gate != "rest" else False
        elif lane == "gate":
            r = rng.random()
            if r < 0.65:
                st.gate = "note"
            elif r < 0.80 and i > 0:
                st.gate = "tie"
            else:
                st.gate = "rest"
                st.accent = False
                st.slide = False
            if st.pitch < MIN_PITCH or st.pitch > MAX_PITCH:
                st.pitch = base_root

    p.sanitize_hardware_edge_cases()
    return p
