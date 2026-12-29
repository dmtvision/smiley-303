"""Live MIDI note streaming: the TD-3 must never be left with a note held (stuck note)."""

import mido
import pytest

import acid303.midi_engine as midi_engine
from acid303.generator import generate_pattern
from acid303.midi_engine import MidiEngine
from acid303.models import Pattern, Step
from acid303.sysex import build_put_pattern


class _InlineThread:
    """Runs the engine's delayed slide note-off at once (same order: new Note On, then old Note Off)."""

    def __init__(self, target, args=(), daemon=None):
        self.target, self.args = target, args

    def start(self):
        self.target(*self.args)



class FakePort:
    def __init__(self):
        self.sent = []

    def send(self, msg):
        self.sent.append(msg)

    def close(self):
        pass


def _engine():
    eng = MidiEngine(on_event=lambda e: None)
    eng.shutdown()  # stop the background sequencer thread: steps are triggered by hand here
    port = FakePort()
    eng._out_port = port
    eng.simulated = False
    eng.connected = True
    return eng, port


def _play(eng, pat, loops=2):
    """Trigger every step like the sequencer does, servicing scheduled note-offs in between."""
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(midi_engine.threading, "Thread", _InlineThread)
        mp.setattr(midi_engine.time, "sleep", lambda s: None)
        _play_steps(eng, pat, loops)
    eng.stop_playback()


def _play_steps(eng, pat, loops):
    for _ in range(loops):
        for i in range(pat.length):
            if eng._pending_note_off_at is not None:
                _, note = eng._pending_note_off_at
                eng._pending_note_off_at = None
                eng._send_raw_msg(mido.Message("note_off", note=note, velocity=0))
                if eng._currently_sounding_note == note:
                    eng._currently_sounding_note = None
            eng._trigger_step(pat, i, 0.11, "midi")


def _check_balanced(sent):
    """Model a synth that counts key presses: every Note On needs exactly one Note Off."""
    held = {}
    for msg in sent:
        if msg.type == "note_on" and msg.velocity > 0:
            assert held.get(msg.note, 0) == 0, f"Note On {msg.note} sent while it is already held"
            held[msg.note] = 1
        elif msg.type == "note_off" or (msg.type == "note_on" and msg.velocity == 0):
            held[msg.note] = 0
    assert not any(held.values()), f"notes left held after stop: {held}"


def test_slide_into_same_pitch_does_not_leave_a_stuck_note():
    steps = [Step(pitch=21, gate="note", slide=True), Step(pitch=21, gate="note", accent=True)]
    steps += [Step(pitch=24, gate="note") for _ in range(14)]
    eng, port = _engine()
    _play(eng, Pattern(group=0, pattern=0, length=16, steps=steps))
    _check_balanced(port.sent)


def test_tie_then_slide_into_held_pitch_does_not_leave_a_stuck_note():
    steps = [
        Step(pitch=21, gate="note"),
        Step(pitch=21, gate="tie", slide=True),
        Step(pitch=21, gate="note"),
    ] + [Step(pitch=24, gate="rest") for _ in range(13)]
    eng, port = _engine()
    _play(eng, Pattern(group=0, pattern=0, length=16, steps=steps))
    _check_balanced(port.sent)


def test_generated_patterns_never_leave_stuck_notes():
    for genre in ("acid_techno", "acid_house", "psytrance_rolling"):
        for seed in range(40):
            pat = generate_pattern(genre_key=genre, root_note="A", scale_key="minor_pentatonic", chaos=0.35, seed=seed)
            eng, port = _engine()
            _play(eng, pat)
            _check_balanced(port.sent)


def test_stop_releases_every_note_the_engine_turned_on():
    eng, port = _engine()
    eng._send_raw_msg(mido.Message("note_on", note=40, velocity=90))
    eng._send_raw_msg(mido.Message("note_on", note=45, velocity=90))
    eng._currently_sounding_note = 45
    eng._playing = True
    eng.stop_playback()
    offs = {m.note for m in port.sent if m.type == "note_off"}
    assert {40, 45} <= offs


@pytest.mark.parametrize("triplet, steps_per_beat", [(False, 4), (True, 3)])
def test_step_speed_and_midi_clock_follow_the_tempo(triplet, steps_per_beat):
    # MIDI clock is always 24 pulses per beat, whatever the pattern: a triplet step lasts 8 of them.
    steps_at = []
    eng = MidiEngine(on_event=lambda e: steps_at.append(e["step_dur"]) if e["type"] == "step" else None)
    port = FakePort()
    eng._out_port, eng.simulated = port, False
    eng.set_transport_params(bpm=240, output_mode="synth", send_midi_clock=True)
    eng.set_live_pattern(Pattern(length=12, triplet=triplet, steps=[Step() for _ in range(16)]))
    eng.start_playback()
    deadline = midi_engine.time.perf_counter() + 3
    while len(steps_at) < 7 and midi_engine.time.perf_counter() < deadline:
        midi_engine.time.sleep(0.002)
    clocks = sum(m.type == "clock" for m in port.sent)
    eng.shutdown()
    assert steps_at[0] == pytest.approx(60 / 240 / steps_per_beat, abs=1e-3)
    assert clocks == pytest.approx(6 * 24 / steps_per_beat, abs=3)


class FakeTd3:
    """Answers pattern requests and writes like the machine does."""

    def __init__(self, refuse=False, forget=False):
        self.memory, self.refuse, self.forget, self.engine = {}, refuse, forget, None

    def send(self, msg):
        if msg.type != "sysex":
            return
        d = list(msg.data)
        if d[6] == 0x78:
            if not self.refuse and not self.forget:
                self.memory[(d[7], d[8])] = d
            self.engine._sysex_rx_queue.put(d[:6] + [0x01, 0x00, int(self.refuse)])
        elif d[6] == 0x77:
            empty = build_put_pattern(Pattern(group=d[7], pattern=d[8], steps=[Step(gate="rest") for _ in range(16)]))
            self.engine._sysex_rx_queue.put(self.memory.get((d[7], d[8]), empty))

    def close(self):
        pass


@pytest.mark.parametrize("trouble, message", [({}, None), ({"refuse": True}, "refused"), ({"forget": True}, "holds something else")])
def test_a_write_counts_only_when_the_td3_really_holds_it(trouble, message):
    eng, td3 = MidiEngine(), FakeTd3(**trouble)
    td3.engine, eng._out_port, eng._in_port, eng.simulated = eng, td3, td3, False
    pat = Pattern(group=1, pattern=2, steps=[Step(pitch=30, gate="note", slide=True), Step(gate="rest")] * 8)
    try:
        if message is None:
            assert eng.push_slots([pat]) == 1
            held = eng.read_device()
            assert len(held) == 64 and held["2A3"].hardware_signature() == pat.hardware_signature()
        else:
            with pytest.raises(midi_engine.TransferError, match=message):
                eng.push_slots([pat])
    finally:
        eng.shutdown()
