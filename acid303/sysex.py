"""Behringer TD-3 & TD-3-MO SysEx, SynthTribe .seq, raw .syx, and MIDI .mid codec.

Protocol verified against the Behringer TD-3 / TD-3-MO USB-MIDI SysEx specification:
- Header: F0 00 20 32 00 01 0A ... F7 (model byte configurable, default 0x0A)
- Pattern Request (0x77): F0 00 20 32 00 01 0A 77 [group 0..3] [pattern 0..15] F7
- Pattern Dump / Write (0x78): 123 bytes total (0x00..0x7A inclusive)
  - 0x08: group (0..3), 0x09: pattern (0..15; 0..7=A1..A8, 8..15=B1..B8)
  - 0x0A..0x0B: reserved (0x00, 0x00)
  - 0x0C..0x2B: 16 pitches (2 nibble bytes each; raw & 0x7F in 0x0C..0x30)
  - 0x2C..0x4B: 16 accents (2 bytes each: 0x00, 0x00/0x01)
  - 0x4C..0x6B: 16 slides  (2 bytes each: 0x00, 0x00/0x01)
  - 0x6C..0x6D: triplet flag (0x00, 0x00/0x01)
  - 0x6E..0x6F: step count (2 nibble bytes: (len >> 4) & 0x0F, len & 0x0F)
  - 0x70..0x71: reserved (0x00, 0x00)
  - 0x72..0x75: tie bitmask  (4 nibble bytes: xxxx7654 xxxx3210 xxxxFEDC xxxxBA98; 1=note, 0=tie)
  - 0x76..0x79: rest bitmask (4 nibble bytes: xxxx7654 xxxx3210 xxxxFEDC xxxxBA98; 1=rest, 0=play)
"""

from __future__ import annotations

import io
import struct
from typing import List, Optional, Sequence, Tuple

import mido

from .models import (
    DEFAULT_PITCH,
    DeviceModel,
    HardwareConfig,
    Pattern,
    Step,
    clamp_pitch,
)

BEHRINGER_MFR_ID = (0x00, 0x20, 0x32)
TD3_FAMILY_ID = (0x00, 0x01)
TD3_DEFAULT_MODEL_ID = 0x0A

# Command bytes
CMD_GET_PRODUCT_NAME = 0x06
CMD_PRODUCT_NAME_RESP = 0x07
CMD_GET_FIRMWARE = 0x08
CMD_FIRMWARE_RESP = 0x09
CMD_SET_MIDI_CHANNELS = 0x0E
CMD_SET_TRANSPOSE = 0x0F
CMD_SET_PITCH_BEND = 0x11
CMD_SET_KEY_PRIORITY = 0x12
CMD_SET_MULTI_TRIGGER = 0x14
CMD_SET_CLOCK_POLARITY = 0x19
CMD_SET_CLOCK_RATE = 0x1A
CMD_SET_CLOCK_SOURCE = 0x1B
CMD_SET_ACCENT_VEL = 0x1C
CMD_GET_CONFIG = 0x75
CMD_CONFIG_RESP = 0x76
CMD_GET_PATTERN = 0x77
CMD_PUT_PATTERN = 0x78

SEQ_MAGIC = bytes([0x23, 0x98, 0x54, 0x76])
PATTERN_PAYLOAD_LEN = 110  # SysEx bytes 0x0C..0x79 inclusive


def sysex_header(model_id: int = TD3_DEFAULT_MODEL_ID) -> List[int]:
    return [0x00, 0x20, 0x32, 0x00, 0x01, model_id & 0x7F]


def wrap_sysex(data: Sequence[int]) -> bytes:
    """Wrap raw SysEx payload (without F0/F7) into a framed byte string."""
    body = list(data)
    if body and body[0] == 0xF0:
        body = body[1:]
    if body and body[-1] == 0xF7:
        body = body[:-1]
    return bytes([0xF0] + body + [0xF7])


def unwrap_sysex(frame: Sequence[int]) -> List[int]:
    """Strip F0/F7 framing if present and return payload bytes."""
    data = list(frame)
    if data and data[0] == 0xF0:
        data = data[1:]
    if data and data[-1] == 0xF7:
        data = data[:-1]
    return data


