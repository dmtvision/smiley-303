"""Unit tests for Behringer TD-3 & TD-3-MO SysEx, .seq, .syx, and .mid codecs."""

from acid303.models import Pattern, Step
from acid303.sysex import (
    _decode_nibble_bitmask,
    _encode_nibble_bitmask,
    build_config_set_messages,
    build_get_pattern,
    build_put_pattern,
    decode_seq_file,
    decode_syx_patterns,
    encode_seq_file,
    encode_syx_patterns,
    export_pattern_to_midi,
    import_pattern_from_midi,
    parse_config_sysex,
    parse_pattern_sysex,
    wrap_sysex,
)


def test_nibble_bitmask_matches_303patterns_examples():
    # Verified examples from 303patterns.com:
    # All rests -> 0x0F 0x0F 0x0F 0x0F
    assert _encode_nibble_bitmask([True] * 16) == [0x0F, 0x0F, 0x0F, 0x0F]

    # Un-rest only first step (step 0) -> 0x0F 0x0E 0x0F 0x0F
    bits = [True] * 16
    bits[0] = False
    assert _encode_nibble_bitmask(bits) == [0x0F, 0x0E, 0x0F, 0x0F]
    assert _decode_nibble_bitmask([0x0F, 0x0E, 0x0F, 0x0F]) == bits

    # Un-rest first step (0) AND last four steps (12, 13, 14, 15) -> 0x0F 0x0E 0x00 0x0F
    bits2 = [True] * 16
    bits2[0] = False
    for idx in (12, 13, 14, 15):
        bits2[idx] = False
    assert _encode_nibble_bitmask(bits2) == [0x0F, 0x0E, 0x00, 0x0F]
    assert _decode_nibble_bitmask([0x0F, 0x0E, 0x00, 0x0F]) == bits2


def test_sysex_pattern_frame_length_and_roundtrip():
    steps = [
        Step(pitch=0x18, gate="note", accent=True, slide=False),
        Step(pitch=0x24, gate="note", accent=False, slide=True),
        Step(pitch=0x30, gate="note", accent=True, slide=False),
        Step(pitch=0x18, gate="tie", accent=False, slide=False),
        Step(pitch=0x18, gate="rest", accent=False, slide=False),
    ] + [Step(pitch=0x1B, gate="note", accent=(i % 3 == 0), slide=(i % 4 == 0)) for i in range(11)]

    pat = Pattern(group=2, pattern=11, length=16, triplet=True, steps=steps)
    payload = build_put_pattern(pat)
    frame = wrap_sysex(payload)

    assert len(payload) == 121
    assert len(frame) == 123
    assert frame[0] == 0xF0 and frame[-1] == 0xF7
    assert list(frame[1:8]) == [0x00, 0x20, 0x32, 0x00, 0x01, 0x0A, 0x78]
    assert frame[8] == 2 and frame[9] == 11
    # Length 16 encoded as 0x01, 0x00 at offsets 0x6E..0x6F
    assert frame[0x6E] == 0x01 and frame[0x6F] == 0x00
    # Triplet ON at 0x6C..0x6D
    assert frame[0x6C] == 0x00 and frame[0x6D] == 0x01

    decoded = parse_pattern_sysex(frame)
    assert decoded is not None
    assert decoded.group == 2
    assert decoded.pattern == 11
    assert decoded.length == 16
    assert decoded.triplet is True
    assert decoded.hardware_signature() == pat.hardware_signature()


def test_high_c_top_bit_masked_cleanly_on_decode():
    pat = Pattern(group=0, pattern=0, length=4, steps=[Step(pitch=0x24, gate="note")] * 16)
    frame = bytearray(wrap_sysex(build_put_pattern(pat)))
    # Simulate TD-3 firmware setting top bit (0x80 -> msb |= 0x08) on step 0 high C
    frame[0x0C] = (0x24 >> 4) | 0x08
    frame[0x0D] = 0x24 & 0x0F
    decoded = parse_pattern_sysex(frame)
    assert decoded is not None
    assert decoded.steps[0].pitch == 0x24


def test_seq_146_bytes_td3_and_td3mo_roundtrip():
    pat = Pattern(
        group=1,
        pattern=3,
        length=12,
        triplet=False,
        steps=[Step(pitch=24 + (i % 12), gate="rest" if i % 4 == 3 else "note", accent=(i == 0), slide=(i == 1)) for i in range(16)],
    )
    seq_td3 = encode_seq_file(pat, device_model="TD-3", version="1.3.7")
    assert len(seq_td3) == 146

    dec_td3, model_td3 = decode_seq_file(seq_td3, group=1, pattern_idx=3)
    assert model_td3 == "TD-3"
    assert dec_td3.hardware_signature() == pat.hardware_signature()

    seq_mo = encode_seq_file(pat, device_model="TD-3-MO", version="1.3.7")
    dec_mo, model_mo = decode_seq_file(seq_mo, group=1, pattern_idx=3)
    assert model_mo == "TD-3-MO"
    assert dec_mo.hardware_signature() == pat.hardware_signature()


