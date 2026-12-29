"""Core data models for SMILEY-303 (Behringer TD-3 & TD-3-MO).

Pitch convention:
- Hardware raw pitch values span 3 octaves + top C: 0x0C (12) .. 0x30 (48),
  which corresponds to 37 semitones (TD-3 Down C1 .. High Up C4).
- Default / neutral step pitch is 0x18 (24) = C2 on TD-3 (MIDI note 36 when
  using +12 live offset, or 24 raw; configurable in Live MIDI settings).
"""

from __future__ import annotations

import copy
import hashlib
import json
import time
from dataclasses import dataclass, field
from typing import Any, Dict, List, Literal, Optional, Tuple

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

# Hardware pitch bounds (TD-3 / TD-3-MO 3 octaves + high C)
MIN_PITCH = 0x0C  # 12 -> C1 (Down C)
MAX_PITCH = 0x30  # 48 -> C4 (Up High C)
DEFAULT_PITCH = 0x18  # 24 -> C2 (Normal C)

GateState = Literal["note", "tie", "rest"]
DeviceModel = Literal["TD-3", "TD-3-MO"]

# 64 slots organized as Group 1..4, Section A/B, Pattern 1..8
# Hardware indexing: group 0..3, pattern 0..15 (0..7 = A1..A8, 8..15 = B1..B8)


def slot_id_from_gp(group: int, pattern: int) -> str:
    """Convert (group 0..3, pattern 0..15) -> human slot ID like '1A1'..'4B8'."""
    g = max(0, min(3, int(group)))
    p = max(0, min(15, int(pattern)))
    section = "A" if p < 8 else "B"
    num = (p % 8) + 1
    return f"{g + 1}{section}{num}"


def gp_from_slot_id(slot_id: str) -> Tuple[int, int]:
    """Convert '1A1'..'4B8' -> (group 0..3, pattern 0..15)."""
    s = slot_id.strip().upper()
    if len(s) != 3 or s[0] not in "1234" or s[1] not in "AB" or s[2] not in "12345678":
        raise ValueError(f"Invalid slot ID: {slot_id!r} (expected e.g. '1A1'..'4B8')")
    group = int(s[0]) - 1
    section_offset = 0 if s[1] == "A" else 8
    pattern = section_offset + (int(s[2]) - 1)
    return group, pattern


def all_slot_ids() -> List[str]:
    """Return all 64 slot IDs in hardware order (1A1..1A8, 1B1..1B8, ..., 4B8)."""
    return [slot_id_from_gp(g, p) for g in range(4) for p in range(16)]


def pitch_to_name(pitch: int) -> str:
    """Convert TD-3 raw pitch (12..48) to human note name (C1..C4)."""
    p = clamp_pitch(pitch)
    note = NOTE_NAMES[p % 12]
    octave = (p // 12)  # 12 -> C1, 24 -> C2, 36 -> C3, 48 -> C4
    return f"{note}{octave}"


def name_to_pitch(name: str) -> int:
    """Convert note name like 'C2', 'F#1', 'C4' to TD-3 raw pitch (12..48)."""
    s = name.strip().upper()
    if len(s) < 2:
        return DEFAULT_PITCH
    if s[1] in ("#", "B") and len(s) >= 3:
        note_part = s[:2]
        oct_part = s[2:]
        flat_map = {"DB": "C#", "EB": "D#", "GB": "F#", "AB": "G#", "BB": "A#"}
        note_part = flat_map.get(note_part, note_part)
    else:
        note_part = s[0]
        oct_part = s[1:]
    try:
        idx = NOTE_NAMES.index(note_part)
        octave = int(oct_part)
    except (ValueError, IndexError):
        return DEFAULT_PITCH
    return clamp_pitch(octave * 12 + idx)


def clamp_pitch(pitch: int) -> int:
    return max(MIN_PITCH, min(MAX_PITCH, int(pitch)))


@dataclass
class Step:
    """Single step in a 303 pattern."""

    pitch: int = DEFAULT_PITCH  # 12..48 (C1..C4)
    gate: GateState = "note"    # 'note', 'tie', 'rest'
    accent: bool = False
    slide: bool = False
    locked: bool = False        # UI/generator pin: preserved during generate/mutate

    def __post_init__(self) -> None:
        self.pitch = clamp_pitch(self.pitch)
        if self.gate not in ("note", "tie", "rest"):
            self.gate = "note"
        self.accent = bool(self.accent)
        self.slide = bool(self.slide)
        self.locked = bool(self.locked)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "pitch": self.pitch,
            "gate": self.gate,
            "accent": self.accent,
            "slide": self.slide,
            "locked": self.locked,
        }

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "Step":
        return cls(
            pitch=int(data.get("pitch", DEFAULT_PITCH)),
            gate=data.get("gate", "note"),
            accent=bool(data.get("accent", False)),
            slide=bool(data.get("slide", False)),
            locked=bool(data.get("locked", False)),
        )