def _encode_nibble_bitmask(bits_16: Sequence[bool]) -> List[int]:
    """Encode 16 booleans into TD-3 4-byte nibble mask: xxxx7654 xxxx3210 xxxxFEDC xxxxBA98."""
    # Pack steps 0..15 into 4 nibbles:
    # nibble_lo_0 = steps 0..3 (bits 0..3)
    # nibble_hi_0 = steps 4..7 (bits 0..3)
    # nibble_lo_1 = steps 8..11 (bits 0..3)
    # nibble_hi_1 = steps 12..15 (bits 0..3)
    def pack4(start: int) -> int:
        val = 0
        for bit in range(4):
            idx = start + bit
            if idx < len(bits_16) and bits_16[idx]:
                val |= 1 << bit
        return val & 0x0F

    return [
        pack4(4),   # xxxx7654
        pack4(0),   # xxxx3210
        pack4(12),  # xxxxFEDC
        pack4(8),   # xxxxBA98
    ]


def _decode_nibble_bitmask(four_bytes: Sequence[int]) -> List[bool]:
    """Decode TD-3 4-byte nibble mask (xxxx7654 xxxx3210 xxxxFEDC xxxxBA98) -> 16 booleans."""
    if len(four_bytes) != 4:
        raise ValueError(f"Expected 4 bitmask bytes, got {len(four_bytes)}")
    b0, b1, b2, b3 = [x & 0x0F for x in four_bytes]
    out = [False] * 16
    for bit in range(4):
        out[0 + bit] = bool((b1 >> bit) & 1)
        out[4 + bit] = bool((b0 >> bit) & 1)
        out[8 + bit] = bool((b3 >> bit) & 1)
        out[12 + bit] = bool((b2 >> bit) & 1)
    return out


def encode_pattern_payload(pattern: Pattern) -> List[int]:
    """Encode the 110-byte pattern data block shared by SysEx 0x78 (0x0C..0x79) and .seq files."""
    out: List[int] = []
    # 1. Pitches (32 bytes = 16 steps × 2 nibbles)
    for i in range(16):
        st = pattern.steps[i]
        p = clamp_pitch(st.pitch) if st.gate != "rest" else DEFAULT_PITCH
        out.append((p >> 4) & 0x0F)
        out.append(p & 0x0F)
    # 2. Accents (32 bytes)
    for i in range(16):
        st = pattern.steps[i]
        out.append(0x00)
        out.append(0x01 if (st.accent and st.gate == "note") else 0x00)
    # 3. Slides (32 bytes)
    for i in range(16):
        st = pattern.steps[i]
        out.append(0x00)
        out.append(0x01 if (st.slide and st.gate != "rest") else 0x00)
    # 4. Triplet mode (2 bytes)
    out.extend([0x00, 0x01 if pattern.triplet else 0x00])
    # 5. Step length (2 bytes: MSB, LSB nibble pair; 16 = 0x01, 0x00)
    length = max(1, min(16, int(pattern.length)))
    out.extend([(length >> 4) & 0x0F, length & 0x0F])
    # 6. Reserved (2 bytes)
    out.extend([0x00, 0x00])
    # 7. Tie bitmask (4 bytes): bit=1 means normal gate, bit=0 means held gate (Tie or Slide)
    tie_bits = [(pattern.steps[i].gate != "tie" and not pattern.steps[i].slide) for i in range(16)]
    out.extend(_encode_nibble_bitmask(tie_bits))
    # 8. Rest bitmask (4 bytes): bit=1 means REST, bit=0 means SOUNDING (note or tie)
    rest_bits = [pattern.steps[i].gate == "rest" for i in range(16)]
    out.extend(_encode_nibble_bitmask(rest_bits))
    assert len(out) == PATTERN_PAYLOAD_LEN
    return out