def test_multi_pattern_syx_and_midi_roundtrip():
    p1 = Pattern(group=0, pattern=0, length=16, steps=[Step(pitch=24, gate="note", accent=True, slide=True)] + [Step(pitch=36, gate="note")] * 15)
    p2 = Pattern(group=3, pattern=15, length=8, steps=[Step(pitch=19, gate="note")] * 8 + [Step(gate="rest")] * 8)
    blob = encode_syx_patterns([p1, p2])
    parsed = decode_syx_patterns(blob)
    assert len(parsed) == 2
    assert parsed[0].slot_id == "1A1"
    assert parsed[1].slot_id == "4B8"
    assert parsed[1].length == 8

    # MIDI export & import roundtrip preserves notes, accents, and slides
    mid_bytes = export_pattern_to_midi(p1, bpm=132, midi_offset=12, accent_velocity=115, normal_velocity=75)
    imported = import_pattern_from_midi(mid_bytes, group=0, pattern_idx=0, midi_offset=12, accent_threshold=96)
    assert imported.steps[0].gate == "note"
    assert imported.steps[0].pitch == 24
    assert imported.steps[0].accent is True
    assert imported.steps[0].slide is True
    assert imported.steps[1].pitch == 36


def test_config_sysex_parse_and_setters():
    # Simulated 0x76 config dump response
    raw = [
        0xF0, 0x00, 0x20, 0x32, 0x00, 0x01, 0x0A, 0x76,
        0x02,  # out ch 3
        0x04,  # in ch 5
        0x0E,  # transpose +2 (0x0C + 2)
        0x07,  # pitch bend 7
        0x01,  # key priority High
        0x01,  # multi trigger ON
        0x00,  # clock polarity Fall
        0x02,  # clock rate 24PPQ
        0x02,  # clock source USB
        0x64,  # accent threshold 100
        0xF7,
    ]
    cfg = parse_config_sysex(raw)
    assert cfg is not None
    assert cfg.midi_out_channel == 2
    assert cfg.midi_in_channel == 4
    assert cfg.midi_transpose == 2
    assert cfg.pitch_bend_range == 7
    assert cfg.key_priority == 1
    assert cfg.multi_trigger is True
    assert cfg.clock_polarity == 0
    assert cfg.clock_rate == 2
    assert cfg.clock_source == 2
    assert cfg.accent_velocity == 100

    msgs = build_config_set_messages(cfg)
    assert len(msgs) == 9
    assert msgs[-2][-2:] == [0x1B, 0x02]  # Clock source USB
    assert msgs[-1][-2:] == [0x1C, 100]   # Accent velocity 100

    req = build_get_pattern(3, 15)
    assert req == [0x00, 0x20, 0x32, 0x00, 0x01, 0x0A, 0x77, 3, 15]


def test_notes_are_stored_one_after_the_other_like_on_the_machine():
    # The TD-3 takes the next list entry for each step that starts a note; ties and rests take none.
    N, T, R = "note", "tie", "rest"
    steps = [Step(gate=R), Step(pitch=30, gate=N, accent=True), Step(gate=T), Step(gate=T, slide=True), Step(pitch=41, gate=N), Step(gate=R)]
    pat = Pattern(length=6, steps=steps + [Step(gate=R)] * 10)
    data = build_put_pattern(pat)[11:]
    pitches = [(data[i * 2] << 4) | data[i * 2 + 1] for i in range(16)]
    assert pitches == [30, 41] + [24] * 14
    assert data[32:64] == [0, 1] + [0] * 30  # accents
    assert data[64:96] == [0, 1] + [0] * 30  # slides: the one at the end of the tied note
    assert _decode_nibble_bitmask(data[102:106]) == [True, True, False, False] + [True] * 12  # 0 = tie
    assert _decode_nibble_bitmask(data[106:110]) == [True, False, False, False, False] + [True] * 11  # 1 = rest

    back = parse_pattern_sysex(build_put_pattern(pat))
    assert [s.gate for s in back.steps[:6]] == [R, N, T, T, N, R]
    assert [s.slide for s in back.steps[:6]] == [False, False, False, True, False, False]
    assert back.hardware_signature() == pat.hardware_signature()


def test_a_tie_with_no_note_to_hold_is_silent_when_read():
    data = build_put_pattern(Pattern(length=4, steps=[Step(pitch=30, gate="note")] * 16))
    data[11 + 102 + 1] = 0b1110  # step 1 becomes a tie, and nothing is playing yet
    assert [s.gate for s in parse_pattern_sysex(data).steps[:4]] == ["rest", "note", "note", "note"]