@dataclass
class AnalogPatch:
    """Recallable analog front-panel knob & switch positions (TD-3 & TD-3-MO).

    Values for rotary knobs are normalized 0..100 (representing 7 o'clock to 5 o'clock).
    """

    # Core TD-3 knobs (0..100)
    waveform: Literal["saw", "square"] = "saw"
    tuning: int = 50
    cutoff: int = 42
    resonance: int = 65
    env_mod: int = 58
    decay: int = 45
    accent: int = 70
    # TD-3 Distortion (stock TD-3)
    distortion_on: bool = False
    distortion_drive: int = 35
    distortion_tone: int = 55
    # TD-3-MO Modded Out controls
    sub_osc_on: bool = False
    sub_osc_level: int = 50
    overdrive: int = 30
    muffler: Literal["off", "soft", "hard"] = "off"
    filter_fm: int = 0
    accent_sweep: Literal["normal", "high", "low"] = "normal"
    sweep_speed: Literal["normal", "fast", "slow"] = "normal"
    soft_attack: int = 0
    filter_tracking: int = 50
    # Free-form performance cue
    notes: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return {
            "waveform": self.waveform,
            "tuning": self.tuning,
            "cutoff": self.cutoff,
            "resonance": self.resonance,
            "env_mod": self.env_mod,
            "decay": self.decay,
            "accent": self.accent,
            "distortion_on": self.distortion_on,
            "distortion_drive": self.distortion_drive,
            "distortion_tone": self.distortion_tone,
            "sub_osc_on": self.sub_osc_on,
            "sub_osc_level": self.sub_osc_level,
            "overdrive": self.overdrive,
            "muffler": self.muffler,
            "filter_fm": self.filter_fm,
            "accent_sweep": self.accent_sweep,
            "sweep_speed": self.sweep_speed,
            "soft_attack": self.soft_attack,
            "filter_tracking": self.filter_tracking,
            "notes": self.notes,
        }

    @classmethod
    def from_dict(cls, data: Optional[Dict[str, Any]]) -> "AnalogPatch":
        if not data:
            return cls()
        def clamp100(v: Any, default: int) -> int:
            try:
                return max(0, min(100, int(v)))
            except (TypeError, ValueError):
                return default
        wf = data.get("waveform", "saw")
        if wf not in ("saw", "square"):
            wf = "saw"
        muf = data.get("muffler", "off")
        if muf not in ("off", "soft", "hard"):
            muf = "off"
        asw = data.get("accent_sweep", "normal")
        if asw not in ("normal", "high", "low"):
            asw = "normal"
        spd = data.get("sweep_speed", "normal")
        if spd not in ("normal", "fast", "slow"):
            spd = "normal"
        return cls(
            waveform=wf,
            tuning=clamp100(data.get("tuning"), 50),
            cutoff=clamp100(data.get("cutoff"), 42),
            resonance=clamp100(data.get("resonance"), 65),
            env_mod=clamp100(data.get("env_mod"), 58),
            decay=clamp100(data.get("decay"), 45),
            accent=clamp100(data.get("accent"), 70),
            distortion_on=bool(data.get("distortion_on", False)),
            distortion_drive=clamp100(data.get("distortion_drive"), 35),
            distortion_tone=clamp100(data.get("distortion_tone"), 55),
            sub_osc_on=bool(data.get("sub_osc_on", False)),
            sub_osc_level=clamp100(data.get("sub_osc_level"), 50),
            overdrive=clamp100(data.get("overdrive"), 30),
            muffler=muf,
            filter_fm=clamp100(data.get("filter_fm"), 0),
            accent_sweep=asw,
            sweep_speed=spd,
            soft_attack=clamp100(data.get("soft_attack"), 0),
            filter_tracking=clamp100(data.get("filter_tracking"), 50),
            notes=str(data.get("notes", ""))[:240],
        )