def decode_pattern_payload(payload: Sequence[int], group: int = 0, pattern_idx: int = 0) -> Pattern:
    """Decode the 110-byte pattern data block into a Pattern instance."""
    if len(payload) < PATTERN_PAYLOAD_LEN:
        raise ValueError(f"Pattern payload too short: {len(payload)} < {PATTERN_PAYLOAD_LEN}")
    p = list(payload)

    pitches: List[int] = []
    for i in range(16):
        msb = p[i * 2]
        lsb = p[i * 2 + 1]
        raw = ((msb << 4) | (lsb & 0x0F)) & 0x7F
        pitches.append(clamp_pitch(raw))

    accents = [bool(p[32 + i * 2 + 1] & 0x01) for i in range(16)]
    slides = [bool(p[64 + i * 2 + 1] & 0x01) for i in range(16)]
    triplet = bool(p[96 + 1] & 0x01)
    length = ((p[98] & 0x0F) << 4) | (p[99] & 0x0F)
    if length < 1 or length > 16:
        length = 16

    tie_not_tied = _decode_nibble_bitmask(p[102:106])  # True = new note, False = tie
    rest_flags = _decode_nibble_bitmask(p[106:110])    # True = rest, False = active

    steps: List[Step] = []
    for i in range(16):
        if rest_flags[i]:
            gate = "rest"
        elif not tie_not_tied[i] and not slides[i] and i > 0 and not rest_flags[i - 1]:
            # On real TD-3/TD-3-MO hardware, Slide steps also clear their tie bit to hold gate;
            # only a non-slid step following a sounding step with tie_bit=0 is an actual Tie.
            gate = "tie"
        else:
            gate = "note"
        steps.append(
            Step(
                pitch=pitches[i],
                gate=gate,
                accent=accents[i] and gate == "note",
                slide=slides[i] and gate != "rest",
            )
        )

    return Pattern(
        group=group,
        pattern=pattern_idx,
        length=length,
        triplet=triplet,
        steps=steps,
    )


# ---------------------------------------------------------------------------
# SysEx Command Builders & Parsers (payload WITHOUT F0/F7 for mido compatibility)
# ---------------------------------------------------------------------------

def build_get_product_name(model_id: int = TD3_DEFAULT_MODEL_ID) -> List[int]:
    return sysex_header(model_id) + [CMD_GET_PRODUCT_NAME]


def build_get_firmware(model_id: int = TD3_DEFAULT_MODEL_ID) -> List[int]:
    return sysex_header(model_id) + [CMD_GET_FIRMWARE, 0x00]


def build_get_config(model_id: int = TD3_DEFAULT_MODEL_ID) -> List[int]:
    return sysex_header(model_id) + [CMD_GET_CONFIG]


def build_get_pattern(group: int, pattern: int, model_id: int = TD3_DEFAULT_MODEL_ID) -> List[int]:
    return sysex_header(model_id) + [
        CMD_GET_PATTERN,
        max(0, min(3, int(group))),
        max(0, min(15, int(pattern))),
    ]


def build_put_pattern(pattern: Pattern, model_id: int = TD3_DEFAULT_MODEL_ID) -> List[int]:
    """Build 121-byte payload (123 bytes with F0/F7) for SysEx 0x78 Put Pattern."""
    return (
        sysex_header(model_id)
        + [CMD_PUT_PATTERN, pattern.group & 0x03, pattern.pattern & 0x0F, 0x00, 0x01]
        + encode_pattern_payload(pattern)
    )


def build_config_set_messages(
    cfg: HardwareConfig, model_id: int = TD3_DEFAULT_MODEL_ID
) -> List[List[int]]:
    """Build all SysEx setter commands for a full HardwareConfig update."""
    h = sysex_header(model_id)
    return [
        h + [CMD_SET_MIDI_CHANNELS, 0x01, cfg.midi_out_channel & 0x0F, cfg.midi_in_channel & 0x0F],
        h + [CMD_SET_TRANSPOSE, max(0, min(24, cfg.midi_transpose + 12))],
        h + [CMD_SET_PITCH_BEND, max(0, min(12, cfg.pitch_bend_range)), 0x00],
        h + [CMD_SET_KEY_PRIORITY, max(0, min(2, cfg.key_priority))],
        h + [CMD_SET_MULTI_TRIGGER, 0x01, 1 if cfg.multi_trigger else 0],
        h + [CMD_SET_CLOCK_POLARITY, max(0, min(1, cfg.clock_polarity))],
        h + [CMD_SET_CLOCK_RATE, cfg.clock_rate if cfg.clock_rate in (0, 1, 2, 8) else 2],
        h + [CMD_SET_CLOCK_SOURCE, max(0, min(3, cfg.clock_source))],
        h + [CMD_SET_ACCENT_VEL, max(0, min(127, cfg.accent_velocity))],
    ]


