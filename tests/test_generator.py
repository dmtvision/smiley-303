"""Unit tests for the Researched Acid Sequence Generator & Pattern Transforms."""

from acid303.generator import (
    GENRES,
    euclidean_rhythm,
    generate_pattern,
    generate_variation_arc,
    invert_pattern_pitch,
    mutate_pattern,
    polyrhythm_unroll,
    quantize_pattern_to_scale,
    randomize_lane,
    reverse_pattern,
    rotate_lane,
    shift_pattern,
    transpose_pattern,
)
from acid303.models import MAX_PITCH, MIN_PITCH, Pattern, Step


def test_all_12_genres_generate_valid_musical_patterns():
    assert len(GENRES) == 12
    for gkey in GENRES:
        pat = generate_pattern(genre_key=gkey, seed=1234)
        assert 1 <= pat.length <= 16
        assert not pat.is_empty(), f"Genre {gkey} produced empty pattern"
        for i, st in enumerate(pat.steps[: pat.length]):
            assert MIN_PITCH <= st.pitch <= MAX_PITCH
            if st.gate == "tie":
                assert i > 0 and pat.steps[i - 1].gate != "rest"


def test_psytrance_rolling_respects_kick_pocket():
    pat = generate_pattern(genre_key="psytrance_rolling", length=16, seed=99)
    for beat_step in (0, 4, 8, 12):
        assert pat.steps[beat_step].gate == "rest"
    # Off-beat rolling steps should be mostly populated
    rolling_notes = sum(1 for i in range(16) if i % 4 != 0 and pat.steps[i].gate == "note")
    assert rolling_notes >= 8


def test_locked_steps_preserved_on_generate_and_mutate():
    base = generate_pattern(genre_key="acid_house", length=16, seed=10)
    base.steps[0] = Step(pitch=0x18, gate="note", accent=True, slide=True, locked=True)
    base.steps[5] = Step(pitch=0x2B, gate="note", accent=False, slide=False, locked=True)

    regen = generate_pattern(genre_key="acid_techno", length=16, seed=20, existing=base)
    assert regen.steps[0].pitch == 0x18 and regen.steps[0].accent is True and regen.steps[0].locked is True
    assert regen.steps[5].pitch == 0x2B and regen.steps[5].locked is True

    mut = mutate_pattern(regen, amount=1.0, root_note="F", scale_key="phrygian", seed=30)
    assert mut.steps[0].pitch == 0x18 and mut.steps[0].locked is True
    assert mut.steps[5].pitch == 0x2B and mut.steps[5].locked is True


def test_generate_8_variation_arc():
    arc = generate_variation_arc(genre_key="acid_techno", root_note="F", group=1, section="B", seed=777)
    assert len(arc) == 8
    assert [p.slot_id for p in arc] == [f"2B{i}" for i in range(1, 9)]
    # Variations should not all be identical
    sigs = {p.hardware_signature() for p in arc}
    assert len(sigs) >= 5


def test_transforms_lane_rotation_polyrhythm_and_euclidean():
    euc = euclidean_rhythm(16, 5)
    assert len(euc) == 16 and sum(euc) == 5

    pat = Pattern(
        length=8,
        steps=[Step(pitch=24 + i, gate="note", accent=(i == 0), slide=(i == 1)) for i in range(8)]
        + [Step(gate="rest")] * 8,
    )
    shifted = shift_pattern(pat, 1)
    assert shifted.steps[1].pitch == 24 and shifted.steps[0].pitch == 31

    # Rotate ONLY accent lane; pitches must stay untouched!
    rot_acc = rotate_lane(pat, "accent", 2)
    assert rot_acc.steps[0].pitch == 24
    assert rot_acc.steps[2].accent is True and rot_acc.steps[0].accent is False

    rev = reverse_pattern(pat)
    assert rev.steps[0].pitch == 31 and rev.steps[7].pitch == 24

    tr = transpose_pattern(pat, 12)
    assert tr.steps[0].pitch == 36

    inv = invert_pattern_pitch(pat)
    assert inv.steps[0].pitch == 31

    quant = quantize_pattern_to_scale(pat, "C", "pentatonic_minor")
    for s in quant.steps[:8]:
        assert (s.pitch % 12) in (0, 3, 5, 7, 10)

    poly = polyrhythm_unroll(pat, pitch_cycle=5, rhythm_cycle=4)
    assert poly.length == 16

    rnd_sld = randomize_lane(pat, "slide", seed=42)
    assert rnd_sld.steps[0].pitch == 24