@dataclass
class Pattern:
    """Complete 16-step TD-3 / TD-3-MO pattern with metadata & analog patch recall."""

    group: int = 0          # 0..3
    pattern: int = 0        # 0..15 (0..7 = A1..A8, 8..15 = B1..B8)
    length: int = 16        # 1..16
    triplet: bool = False
    steps: List[Step] = field(default_factory=lambda: [Step() for _ in range(16)])
    # Librarian metadata (stored locally & in .303bak; hardware only stores step data)
    name: str = ""
    genre: str = ""
    tags: List[str] = field(default_factory=list)
    color: str = ""         # Optional tag color hex or token
    patch: AnalogPatch = field(default_factory=AnalogPatch)

    def __post_init__(self) -> None:
        self.group = max(0, min(3, int(self.group)))
        self.pattern = max(0, min(15, int(self.pattern)))
        self.length = max(1, min(16, int(self.length)))
        self.triplet = bool(self.triplet)
        if len(self.steps) < 16:
            self.steps.extend(Step(gate="rest") for _ in range(16 - len(self.steps)))
        elif len(self.steps) > 16:
            self.steps = self.steps[:16]

    @property
    def slot_id(self) -> str:
        return slot_id_from_gp(self.group, self.pattern)

    def is_empty(self) -> bool:
        """True if all active steps are rests."""
        return all(s.gate == "rest" for s in self.steps[: self.length])

    def hardware_notes(self) -> Tuple[List[str], Dict[int, Tuple[int, bool, bool]]]:
        """The pattern as the TD-3 stores it: 16 time values ("note", "tie", "rest"), and for each
        step that starts a note its (pitch, accent, slide).

        A tie with nothing to hold becomes a note. The slide of a tied note is the one of its last
        step, where the glide into the next note starts.
        """
        kinds: List[str] = []
        for st in self.steps[:16]:
            held = bool(kinds) and kinds[-1] != "rest"
            kinds.append("note" if st.gate == "tie" and not held else st.gate)
        notes: Dict[int, Tuple[int, bool, bool]] = {}
        for i, kind in enumerate(kinds):
            if kind != "note":
                continue
            last = i
            while last + 1 < 16 and last + 1 != self.length and kinds[last + 1] == "tie":
                last += 1
            st = self.steps[i]
            notes[i] = (st.pitch, bool(st.accent and st.gate == "note"), bool(self.steps[last].slide))
        return kinds, notes

    def hardware_signature(self) -> str:
        """Hash of what the TD-3 plays (active steps only): same signature = same pattern."""
        kinds, notes = self.hardware_notes()
        payload = {
            "length": self.length,
            "triplet": self.triplet,
            "steps": [(kinds[i], notes.get(i)) for i in range(self.length)],
        }
        raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        return hashlib.sha1(raw).hexdigest()[:12]

    def sanitize_hardware_edge_cases(self) -> List[str]:
        """Fix/report hardware-sensitive step combinations (Tie on step 0, Tie after Rest, Slide into Rest)."""
        warnings: List[str] = []
        for i in range(self.length):
            st = self.steps[i]
            if st.gate == "tie":
                if i == 0:
                    warnings.append("Step 1 cannot be a Tie on TD-3; converted to Note.")
                    st.gate = "note"
                elif self.steps[i - 1].gate == "rest":
                    warnings.append(f"Step {i + 1} Tie follows a Rest; converted to Note.")
                    st.gate = "note"
        return warnings

    def clone(self, group: Optional[int] = None, pattern: Optional[int] = None) -> "Pattern":
        cp = copy.deepcopy(self)
        if group is not None:
            cp.group = max(0, min(3, int(group)))
        if pattern is not None:
            cp.pattern = max(0, min(15, int(pattern)))
        return cp

    def to_dict(self) -> Dict[str, Any]:
        return {
            "slot_id": self.slot_id,
            "group": self.group,
            "pattern": self.pattern,
            "length": self.length,
            "triplet": self.triplet,
            "steps": [s.to_dict() for s in self.steps],
            "name": self.name,
            "genre": self.genre,
            "tags": list(self.tags),
            "color": self.color,
            "patch": self.patch.to_dict(),
            "signature": self.hardware_signature(),
            "empty": self.is_empty(),
        }

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "Pattern":
        group = int(data.get("group", 0))
        pattern = int(data.get("pattern", 0))
        if "slot_id" in data and "group" not in data:
            group, pattern = gp_from_slot_id(data["slot_id"])
        raw_steps = data.get("steps", [])
        steps = [Step.from_dict(s) for s in raw_steps[:16]]
        while len(steps) < 16:
            steps.append(Step(gate="rest"))
        return cls(
            group=group,
            pattern=pattern,
            length=int(data.get("length", 16)),
            triplet=bool(data.get("triplet", False)),
            steps=steps,
            name=str(data.get("name", ""))[:64],
            genre=str(data.get("genre", ""))[:40],
            tags=[str(t)[:24] for t in data.get("tags", [])[:8]],
            color=str(data.get("color", ""))[:16],
            patch=AnalogPatch.from_dict(data.get("patch")),
        )

    @classmethod
    def empty_pattern(cls, group: int = 0, pattern: int = 0) -> "Pattern":
        return cls(
            group=group,
            pattern=pattern,
            length=16,
            triplet=False,
            steps=[Step(pitch=DEFAULT_PITCH, gate="rest") for _ in range(16)],
        )