def is_td3_sysex(data: Sequence[int], model_id: Optional[int] = None) -> bool:
    raw = unwrap_sysex(data)
    if len(raw) < 7:
        return False
    if tuple(raw[:5]) != (0x00, 0x20, 0x32, 0x00, 0x01):
        return False
    if model_id is not None and raw[5] != (model_id & 0x7F):
        return False
    return True


def parse_pattern_sysex(data: Sequence[int]) -> Optional[Pattern]:
    """Parse a 0x78 Pattern Dump SysEx message (with or without F0/F7)."""
    raw = unwrap_sysex(data)
    if not is_td3_sysex(raw) or len(raw) < 121:
        return None
    if raw[6] != CMD_PUT_PATTERN:
        return None
    group = raw[7] & 0x03
    pat_idx = raw[8] & 0x0F
    # raw[9], raw[10] are reserved 0x00, 0x00; payload starts at index 11 (frame offset 0x0C)
    payload = raw[11 : 11 + PATTERN_PAYLOAD_LEN]
    return decode_pattern_payload(payload, group=group, pattern_idx=pat_idx)


def parse_config_sysex(data: Sequence[int]) -> Optional[HardwareConfig]:
    """Parse a 0x76 Get Configuration Response SysEx message."""
    raw = unwrap_sysex(data)
    if not is_td3_sysex(raw) or len(raw) < 17:
        return None
    if raw[6] != CMD_CONFIG_RESP:
        return None
    # Frame offsets 0x08..0x11 correspond to raw[7]..raw[16]
    return HardwareConfig(
        midi_out_channel=raw[7] & 0x0F,
        midi_in_channel=raw[8] & 0x0F,
        midi_transpose=max(-12, min(12, int(raw[9]) - 12)),
        pitch_bend_range=max(0, min(12, int(raw[10]))),
        key_priority=max(0, min(2, int(raw[11]))),
        multi_trigger=bool(raw[12]),
        clock_polarity=max(0, min(1, int(raw[13]))),
        clock_rate=raw[14] if raw[14] in (0, 1, 2, 8) else 2,
        clock_source=max(0, min(3, int(raw[15]))),
        accent_velocity=max(0, min(127, int(raw[16]))),
    )


def parse_product_name_sysex(data: Sequence[int]) -> Optional[str]:
    """Parse a 0x07 Product Name Response into ASCII string (e.g. 'TD-3' or 'TD-3-MO')."""
    raw = unwrap_sysex(data)
    if not is_td3_sysex(raw) or len(raw) < 8:
        return None
    if raw[6] not in (CMD_PRODUCT_NAME_RESP, CMD_GET_PRODUCT_NAME):
        return None
    chars = [chr(b) for b in raw[7:] if 32 <= b <= 126]
    name = "".join(chars).strip()
    return name or None


def parse_firmware_sysex(data: Sequence[int]) -> Optional[str]:
    """Parse a 0x09 Firmware Response into a readable version string."""
    raw = unwrap_sysex(data)
    if not is_td3_sysex(raw) or len(raw) < 9:
        return None
    if raw[6] not in (CMD_FIRMWARE_RESP, CMD_GET_FIRMWARE):
        return None
    body = raw[7:]
    # Some firmwares send ASCII, others send [0x00, major, minor, patch]
    if all(32 <= b <= 126 or b == 0 for b in body) and any(48 <= b <= 57 for b in body):
        return "".join(chr(b) for b in body if 32 <= b <= 126).strip()
    if len(body) >= 4 and body[0] == 0:
        return ".".join(str(b) for b in body[1:4])
    nums = [str(b) for b in body[:3]]
    return ".".join(nums)


# ---------------------------------------------------------------------------
# SynthTribe .seq Binary Codec (TD-3 146 bytes & TD-3-MO compatible)
# ---------------------------------------------------------------------------

