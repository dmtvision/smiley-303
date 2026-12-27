"""LIVE MOD: same maths in both editions, clean notes, and a TD-3 left as it was found."""

import json
from pathlib import Path

import mido
import pytest

from acid303 import modulation
from acid303.generator import generate_pattern
from acid303.midi_engine import MidiEngine
from test_midi_engine import _check_balanced, _engine, _play

# Also checked against web/js/mod_core.js by tests/test_web_modules.mjs.
VALUES = json.loads((Path(__file__).parent / "modulation_values.json").read_text())


def _lfo(target, shape="sine", rate=0.25, depth=100, on=True):
    return {"on": on, "target": target, "shape": shape, "rate": rate, "depth": depth}


def test_values_shared_with_the_web_edition():
    for shape, cycles, seed, want in VALUES["waves"]:
        assert modulation.wave(shape, cycles, seed) == pytest.approx(want, abs=1e-5)
    for lfos, bars, want in VALUES["continuous"]:
        assert modulation.continuous(lfos, bars) == pytest.approx(want, abs=1e-4)
    for lfos, bars, pitch, accent, want in VALUES["steps"]:
        got = modulation.apply_to_step(lfos, bars, pitch, accent)
        assert got[:2] == tuple(want[:2]) and got[2] == pytest.approx(want[2], abs=1e-5)


def test_invalid_settings_are_ignored():
    base = _lfo("cutoff")
    assert modulation.clean_lfo({"target": "volume", "shape": 3, "rate": "x", "depth": float("nan")}, base) == base
    assert modulation.clean_lfo("nonsense", base) == base
    got = modulation.clean_lfo({"rate": 99, "depth": -5}, base)
    assert (got["rate"], got["depth"]) == (16.0, 0)


def test_step_lfos_never_leave_stuck_notes():
    for seed in range(40):
        eng, port = _engine()
        eng.set_mod([_lfo("octave", "random", 0.0625), _lfo("gate", "triangle", 0.5)])
        pat = generate_pattern(genre_key="acid_techno", root_note="A", scale_key="minor_pentatonic", chaos=0.35, seed=seed)
        real, step = eng._trigger_step, iter(range(1000))

        def moving(*args):
            eng._mod_bars = next(step) / 16
            real(*args)

        eng._trigger_step = moving
        _play(eng, pat)
        _check_balanced(port.sent)


def _sent(port, kind):
    return [m for m in port.sent if m.type == kind and (kind != "control_change" or m.control == 74)]


def test_nothing_is_sent_until_modulation_is_used():
    eng, port = _engine()
    for i in range(10):
        eng._tick_mod(eng._mod_time + 0.05)
    assert not _sent(port, "pitchwheel") and not _sent(port, "control_change")


def test_pitch_and_cutoff_go_back_when_the_lfos_stop():
    eng, port = _engine()
    eng.hardware_config.pitch_bend_range = 2
    eng.set_mo_cc74(80)
    eng.set_mod([_lfo("pitch"), _lfo("cutoff", rate=0.5, depth=50)])
    for _ in range(40):
        eng._tick_mod(eng._mod_time + 0.05)
    bends = [m.pitch for m in _sent(port, "pitchwheel")]
    assert min(bends) == -8191 and max(bends) == 8191  # limited to the TD-3's bend range
    assert len({m.value for m in _sent(port, "control_change")}) > 5
    eng.set_mod([{"on": False}, {"on": False}])
    eng._tick_mod(eng._mod_time + 0.05)
    assert _sent(port, "pitchwheel")[-1].pitch == 0
    assert _sent(port, "control_change")[-1].value == 80


def test_plain_td3_gets_no_cutoff_and_transfers_are_not_disturbed():
    eng, port = _engine()
    eng.set_mod([_lfo("cutoff"), _lfo("pitch")])
    eng._transfer_active = True
    eng._tick_mod(eng._mod_time + 0.05)
    assert port.sent == []
    eng._transfer_active = False
    eng.device_model = "TD-3"
    eng._tick_mod(eng._mod_time + 0.05)
    assert _sent(port, "pitchwheel") and not _sent(port, "control_change")


def test_closing_the_app_releases_the_pitch():
    eng = MidiEngine(on_event=lambda e: None)
    port = type("Port", (), {"sent": None, "send": lambda self, m: self.sent.append(m), "close": lambda self: None})()
    port.sent = []
    eng._out_port, eng.simulated = port, False
    eng._send_bend(1.0)
    eng.shutdown()
    assert [m.pitch for m in port.sent if m.type == "pitchwheel"][-1] == 0
    assert isinstance(port.sent[0], mido.Message)