@dataclass
class HardwareConfig:
    """Behringer TD-3 / TD-3-MO SysEx Configuration (commands 0x75/0x76 & setters)."""

    midi_out_channel: int = 0       # 0..15 (display 1..16)
    midi_in_channel: int = 0        # 0..15 (display 1..16)
    midi_transpose: int = 0         # -12..+12 (raw 0x00..0x18, 0x0C = 0)
    pitch_bend_range: int = 2       # 0..12 semitones
    key_priority: int = 2           # 0=Low, 1=High, 2=Last
    multi_trigger: bool = False     # False=Single, True=Multi
    clock_polarity: int = 1         # 0=Fall, 1=Rise
    clock_rate: int = 2             # 0=1PPS, 1=2PPQ, 2=24PPQ, 8=48PPQ
    clock_source: int = 0           # 0=Internal, 1=MIDI DIN, 2=MIDI USB, 3=Trigger
    accent_velocity: int = 96       # 0..127

    def to_dict(self) -> Dict[str, Any]:
        return {
            "midi_out_channel": self.midi_out_channel,
            "midi_in_channel": self.midi_in_channel,
            "midi_transpose": self.midi_transpose,
            "pitch_bend_range": self.pitch_bend_range,
            "key_priority": self.key_priority,
            "multi_trigger": self.multi_trigger,
            "clock_polarity": self.clock_polarity,
            "clock_rate": self.clock_rate,
            "clock_source": self.clock_source,
            "accent_velocity": self.accent_velocity,
        }

    @classmethod
    def from_dict(cls, data: Optional[Dict[str, Any]]) -> "HardwareConfig":
        if not data:
            return cls()
        rate = int(data.get("clock_rate", 2))
        if rate not in (0, 1, 2, 8):
            rate = 2
        return cls(
            midi_out_channel=max(0, min(15, int(data.get("midi_out_channel", 0)))),
            midi_in_channel=max(0, min(15, int(data.get("midi_in_channel", 0)))),
            midi_transpose=max(-12, min(12, int(data.get("midi_transpose", 0)))),
            pitch_bend_range=max(0, min(12, int(data.get("pitch_bend_range", 2)))),
            key_priority=max(0, min(2, int(data.get("key_priority", 2)))),
            multi_trigger=bool(data.get("multi_trigger", False)),
            clock_polarity=max(0, min(1, int(data.get("clock_polarity", 1)))),
            clock_rate=rate,
            clock_source=max(0, min(3, int(data.get("clock_source", 0)))),
            accent_velocity=max(0, min(127, int(data.get("accent_velocity", 96)))),
        )


@dataclass
class Bank64:
    """Full 64-pattern machine memory (4 Groups × 2 Sections × 8 Patterns)."""

    patterns: Dict[str, Pattern] = field(default_factory=dict)
    config: HardwareConfig = field(default_factory=HardwareConfig)
    device_model: DeviceModel = "TD-3-MO"
    firmware: str = "1.3.7"
    updated_at: float = field(default_factory=time.time)

    def __post_init__(self) -> None:
        for sid in all_slot_ids():
            if sid not in self.patterns:
                g, p = gp_from_slot_id(sid)
                self.patterns[sid] = Pattern.empty_pattern(g, p)

    def get(self, slot_id: str) -> Pattern:
        sid = slot_id.strip().upper()
        if sid not in self.patterns:
            g, p = gp_from_slot_id(sid)
            self.patterns[sid] = Pattern.empty_pattern(g, p)
        return self.patterns[sid]

    def set(self, slot_id: str, pattern: Pattern) -> Pattern:
        g, p = gp_from_slot_id(slot_id)
        cloned = pattern.clone(group=g, pattern=p)
        self.patterns[cloned.slot_id] = cloned
        self.updated_at = time.time()
        return cloned

    def to_dict(self) -> Dict[str, Any]:
        return {
            "device_model": self.device_model,
            "firmware": self.firmware,
            "updated_at": self.updated_at,
            "config": self.config.to_dict(),
            "patterns": {sid: self.patterns[sid].to_dict() for sid in all_slot_ids()},
        }

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "Bank64":
        pats: Dict[str, Pattern] = {}
        raw_pats = data.get("patterns", {})
        if isinstance(raw_pats, dict):
            for sid, pdata in raw_pats.items():
                try:
                    g, p = gp_from_slot_id(sid)
                    pat = Pattern.from_dict(pdata)
                    pat.group, pat.pattern = g, p
                    pats[pat.slot_id] = pat
                except ValueError:
                    continue
        elif isinstance(raw_pats, list):
            for pdata in raw_pats:
                pat = Pattern.from_dict(pdata)
                pats[pat.slot_id] = pat
        model = data.get("device_model", "TD-3-MO")
        if model not in ("TD-3", "TD-3-MO"):
            model = "TD-3"
        return cls(
            patterns=pats,
            config=HardwareConfig.from_dict(data.get("config")),
            device_model=model,
            firmware=str(data.get("firmware", "1.3.7")),
            updated_at=float(data.get("updated_at", time.time())),
        )