def encode_seq_file(
    pattern: Pattern,
    device_model: DeviceModel = "TD-3",
    version: str = "1.3.7",
) -> bytes:
    """Encode a Pattern to Behringer SynthTribe .seq binary format."""
    dev_utf16 = device_model.encode("utf-16-be")
    ver_utf16 = (version + "\x00").encode("utf-16-be")
    # Standard TD-3 .seq uses 10 bytes version len field ("1.3.7") + 2 null padding -> 12 bytes
    # Keep exact 146-byte size when device_model == "TD-3" and version == "1.3.7"
    ver_len_field = len(version.encode("utf-16-be"))
    payload = bytes(encode_pattern_payload(pattern))
    header = (
        SEQ_MAGIC
        + struct.pack(">I", len(dev_utf16))
        + dev_utf16
        + struct.pack(">I", ver_len_field)
        + ver_utf16
        + bytes([0x00, 0x70, 0x00, 0x00])
    )
    return header + payload


def decode_seq_file(raw: bytes, group: int = 0, pattern_idx: int = 0) -> Tuple[Pattern, str]:
    """Decode a SynthTribe .seq file (accepts both TD-3 146B and TD-3-MO variants)."""
    if len(raw) < PATTERN_PAYLOAD_LEN + 8:
        raise ValueError(f".seq file too small ({len(raw)} bytes)")
    detected_model = "TD-3"
    if raw[:4] == SEQ_MAGIC:
        try:
            dev_len = struct.unpack(">I", raw[4:8])[0]
            if 2 <= dev_len <= 64 and 8 + dev_len <= len(raw):
                dev_str = raw[8 : 8 + dev_len].decode("utf-16-be", errors="ignore").strip("\x00")
                if dev_str:
                    detected_model = dev_str
        except Exception:
            pass
    # Payload is always the final 110 bytes of the .seq file
    payload = raw[-PATTERN_PAYLOAD_LEN:]
    pat = decode_pattern_payload(payload, group=group, pattern_idx=pattern_idx)
    return pat, detected_model


# ---------------------------------------------------------------------------
# Raw .syx File Codec (single pattern or multi-pattern bank dump)
# ---------------------------------------------------------------------------

def encode_syx_patterns(patterns: Sequence[Pattern], model_id: int = TD3_DEFAULT_MODEL_ID) -> bytes:
    chunks = [wrap_sysex(build_put_pattern(p, model_id=model_id)) for p in patterns]
    return b"".join(chunks)


def decode_syx_patterns(raw: bytes) -> List[Pattern]:
    """Extract all valid TD-3 0x78 pattern SysEx frames from a .syx binary blob."""
    patterns: List[Pattern] = []
    i = 0
    n = len(raw)
    while i < n:
        if raw[i] == 0xF0:
            end = raw.find(b"\xF7", i + 1)
            if end == -1:
                break
            frame = raw[i : end + 1]
            pat = parse_pattern_sysex(frame)
            if pat is not None:
                patterns.append(pat)
            i = end + 1
        else:
            i += 1
    return patterns


# ---------------------------------------------------------------------------
# Standard MIDI File (.mid) Import / Export (Acid-Injector style)
# ---------------------------------------------------------------------------

