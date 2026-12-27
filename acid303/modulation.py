"""LIVE MOD: two tempo-synced LFOs, each with its own target, shape, rate and depth.

Python twin of web/js/mod_core.js (same maths, same defaults): keep both in step.
tests/test_modulation.py and tests/test_web_modules.mjs check them against the same values.

- "Continuous" targets move all the time: cutoff (MIDI CC 74, TD-3-MO), pitch (MIDI pitch bend),
  resonance / env_mod / decay (built-in synth only: the TD-3 has no MIDI control for them).
- "Step" targets change the notes the app plays: accent, gate (note length), octave.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Sequence, Tuple

from .models import MAX_PITCH, MIN_PITCH

SHAPES = ("sine", "triangle", "ramp", "saw", "square", "random")
STEP_TARGETS = ("accent", "gate", "octave")
TARGETS = ("cutoff", "pitch", *STEP_TARGETS, "resonance", "env_mod", "decay")

DEFAULT_LFOS: Tuple[Dict[str, Any], ...] = (
    {"on": False, "target": "cutoff", "shape": "sine", "rate": 1.0, "depth": 60},
    {"on": False, "target": "accent", "shape": "sine", "rate": 0.5, "depth": 70},
)


def clean_lfo(patch: Any, base: Dict[str, Any]) -> Dict[str, Any]:
    """`base` with the valid settings of `patch` applied (anything invalid is ignored)."""
    out = dict(base)
    if not isinstance(patch, dict):
        return out
    if patch.get("on") is not None:
        out["on"] = bool(patch["on"])
    if patch.get("target") in TARGETS:
        out["target"] = patch["target"]
    if patch.get("shape") in SHAPES:
        out["shape"] = patch["shape"]
    for key, low, high in (("rate", 1 / 16, 16.0), ("depth", 0, 100)):
        try:
            value = float(patch[key])
        except (KeyError, TypeError, ValueError):
            continue
        if math.isfinite(value):
            value = max(low, min(high, value))
            out[key] = int(math.floor(value + 0.5)) if key == "depth" else value
    return out


def wave(shape: str, cycles: float, seed: int = 0) -> float:
    """Value (-1..1) of an LFO after `cycles` cycles. Random holds one value per cycle."""
    cycles += 1e-6  # a step that falls exactly on a cycle boundary belongs to the new cycle
    n = math.floor(cycles)
    phase = cycles - n
    if shape == "triangle":
        return 1.0 - 4.0 * abs(phase - 0.5)
    if shape == "ramp":
        return 2.0 * phase - 1.0
    if shape == "saw":
        return 1.0 - 2.0 * phase
    if shape == "square":
        return 1.0 if phase < 0.5 else -1.0
    if shape == "random":
        x = math.sin(n * 127.1 + (seed + 1) * 311.7) * 43758.5453
        return 2.0 * (x - math.floor(x)) - 1.0
    return math.sin(phase * 2.0 * math.pi)


def continuous(lfos: Sequence[Dict[str, Any]], bars: float) -> Dict[str, float]:
    """Offsets of the continuous targets at song position `bars` (only targets in use).

    cutoff: CC steps (±64) · pitch: semitones (±12) · others: knob points (±50).
    """
    out: Dict[str, float] = {}
    for i, lfo in enumerate(lfos):
        target = lfo["target"]
        if not lfo["on"] or target in STEP_TARGETS:
            continue
        depth = lfo["depth"] / 100.0
        # Pitch: squared, so that the low half of the slider gives fine vibrato.
        scale = 64.0 * depth if target == "cutoff" else 12.0 * depth * depth if target == "pitch" else 50.0 * depth
        out[target] = out.get(target, 0.0) + scale * wave(lfo["shape"], bars / lfo["rate"], i)
    return out


def apply_to_step(
    lfos: Sequence[Dict[str, Any]], bars: float, pitch: int, accent: bool
) -> Tuple[int, bool, float]:
    """(pitch, accent, gate offset) of the note played at `bars` (pass the middle of the step)."""
    gate = 0.0
    for i, lfo in enumerate(lfos):
        target = lfo["target"]
        if not lfo["on"] or target not in STEP_TARGETS or lfo["depth"] <= 0:
            continue
        # One value per step: a 1/16 wave would always be read at the same place.
        rate = lfo["rate"] if lfo["shape"] == "random" else max(0.125, lfo["rate"])
        depth = lfo["depth"] / 100.0
        w = wave(lfo["shape"], bars / rate, i)
        if target == "gate":
            gate += 0.45 * depth * w
            continue
        # The deeper, the more of the wave takes effect; the middle leaves the note as written.
        side = 1 if w > 1.0 - depth else -1 if w < depth - 1.0 else 0
        if target == "accent" and side:
            accent = side > 0
        elif target == "octave" and MIN_PITCH <= pitch + 12 * side <= MAX_PITCH:
            pitch += 12 * side
    return pitch, accent, gate


def gate_active(lfos: Sequence[Dict[str, Any]]) -> bool:
    return any(lfo["on"] and lfo["target"] == "gate" and lfo["depth"] > 0 for lfo in lfos)


def default_lfos() -> List[Dict[str, Any]]:
    return [dict(lfo) for lfo in DEFAULT_LFOS]