def export_pattern_to_midi(
    pattern: Pattern,
    bpm: float = 130.0,
    midi_offset: int = 12,
    accent_velocity: int = 115,
    normal_velocity: int = 80,
) -> bytes:
    """Export a 303 pattern to a Standard MIDI File (.mid) preserving Slides, Ties & Accents."""
    mid = mido.MidiFile(ticks_per_beat=480)
    track = mido.MidiTrack()
    mid.tracks.append(track)

    tempo = mido.bpm2tempo(max(40.0, min(240.0, bpm)))
    track.append(mido.MetaMessage("set_tempo", tempo=tempo, time=0))
    if pattern.name:
        track.append(mido.MetaMessage("track_name", name=pattern.name, time=0))

    step_ticks = 160 if pattern.triplet else 120  # 1/12 beat vs 1/4 beat (16th)
    events: List[Tuple[int, int, mido.Message]] = []  # (abs_tick, order, msg)

    length = pattern.length
    i = 0
    while i < length:
        st = pattern.steps[i]
        if st.gate == "rest":
            i += 1
            continue
        if st.gate == "tie" and i > 0:
            # Handled as part of previous sounding note
            i += 1
            continue

        # Count consecutive ties following this step
        span = 1
        has_slide = st.slide
        while i + span < length and pattern.steps[i + span].gate == "tie":
            if pattern.steps[i + span].slide:
                has_slide = True
            span += 1

        midi_note = max(0, min(127, st.pitch + midi_offset))
        vel = accent_velocity if st.accent else normal_velocity
        start_tick = i * step_ticks
        if has_slide:
            # Overlap ~15% into next step so DAWs & TD-3 recognize Slide
            dur_ticks = int(span * step_ticks + max(10, step_ticks * 0.15))
        else:
            dur_ticks = int((span - 1) * step_ticks + max(20, step_ticks * 0.55))

        events.append((start_tick, 1, mido.Message("note_on", note=midi_note, velocity=vel, time=0)))
        events.append((start_tick + dur_ticks, 0, mido.Message("note_off", note=midi_note, velocity=0, time=0)))
        i += span

    events.sort(key=lambda item: (item[0], item[1]))
    prev_tick = 0
    for abs_tick, _, msg in events:
        delta = max(0, abs_tick - prev_tick)
        track.append(msg.copy(time=delta))
        prev_tick = abs_tick

    buf = io.BytesIO()
    mid.save(file=buf)
    return buf.getvalue()


def import_pattern_from_midi(
    raw_midi: bytes,
    group: int = 0,
    pattern_idx: int = 0,
    midi_offset: int = 12,
    accent_threshold: int = 96,
) -> Pattern:
    """Import the first 16 steps of a .mid file into a TD-3 Pattern (detects Slide, Tie, Accent)."""
    mid = mido.MidiFile(file=io.BytesIO(raw_midi))
    tpb = max(1, mid.ticks_per_beat)
    step_ticks = tpb / 4.0  # 16th-note grid

    # Collect (start_tick, end_tick, note, velocity) from all tracks
    active: dict[int, Tuple[int, int]] = {}
    notes: List[Tuple[int, int, int, int]] = []

    for track in mid.tracks:
        abs_tick = 0
        for msg in track:
            abs_tick += msg.time
            if msg.type == "note_on" and msg.velocity > 0:
                active[msg.note] = (abs_tick, msg.velocity)
            elif msg.type == "note_off" or (msg.type == "note_on" and msg.velocity == 0):
                if msg.note in active:
                    s_tick, vel = active.pop(msg.note)
                    notes.append((s_tick, max(s_tick + 1, abs_tick), msg.note, vel))

    if not notes:
        return Pattern.empty_pattern(group=group, pattern=pattern_idx)

    notes.sort(key=lambda x: x[0])
    # Quantize to 16 steps starting from the bar of the first note
    first_bar_tick = int(notes[0][0] // (tpb * 4)) * (tpb * 4)

    steps = [Step(pitch=DEFAULT_PITCH, gate="rest") for _ in range(16)]
    for idx, (s_tick, e_tick, midi_note, vel) in enumerate(notes):
        step_idx = int(round((s_tick - first_bar_tick) / step_ticks))
        if step_idx < 0 or step_idx >= 16:
            continue
        raw_pitch = clamp_pitch(midi_note - midi_offset)
        dur_steps = (e_tick - s_tick) / step_ticks
        accent = vel >= accent_threshold

        # Check if this note overlaps with the next note -> Slide
        slide = False
        if idx + 1 < len(notes):
            next_s_tick = notes[idx + 1][0]
            if e_tick > next_s_tick + 2:
                slide = True

        steps[step_idx] = Step(
            pitch=raw_pitch,
            gate="note",
            accent=accent,
            slide=slide,
        )

        # If note lasts across multiple steps (> 1.25 steps) without overlap retrigger, mark Ties
        tie_span = int(dur_steps - 0.15)
        for t in range(1, tie_span + 1):
            ti = step_idx + t
            if ti < 16 and steps[ti].gate == "rest":
                steps[ti] = Step(pitch=raw_pitch, gate="tie", accent=False, slide=False)

    pat = Pattern(group=group, pattern=pattern_idx, length=16, triplet=False, steps=steps)
    pat.sanitize_hardware_edge_cases()
    return pat
