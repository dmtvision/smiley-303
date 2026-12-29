"""Windows 1ms-Precision MIDI, SysEx & Live Sequencer Engine for Behringer TD-3 & TD-3-MO.

Implements every critical hardware & real-time engineering safeguard:
- Windows multimedia timer 1ms resolution (timeBeginPeriod(1)) + hybrid sleep/spin-wait loop
- Strict SysEx bus isolation: pauses MIDI Clock & flushes notes (CC 123) before SysEx I/O
- Request-response SysEx handshake with timeout & 3 retries on Pattern Pull (0x77)
- Configurable flash-write pacing (50-80ms) on Pattern Push (0x78)
- Live MIDI playback: Note-On-before-Note-Off overlap (~10ms) for Slides, continuous gate for Ties,
  dynamic Accent velocity computed from hardware Accent Threshold (0x11), stuck-note guard
- Decoupled MIDI Clock Transport vs Live MIDI Note streaming (prevents double-triggering)
- Hardware Scratch-Slot Audition Mode (writes to 4B8 & triggers internal HW sequencer via MIDI Clock)
- TD-3-MO CC 74 Filter Cutoff controller (deduplicated & rate-limited)
- LIVE MOD: two tempo-synced LFOs on cutoff, pitch bend, accents, note length, octave (modulation.py)
- Built-in Virtual TD-3-MO Simulator so the entire app works cleanly even without hardware plugged in
"""

from __future__ import annotations

import collections
import ctypes
import queue
import sys
import threading
import time
from typing import Any, Callable, Deque, Dict, List, Optional, Sequence, Set, Tuple

import mido

from . import modulation
from .generator import generate_pattern, generate_variation_arc
from .models import (
    Bank64,
    DeviceModel,
    HardwareConfig,
    Pattern,
    all_slot_ids,
    gp_from_slot_id,
)
from .sysex import (
    CMD_ACK,
    CMD_CONFIG_RESP,
    CMD_FIRMWARE_RESP,
    CMD_PRODUCT_NAME_RESP,
    CMD_PUT_PATTERN,
    TD3_DEFAULT_MODEL_ID,
    build_config_set_messages,
    build_get_config,
    build_get_firmware,
    build_get_pattern,
    build_get_product_name,
    build_put_pattern,
    parse_config_sysex,
    parse_firmware_sysex,
    parse_pattern_sysex,
    parse_product_name_sysex,
)

# Windows 1ms multimedia timer helpers
_WINMM = ctypes.windll.winmm if sys.platform == "win32" else None


def _begin_high_res_timer() -> None:
    if _WINMM is not None:
        try:
            _WINMM.timeBeginPeriod(1)
        except Exception:
            pass


def _end_high_res_timer() -> None:
    if _WINMM is not None:
        try:
            _WINMM.timeEndPeriod(1)
        except Exception:
            pass


def _precise_sleep_until(target_perf: float) -> None:
    """Hybrid sleep + perf_counter spin-wait for sub-millisecond MIDI clock accuracy on Windows."""
    while True:
        remaining = target_perf - time.perf_counter()
        if remaining <= 0:
            return
        if remaining > 0.0025:
            time.sleep(min(remaining - 0.0018, 0.004))
        else:
            # Tight spin for final ~2ms
            while time.perf_counter() < target_perf:
                pass
            return


def build_starter_bank() -> Bank64:
    """Create a rich starter 64-slot bank showcasing iconic acid styles across Groups 1-4."""
    bank = Bank64(device_model="TD-3-MO", firmware="1.3.7")
    # Group 1A: Acid House 8-variation performance arc (1A1..1A8)
    for pat in generate_variation_arc("acid_house", root_note="A", group=0, section="A", seed=30301):
        bank.set(pat.slot_id, pat)
    # Group 1B: Acid Techno 8-variation performance arc (1B1..1B8)
    for pat in generate_variation_arc("acid_techno", root_note="F", group=0, section="B", seed=30302):
        bank.set(pat.slot_id, pat)
    # Group 2A: Showcase of diverse genres (2A1..2A8)
    showcase = [
        ("deep_techno", "D", 401),
        ("psytrance_rolling", "F", 402),
        ("psytrance_goa", "E", 403),
        ("electro", "C", 404),
        ("hard_techno", "F#", 405),
        ("minimal", "G", 406),
        ("acid_trance", "A", 407),
        ("ebm_industrial", "D", 408),
    ]
    for idx, (gkey, root, sd) in enumerate(showcase):
        p = generate_pattern(gkey, root_note=root, seed=sd, group=1, pattern_idx=idx)
        bank.set(p.slot_id, p)
    # Group 2B: Rave & Dub Techno quick seeds (2B1..2B4), rest empty for user creativity
    for idx, (gkey, root, sd) in enumerate(
        [("rave_breakbeat", "E", 501), ("dub_techno", "C", 502), ("acid_house", "C", 503), ("psytrance_rolling", "G", 504)]
    ):
        p = generate_pattern(gkey, root_note=root, seed=sd, group=1, pattern_idx=8 + idx)
        bank.set(p.slot_id, p)
    return bank


class TransferError(RuntimeError):
    """A transfer to the TD-3 stopped part-way. `written` = slots written before it stopped."""

    def __init__(self, message: str, written: int = 0) -> None:
        super().__init__(message)
        self.written = written


class TransferCancelled(RuntimeError):
    """The user cancelled a read: whatever was read so far must not replace anything."""


class MidiEngine:
    """Thread-safe hardware/simulator MIDI + SysEx + Live Sequencer controller."""

    def __init__(
        self,
        on_event: Optional[Callable[[Dict[str, Any]], None]] = None,
    ) -> None:
        self._on_event = on_event
        self._lock = threading.RLock()
        self._sysex_io_lock = threading.RLock()  # a write reads the slot back while it holds the lock

        # MIDI connection state
        self.simulated: bool = True
        self.connected: bool = True
        self.in_port_name: str = ""
        self.out_port_name: str = ""
        self.device_model: DeviceModel = "TD-3-MO"
        self.firmware: str = "1.3.7-SIM"
        self.model_id: int = TD3_DEFAULT_MODEL_ID
        self.last_error: str = ""
        self.sysex_pacing_ms: int = 65  # Flash-write safe pacing (50-80ms)
        self.live_midi_offset: int = 12  # Maps raw 0x18 (C2) -> MIDI 36 (C2)

        self._in_port: Optional[mido.ports.BaseInput] = None
        self._out_port: Optional[mido.ports.BaseOutput] = None

        # Virtual simulator hardware memory (used when simulated=True)
        self.sim_bank: Bank64 = build_starter_bank()
        self.hardware_config: HardwareConfig = HardwareConfig(
            midi_out_channel=0,
            midi_in_channel=0,
            clock_source=0,  # Internal (safe when unplugged!)
            accent_velocity=96,
        )

        # Incoming SysEx response queue (fed by MIDI input callback)
        self._sysex_rx_queue: "queue.Queue[List[int]]" = queue.Queue()

        # Live MIDI/SysEx Monitor ring buffer
        self._monitor: Deque[Dict[str, Any]] = collections.deque(maxlen=250)

        # Live Sequencer & Clock state
        self._playing: bool = False
        self._bpm: float = 128.0
        self._swing: float = 0.50  # 0.50 = straight, up to 0.66
        self._output_mode: str = "both"  # 'synth' | 'midi' | 'both' | 'hw_scratch'
        self._send_midi_clock: bool = False  # Decoupled from live MIDI notes!
        self._live_pattern: Pattern = self.sim_bank.get("1A1").clone()
        self._pattern_chain: List[Pattern] = []
        self._chain_index: int = 0
        self._current_step: int = -1
        self._currently_sounding_note: Optional[int] = None
        self._pending_note_off_at: Optional[Tuple[float, int]] = None
        # Notes we sent a Note On for and not yet a Note Off (see _send_raw_msg / _flush_all_notes).
        self._held_notes: Set[int] = set()

        # LIVE MOD: two LFOs (see modulation.py) + the CC 74 cutoff they move around
        self._lfos: List[Dict[str, Any]] = modulation.default_lfos()
        self._cc74_value: int = 64  # slider position (centre of a cutoff LFO)
        self._cc74_last_sent: int = -1
        self._cc74_used: bool = False  # never send CC 74 before the slider or an LFO is used
        self._bend_last_sent: int = 0
        self._mod_active: bool = False
        self._mod_last_tick: float = 0.0
        # Song position in bars (4 beats) at a given time; 0 = the last PLAY.
        self._mod_bars: float = 0.0
        self._mod_time: float = time.perf_counter()

        # SysEx bulk transfer cancellation flag
        self._transfer_cancel = threading.Event()
        self._transfer_active = False

        # Background engine thread
        self._stop_event = threading.Event()
        self._seq_thread = threading.Thread(target=self._engine_loop, name="SMILEY303-MIDI", daemon=True)
        self._seq_thread.start()

    # ------------------------------------------------------------------
    # Event & Monitor Helpers
    # ------------------------------------------------------------------

    def _emit(self, payload: Dict[str, Any]) -> None:
        if self._on_event is not None:
            try:
                self._on_event(payload)
            except Exception:
                pass

    def _log_midi(self, direction: str, kind: str, summary: str, raw_hex: str = "") -> None:
        entry = {
            "ts": round(time.time(), 3),
            "dir": direction,
            "kind": kind,
            "summary": summary,
            "hex": raw_hex[:120],
        }
        self._monitor.append(entry)
        self._emit({"type": "midi_log", "entry": entry})

    def get_monitor_log(self, limit: int = 100) -> List[Dict[str, Any]]:
        items = list(self._monitor)
        return items[-max(1, min(250, limit)) :]

    # ------------------------------------------------------------------
    # Port Discovery & Connection
    # ------------------------------------------------------------------

    @staticmethod
    def list_ports() -> Dict[str, Any]:
        try:
            inputs = mido.get_input_names()
            outputs = mido.get_output_names()
        except Exception as exc:
            return {"inputs": [], "outputs": [], "detected_td3": None, "error": str(exc)}

        td3_in = next((p for p in inputs if "td-3" in p.lower() or "td3" in p.lower()), None)
        td3_out = next((p for p in outputs if "td-3" in p.lower() or "td3" in p.lower()), None)
        return {
            "inputs": inputs,
            "outputs": outputs,
            "detected_td3": {"input": td3_in, "output": td3_out} if (td3_in or td3_out) else None,
            "error": "",
        }

    def get_status(self) -> Dict[str, Any]:
        with self._lock:
            return {
                "connected": self.connected,
                "simulated": self.simulated,
                "in_port": self.in_port_name,
                "out_port": self.out_port_name,
                "device_model": self.device_model,
                "firmware": self.firmware,
                "model_id": self.model_id,
                "last_error": self.last_error,
                "sysex_pacing_ms": self.sysex_pacing_ms,
                "live_midi_offset": self.live_midi_offset,
                "playing": self._playing,
                "bpm": self._bpm,
                "swing": self._swing,
                "output_mode": self._output_mode,
                "send_midi_clock": self._send_midi_clock,
                "current_step": self._current_step,
                "transfer_active": self._transfer_active,
                "config": self.hardware_config.to_dict(),
                "mod": self.get_mod(),
            }

    def connect(
        self,
        in_port: Optional[str] = None,
        out_port: Optional[str] = None,
        simulate: bool = False,
        device_model: Optional[DeviceModel] = None,
    ) -> Dict[str, Any]:
        """Connect to real TD-3 / TD-3-MO USB MIDI ports or switch to Virtual Simulator."""
        self.stop_playback()
        with self._lock:
            self._release_mod()
            self._close_ports_locked()
            self.last_error = ""

            if simulate:
                self.simulated = True
                self.connected = True
                self.in_port_name = "Virtual TD-3-MO (SIM)"
                self.out_port_name = "Virtual TD-3-MO (SIM)"
                if device_model in ("TD-3", "TD-3-MO"):
                    self.device_model = device_model
                else:
                    self.device_model = "TD-3-MO"
                self.firmware = "1.3.7-SIM"
                self._log_midi("SYS", "INFO", f"Connected to {self.device_model} Virtual Simulator")
                status = self.get_status()
                self._emit({"type": "status", "status": status})
                return status

            # Auto-detect TD-3 ports if omitted
            ports = self.list_ports()
            det = ports.get("detected_td3") or {}
            chosen_in = in_port or det.get("input") or ""
            chosen_out = out_port or det.get("output") or ""

            if not chosen_out:
                self.simulated = False
                self.connected = False
                self.last_error = "No TD-3 / TD-3-MO MIDI output port found. Connect via USB or use Simulator mode."
                status = self.get_status()
                self._emit({"type": "status", "status": status})
                return status

            try:
                self._out_port = mido.open_output(chosen_out)
                if chosen_in:
                    self._in_port = mido.open_input(chosen_in, callback=self._on_midi_input)
            except Exception as exc:
                self._close_ports_locked()
                self.simulated = False
                self.connected = False
                self.last_error = (
                    f"MIDI port busy or unavailable ({exc}). "
                    "Close SynthTribe, Ableton Live, or any browser tab holding the TD-3 USB port."
                )
                self._log_midi("SYS", "ERROR", self.last_error)
                status = self.get_status()
                self._emit({"type": "status", "status": status})
                return status

            self.simulated = False
            self.connected = True
            self.in_port_name = chosen_in
            self.out_port_name = chosen_out
            if device_model in ("TD-3", "TD-3-MO"):
                self.device_model = device_model
            elif "mo" in chosen_out.lower():
                self.device_model = "TD-3-MO"
            else:
                self.device_model = "TD-3"

            self._log_midi("SYS", "INFO", f"Opened USB MIDI OUT={chosen_out} IN={chosen_in or '(none)'}")

        # Query device identity, firmware & hardware config over SysEx (non-fatal if no reply)
        self.identify_hardware()
        status = self.get_status()
        self._emit({"type": "status", "status": status})
        return status

    def _close_ports_locked(self) -> None:
        if self._in_port is not None:
            try:
                self._in_port.close()
            except Exception:
                pass
            self._in_port = None
        if self._out_port is not None:
            try:
                self._out_port.close()
            except Exception:
                pass
            self._out_port = None

    def shutdown(self) -> None:
        self.stop_playback()
        self._stop_event.set()
        self._seq_thread.join(timeout=0.5)
        with self._lock:
            self._release_mod()
            self._close_ports_locked()

    # ------------------------------------------------------------------
    # Low-Level MIDI I/O
    # ------------------------------------------------------------------

    def _on_midi_input(self, msg: mido.Message) -> None:
        if msg.type == "sysex":
            data = list(msg.data)
            self._sysex_rx_queue.put(data)
            hex_str = " ".join(f"{b:02X}" for b in data[:20])
            self._log_midi("RX", "SYSEX", f"SysEx ({len(data)}B)", hex_str)
        elif msg.type in ("note_on", "note_off"):
            self._log_midi("RX", msg.type.upper(), f"Note {msg.note} vel={msg.velocity} ch={msg.channel + 1}")
            self._emit({
                "type": "midi_in_note",
                "msg_type": msg.type,
                "note": msg.note,
                "velocity": msg.velocity,
                "channel": msg.channel,
            })

    def _send_raw_msg(self, msg: mido.Message) -> bool:
        """Send one message. Returns False if it could not be sent (no port, TD-3 unplugged...)."""
        if self.simulated:
            return True
        port = self._out_port
        if port is None:
            return False
        try:
            port.send(msg)
        except Exception as exc:
            self.last_error = f"MIDI send error: {exc}"
            return False
        if msg.type == "note_on" and msg.velocity > 0:
            self._held_notes.add(msg.note)
        elif msg.type in ("note_on", "note_off"):
            self._held_notes.discard(msg.note)
        return True

    def _send_sysex(self, payload: Sequence[int], summary: str = "") -> bool:
        hex_str = " ".join(f"{b:02X}" for b in payload[:20])
        self._log_midi("TX", "SYSEX", summary or f"SysEx ({len(payload)}B)", hex_str)
        if self.simulated:
            return True
        return self._send_raw_msg(mido.Message("sysex", data=list(payload)))

    def _drain_sysex_rx(self) -> None:
        while True:
            try:
                self._sysex_rx_queue.get_nowait()
            except queue.Empty:
                break

    def _wait_sysex_reply(
        self,
        predicate: Callable[[List[int]], bool],
        timeout: float = 0.55,
    ) -> Optional[List[int]]:
        deadline = time.perf_counter() + timeout
        while True:
            rem = deadline - time.perf_counter()
            if rem <= 0:
                return None
            try:
                data = self._sysex_rx_queue.get(timeout=min(0.05, rem))
                if predicate(data):
                    return data
            except queue.Empty:
                continue

    def _flush_all_notes(self) -> None:
        # Release every note we turned on, one by one: the TD-3 does not seem to act on
        # "All Notes Off" (CC 123) alone, and a note left held makes every following note
        # legato (no new attack), so the TD-3 goes silent.
        ch = self.hardware_config.midi_in_channel & 0x0F
        held = set(self._held_notes)
        if self._currently_sounding_note is not None:
            held.add(self._currently_sounding_note)
        for note in sorted(held):
            self._send_raw_msg(mido.Message("note_off", note=note, velocity=0, channel=ch))
        self._currently_sounding_note = None
        self._pending_note_off_at = None
        self._send_raw_msg(mido.Message("control_change", control=123, value=0, channel=ch))

    # ------------------------------------------------------------------
    # SysEx Device Identification & Hardware Configuration
    # ------------------------------------------------------------------

    def identify_hardware(self) -> Dict[str, Any]:
        """Query Product Name (0x06), Firmware (0x08 00), and Config (0x75)."""
        if self.simulated:
            return {
                "device_model": self.device_model,
                "firmware": self.firmware,
                "config": self.hardware_config.to_dict(),
            }

        was_playing = self._playing
        if was_playing:
            self.stop_playback()

        with self._sysex_io_lock:
            self._flush_all_notes()
            self._drain_sysex_rx()

            # 1. Product Name (note: TD-3-MO firmware replies "TD-3" to 0x06, so keep MO if port name says MO!)
            self._send_sysex(build_get_product_name(self.model_id), "Get Product Name (0x06)")
            reply = self._wait_sysex_reply(lambda d: len(d) > 7 and d[6] == CMD_PRODUCT_NAME_RESP, timeout=0.4)
            if reply:
                pname = parse_product_name_sysex(reply)
                if pname:
                    port_is_mo = "mo" in self.out_port_name.lower() or "mo" in self.in_port_name.lower()
                    self.device_model = "TD-3-MO" if ("MO" in pname.upper() or port_is_mo) else "TD-3"

            # 2. Firmware
            self._send_sysex(build_get_firmware(self.model_id), "Get Firmware (0x08)")
            fw_reply = self._wait_sysex_reply(lambda d: len(d) > 7 and d[6] == CMD_FIRMWARE_RESP, timeout=0.4)
            if fw_reply:
                fw = parse_firmware_sysex(fw_reply)
                if fw:
                    self.firmware = fw

            # 3. Config
            self._send_sysex(build_get_config(self.model_id), "Get Config (0x75)")
            cfg_reply = self._wait_sysex_reply(lambda d: len(d) > 16 and d[6] == CMD_CONFIG_RESP, timeout=0.5)
            if cfg_reply:
                cfg = parse_config_sysex(cfg_reply)
                if cfg:
                    self.hardware_config = cfg

        return {
            "device_model": self.device_model,
            "firmware": self.firmware,
            "config": self.hardware_config.to_dict(),
        }

    def read_config(self) -> HardwareConfig:
        if self.simulated:
            self._log_midi("RX", "SYSEX", "Config Dump (SIM)")
            return self.hardware_config
        self.identify_hardware()
        return self.hardware_config

    def set_clock_source(self, source: int) -> int:
        """Quick 1-click Clock Source switch: 0=Internal, 1=MIDI DIN, 2=MIDI USB, 3=Trigger."""
        from .sysex import CMD_SET_CLOCK_SOURCE, sysex_header

        src = max(0, min(3, int(source)))
        with self._sysex_io_lock:
            self._send_sysex(sysex_header(self.model_id) + [CMD_SET_CLOCK_SOURCE, src], f"Set Clock Source={src}")
            self.hardware_config.clock_source = src
            if self.simulated:
                self.sim_bank.config.clock_source = src
        status = self.get_status()
        self._emit({"type": "status", "status": status})
        return src

    def write_config(self, cfg: HardwareConfig) -> HardwareConfig:
        was_playing = self._playing
        if was_playing:
            self.stop_playback()
        with self._sysex_io_lock:
            self._flush_all_notes()
            msgs = build_config_set_messages(cfg, model_id=self.model_id)
            for idx, m in enumerate(msgs):
                self._send_sysex(m, f"Set Config #{idx + 1}")
                if not self.simulated:
                    time.sleep(0.03)
            self.hardware_config = cfg
            if self.simulated:
                self.sim_bank.config = cfg
        status = self.get_status()
        self._emit({"type": "status", "status": status})
        return self.hardware_config

    # ------------------------------------------------------------------
    # Pattern Pull (0x77) & Push (0x78) with Bus Isolation, Handshake & Pacing
    # ------------------------------------------------------------------

    def pull_pattern(self, slot_id: str, retries: int = 3) -> Pattern:
        """Read a single pattern from hardware (or simulator) with strict handshake."""
        group, pat_idx = gp_from_slot_id(slot_id)
        if self.simulated:
            pat = self.sim_bank.get(slot_id).clone()
            self._log_midi("RX", "SYSEX", f"Pull {slot_id} (SIM)")
            return pat

        with self._sysex_io_lock:
            self._flush_all_notes()
            req = build_get_pattern(group, pat_idx, model_id=self.model_id)
            for attempt in range(1, max(1, retries) + 1):
                self._drain_sysex_rx()
                self._send_sysex(req, f"Pull {slot_id} (try {attempt})")
                reply = self._wait_sysex_reply(
                    lambda d: len(d) >= 121
                    and d[6] == CMD_PUT_PATTERN
                    and (d[7] & 0x03) == group
                    and (d[8] & 0x0F) == pat_idx,
                    timeout=0.55,
                )
                if reply is not None:
                    parsed = parse_pattern_sysex(reply)
                    if parsed is not None:
                        return parsed
            raise TimeoutError(
                f"TD-3 did not respond to pattern pull for {slot_id} after {retries} attempts. "
                "Verify USB cable and that SynthTribe is closed."
            )

    def push_pattern(self, pattern: Pattern) -> None:
        """Write a single pattern to hardware (or simulator) with flash-safe pacing."""
        pat = pattern.clone()
        pat.sanitize_hardware_edge_cases()
        if self.simulated:
            self.sim_bank.set(pat.slot_id, pat)
            self._log_midi("TX", "SYSEX", f"Push {pat.slot_id} (SIM)")
            return

        with self._sysex_io_lock:
            self._flush_all_notes()
            payload = build_put_pattern(pat, model_id=self.model_id)
            self._drain_sysex_rx()
            if not self._send_sysex(payload, f"Push {pat.slot_id}"):
                raise TransferError(
                    f"Could not write {pat.slot_id}: the TD-3 is not reachable (unplugged or port closed). "
                    "Check the USB cable, then reconnect from the device pill."
                )
            can_read = self._in_port is not None
            reply = self._wait_sysex_reply(lambda d: len(d) >= 9 and d[6] == CMD_ACK, timeout=0.4) if can_read else None
            if reply is not None and reply[8] != 0:
                raise TransferError(f"The TD-3 refused to write {pat.slot_id}.")
            if reply is None:
                time.sleep(max(0.03, self.sysex_pacing_ms / 1000.0))
            if not can_read:
                return  # nothing to check with
            # Read the slot back: "written" on the screen must mean that the TD-3 really holds it.
            try:
                stored = self.pull_pattern(pat.slot_id)
            except TimeoutError as exc:
                raise TransferError(f"{pat.slot_id} was sent but could not be checked. {exc}") from exc
            if stored.hardware_signature() != pat.hardware_signature():
                raise TransferError(f"{pat.slot_id} was sent, but the TD-3 holds something else. Try again.")

    def read_device(self) -> Dict[str, Pattern]:
        """What the TD-3 holds in all 64 slots (read only, about 1/4 s). Stops playback."""
        self.stop_playback()
        if not self.simulated and self._in_port is None:
            return {}
        self._transfer_active = True
        try:
            return {sid: self.pull_pattern(sid) for sid in all_slot_ids()}
        finally:
            self._transfer_active = False

    def pull_all_64(self, progress_cb: Optional[Callable[[int, int, str], None]] = None) -> Bank64:
        """Pull all 64 patterns + hardware config cleanly with bus isolation & progress."""
        self.stop_playback()
        self._transfer_cancel.clear()
        self._transfer_active = True
        slots = all_slot_ids()
        bank = Bank64(device_model=self.device_model, firmware=self.firmware)
        try:
            bank.config = self.read_config()
            for idx, sid in enumerate(slots):
                if self._transfer_cancel.is_set():
                    raise TransferCancelled(f"Pull cancelled after {idx} of {len(slots)} slots.")
                pat = self.pull_pattern(sid)
                bank.set(sid, pat)
                if progress_cb:
                    progress_cb(idx + 1, len(slots), sid)
                self._emit({"type": "transfer", "op": "pull", "done": idx + 1, "total": len(slots), "slot_id": sid})
                if self.simulated:
                    time.sleep(0.008)  # Crisp visual progress feedback even in sim
            return bank
        finally:
            self._transfer_active = False
            self._emit({"type": "transfer_done", "op": "pull", "cancelled": self._transfer_cancel.is_set()})

    def read_slots(self, slot_ids: Sequence[str]) -> Dict[str, Pattern]:
        """Read some slots from the TD-3, e.g. to back up what a push is about to overwrite."""
        self.stop_playback()
        self._transfer_cancel.clear()
        self._transfer_active = True
        out: Dict[str, Pattern] = {}
        try:
            for idx, sid in enumerate(slot_ids):
                if self._transfer_cancel.is_set():
                    raise TransferCancelled("Cancelled before writing: nothing was changed on the TD-3.")
                out[sid] = self.pull_pattern(sid)
                self._emit({"type": "transfer", "op": "backup", "done": idx + 1, "total": len(slot_ids), "slot_id": sid})
            return out
        finally:
            self._transfer_active = False
            self._emit({"type": "transfer_done", "op": "backup", "cancelled": self._transfer_cancel.is_set()})

    def push_slots(
        self,
        patterns: Sequence[Pattern],
        progress_cb: Optional[Callable[[int, int, str], None]] = None,
    ) -> int:
        """Push selected or all 64 patterns to hardware with flash-safe pacing."""
        self.stop_playback()
        self._transfer_cancel.clear()
        self._transfer_active = True
        written = 0
        total = len(patterns)
        try:
            for idx, pat in enumerate(patterns):
                if self._transfer_cancel.is_set():
                    break
                try:
                    self.push_pattern(pat)
                except TransferError as exc:
                    raise TransferError(f"{exc} {written} of {total} slot(s) were written before that.", written) from exc
                written += 1
                if progress_cb:
                    progress_cb(idx + 1, total, pat.slot_id)
                self._emit({"type": "transfer", "op": "push", "done": idx + 1, "total": total, "slot_id": pat.slot_id})
                if self.simulated:
                    time.sleep(0.008)
            return written
        finally:
            self._transfer_active = False
            self._emit({"type": "transfer_done", "op": "push", "written": written, "cancelled": self._transfer_cancel.is_set()})

    def cancel_transfer(self) -> None:
        self._transfer_cancel.set()

    # ------------------------------------------------------------------
    # Live Sequencer & Transport Controls
    # ------------------------------------------------------------------

    def set_live_pattern(self, pattern: Pattern) -> None:
        with self._lock:
            self._live_pattern = pattern.clone()

    def refresh_chain(self, bank: Bank64) -> None:
        """Take over edits made to patterns that are already queued in the live chain."""
        with self._lock:
            self._pattern_chain = [bank.get(p.slot_id).clone() for p in self._pattern_chain]

    def set_pattern_chain(self, patterns: Sequence[Pattern]) -> None:
        with self._lock:
            self._pattern_chain = [p.clone() for p in patterns]
            self._chain_index = 0

    def set_transport_params(
        self,
        bpm: Optional[float] = None,
        swing: Optional[float] = None,
        output_mode: Optional[str] = None,
        send_midi_clock: Optional[bool] = None,
        live_midi_offset: Optional[int] = None,
        sysex_pacing_ms: Optional[int] = None,
    ) -> Dict[str, Any]:
        if self._output_mode == "hw_scratch" and output_mode in ("synth", "midi", "both"):
            self.stop_playback()
        with self._lock:
            if bpm is not None:
                self._bpm = max(40.0, min(240.0, float(bpm)))
            if swing is not None:
                self._swing = max(0.50, min(0.66, float(swing)))
            if output_mode in ("synth", "midi", "both", "hw_scratch"):
                # The clock only drives the TD-3's own sequencer: back to live notes, switch it off.
                if self._output_mode == "hw_scratch" and output_mode != "hw_scratch":
                    self._send_midi_clock = False
                self._output_mode = output_mode
                # Automatically prevent double-triggering:
                # hw_scratch uses internal sequencer via MIDI Clock, while midi/both streams notes
                if output_mode == "hw_scratch":
                    self._send_midi_clock = True
            if send_midi_clock is not None:
                self._send_midi_clock = bool(send_midi_clock)
            if live_midi_offset is not None:
                self.live_midi_offset = max(-24, min(36, int(live_midi_offset)))
            if sysex_pacing_ms is not None:
                self.sysex_pacing_ms = max(20, min(200, int(sysex_pacing_ms)))
        status = self.get_status()
        self._emit({"type": "status", "status": status})
        return status

    def start_playback(self) -> None:
        with self._lock:
            if self._playing:
                return
            self._current_step = -1
            self._chain_index = 0
            self._playing = True
            if self._send_midi_clock:
                self._send_raw_msg(mido.Message("start"))
                self._log_midi("TX", "CLOCK", "MIDI Start (0xFA)")
        self._emit({"type": "transport", "playing": True, "bpm": self._bpm})

    def stop_playback(self) -> None:
        with self._lock:
            was = self._playing
            self._playing = False
            self._current_step = -1
            if was and self._send_midi_clock:
                self._send_raw_msg(mido.Message("stop"))
                self._log_midi("TX", "CLOCK", "MIDI Stop (0xFC)")
            self._flush_all_notes()
        if was:
            self._emit({"type": "transport", "playing": False, "step": -1})

    def preview_single_note(self, pitch: int, accent: bool = False, duration_ms: int = 180) -> None:
        """Audition a single note on hardware MIDI immediately."""
        if self._output_mode not in ("midi", "both"):
            return
        ch = self.hardware_config.midi_in_channel & 0x0F
        midi_note = max(0, min(127, int(pitch) + self.live_midi_offset))
        if midi_note in self._held_notes:
            return  # already sounding (sequencer): a second Note On would leave it stuck
        acc_vel, norm_vel = self._compute_velocities()
        vel = acc_vel if accent else norm_vel
        self._send_raw_msg(mido.Message("note_on", note=midi_note, velocity=vel, channel=ch))

        def _off() -> None:
            time.sleep(max(0.05, duration_ms / 1000.0))
            self._send_raw_msg(mido.Message("note_off", note=midi_note, velocity=0, channel=ch))

        threading.Thread(target=_off, daemon=True).start()

    # ------------------------------------------------------------------
    # LIVE MOD: CC 74 filter cutoff (TD-3-MO) and the two LFOs
    # ------------------------------------------------------------------

    def get_mod(self) -> Dict[str, Any]:
        return {"cutoff": self._cc74_value, "lfos": [dict(lfo) for lfo in self._lfos]}

    def set_mod(self, patches: Sequence[Any]) -> Dict[str, Any]:
        """Change some settings of LFO 1 and/or 2, e.g. ``[{}, {"on": True, "target": "pitch"}]``."""
        with self._lock:
            patches = list(patches)[: len(self._lfos)] + [None] * (len(self._lfos) - len(patches))
            self._lfos = [modulation.clean_lfo(p, lfo) for p, lfo in zip(patches, self._lfos)]
            return self.get_mod()

    def set_mo_cc74(self, value: int, force: bool = False) -> int:
        """Move the cutoff. The engine thread sends it (rate-limited), or at once with `force`."""
        with self._lock:
            self._cc74_value = max(0, min(127, int(value)))
            self._cc74_used = True
            if force:
                self._send_cutoff(self._cc74_value)
            return self._cc74_value

    def _send_cutoff(self, value: float) -> int:
        val = max(0, min(127, int(round(value))))
        if val != self._cc74_last_sent and self.device_model == "TD-3-MO":
            ch = self.hardware_config.midi_in_channel & 0x0F
            if self._send_raw_msg(mido.Message("control_change", control=74, value=val, channel=ch)):
                self._cc74_last_sent = val
        return val

    def _send_bend(self, semitones: float) -> None:
        """Pitch bend, limited to the bend range set in the TD-3 (0 = the TD-3 ignores bend)."""
        bend_range = self.hardware_config.pitch_bend_range
        bend = int(round(semitones / bend_range * 8191)) if bend_range > 0 else 0
        bend = max(-8191, min(8191, bend))
        if bend != self._bend_last_sent:
            ch = self.hardware_config.midi_in_channel & 0x0F
            if self._send_raw_msg(mido.Message("pitchwheel", pitch=bend, channel=ch)):
                self._bend_last_sent = bend

    def _release_mod(self) -> None:
        """Leave the TD-3 as it was: no pitch bend, cutoff back on the slider position."""
        with self._lock:
            self._send_bend(0.0)
            if self._cc74_used and self._cc74_last_sent >= 0:
                self._send_cutoff(self._cc74_value)
            # A machine connected next has received nothing yet.
            self._cc74_last_sent = -1
            self._bend_last_sent = 0

    def _mod_position(self, now: float) -> float:
        return self._mod_bars + (now - self._mod_time) * self._bpm / 240.0

    def _tick_mod(self, now: float) -> None:
        """Move the continuous targets. Called by the engine thread, playing or not."""
        # Nothing between the SysEx messages of a transfer.
        if self._transfer_active or now - self._mod_last_tick < 0.012:
            return
        self._mod_last_tick = now
        with self._lock:
            lfos = self._lfos
            # Re-anchor on every tick, so that a tempo change does not make the waves jump.
            self._mod_bars, self._mod_time = self._mod_position(now), now
            bars = self._mod_bars
            offsets = modulation.continuous(lfos, bars)
            if "cutoff" in offsets:
                self._cc74_used = True
            cutoff = self._cc74_value + offsets.get("cutoff", 0.0)
            if self._cc74_used:
                cutoff = self._send_cutoff(cutoff)
            self._send_bend(offsets.get("pitch", 0.0))
        active = any(lfo["on"] for lfo in lfos)
        if active or self._mod_active:  # one last event when the LFOs stop: back to zero
            self._emit({
                "type": "mod",
                "bars": round(bars, 4),
                "cutoff": max(0, min(127, int(round(cutoff)))),
                "offsets": {k: round(v, 3) for k, v in offsets.items()},
            })
        self._mod_active = active

    def _compute_velocities(self) -> Tuple[int, int]:
        """Compute dynamic accent & normal velocities from actual hardware threshold (0x11)."""
        thresh = self.hardware_config.accent_velocity
        acc_vel = min(127, max(thresh + 18, 100))
        norm_vel = max(1, min(thresh - 22, 72))
        if norm_vel >= thresh:
            norm_vel = max(1, thresh - 1)
        if acc_vel <= thresh:
            acc_vel = min(127, thresh + 1)
        return acc_vel, norm_vel

    # ------------------------------------------------------------------
    # High-Precision Real-Time Sequencer & Clock Loop (Windows 1ms)
    # ------------------------------------------------------------------

    def _engine_loop(self) -> None:
        _begin_high_res_timer()
        try:
            next_pulse = time.perf_counter()
            pulse_in_step = 0
            step_index = 0
            step_bars = 0.0  # song position of the next step, in bars

            while not self._stop_event.is_set():
                now = time.perf_counter()

                # Service pending scheduled note-off (for non-slid gate release)
                if self._pending_note_off_at is not None and now >= self._pending_note_off_at[0]:
                    _, note_to_off = self._pending_note_off_at
                    self._pending_note_off_at = None
                    ch = self.hardware_config.midi_in_channel & 0x0F
                    self._send_raw_msg(mido.Message("note_off", note=note_to_off, velocity=0, channel=ch))
                    if self._currently_sounding_note == note_to_off:
                        self._currently_sounding_note = None

                self._tick_mod(now)

                if not self._playing:
                    step_index = 0
                    step_bars = 0.0
                    pulse_in_step = 0
                    next_pulse = time.perf_counter() + 0.01
                    time.sleep(0.008)
                    continue

                # Active playback: 24 PPQ MIDI clock = 6 pulses per 16th step (or 8 per triplet step, 3 steps per beat)
                with self._lock:
                    pat = self._get_active_pattern_locked()
                    bpm = self._bpm
                    swing = self._swing
                    send_clock = self._send_midi_clock
                    output_mode = self._output_mode

                pulses_per_step = 8 if pat.triplet else 6
                base_pulse_sec = 60.0 / (bpm * 24.0)

                # Apply swing to odd 16th steps (only in straight mode)
                if not pat.triplet and swing > 0.501:
                    is_odd = (step_index % 2) == 1
                    step_dur = (base_pulse_sec * 6) * (2.0 * (1.0 - swing) if is_odd else 2.0 * swing)
                    pulse_sec = step_dur / 6.0
                else:
                    pulse_sec = base_pulse_sec

                if next_pulse < now - 0.1:
                    next_pulse = now

                # Note Offs are normally sent on the next clock pulse. When an LFO moves the note
                # length, that is too coarse to hear the movement: send them exactly on time.
                pending = self._pending_note_off_at
                if pending is not None and pending[0] < next_pulse and modulation.gate_active(self._lfos):
                    _precise_sleep_until(pending[0])
                    continue

                _precise_sleep_until(next_pulse)
                if not self._playing:
                    continue

                if send_clock:
                    self._send_raw_msg(mido.Message("clock"))

                if pulse_in_step == 0:
                    step_dur_sec = pulse_sec * pulses_per_step
                    with self._lock:
                        self._mod_bars, self._mod_time = step_bars, time.perf_counter()
                    step_bars += step_dur_sec * bpm / 240.0
                    self._trigger_step(pat, step_index, step_dur_sec, output_mode)

                pulse_in_step += 1
                if pulse_in_step >= pulses_per_step:
                    pulse_in_step = 0
                    step_index += 1
                    if step_index >= pat.length:
                        step_index = 0
                        with self._lock:
                            if self._pattern_chain:
                                self._chain_index = (self._chain_index + 1) % len(self._pattern_chain)

                next_pulse += pulse_sec
        finally:
            _end_high_res_timer()

    def _get_active_pattern_locked(self) -> Pattern:
        if self._pattern_chain:
            idx = self._chain_index % len(self._pattern_chain)
            return self._pattern_chain[idx]
        return self._live_pattern

    def _trigger_step(self, pat: Pattern, step_idx: int, step_dur_sec: float, output_mode: str) -> None:
        st = pat.steps[step_idx]
        prev_st = pat.steps[(step_idx - 1) % pat.length]
        self._current_step = step_idx

        # LIVE MOD on accents, note length and octave: read the waves in the middle of the step.
        lfos = self._lfos
        pitch, accent, gate_offset = st.pitch, st.accent, 0.0
        if st.gate == "note":
            middle = self._mod_bars + step_dur_sec * self._bpm / 480.0
            pitch, accent, gate_offset = modulation.apply_to_step(lfos, middle, st.pitch, st.accent)
        gate_ratio = max(0.1, min(0.95, (0.62 if accent else 0.52) + gate_offset))

        # Broadcast playhead & step event to UI (for visual LED + WebAudio 303/909 sync!)
        self._emit({
            "type": "step",
            "step": step_idx,
            "slot_id": pat.slot_id,
            "chain_index": self._chain_index if self._pattern_chain else -1,
            "length": pat.length,
            "triplet": pat.triplet,
            "pitch": pitch,
            "gate": st.gate,
            "accent": accent,
            "gate_ratio": round(gate_ratio, 3) if gate_offset else None,
            "slide": st.slide,
            "prev_slide": prev_st.slide,
            "step_dur": round(step_dur_sec, 4),
        })

        # Hardware Live MIDI Note streaming
        if output_mode not in ("midi", "both"):
            return

        ch = self.hardware_config.midi_in_channel & 0x0F
        midi_note = max(0, min(127, pitch + self.live_midi_offset))
        acc_vel, norm_vel = self._compute_velocities()

        if st.gate == "rest":
            # Immediately release any held note
            if self._currently_sounding_note is not None:
                self._send_raw_msg(mido.Message("note_off", note=self._currently_sounding_note, velocity=0, channel=ch))
                self._currently_sounding_note = None
            self._pending_note_off_at = None
            return

        if st.gate == "tie":
            # Extend currently sounding note without retriggering!
            if self._currently_sounding_note is not None:
                if st.slide:
                    # Keep held until next step's Note On overlaps
                    self._pending_note_off_at = None
                else:
                    self._pending_note_off_at = (time.perf_counter() + step_dur_sec * 0.55, self._currently_sounding_note)
            return

        # New sounding Note!
        vel = acc_vel if accent else norm_vel
        prev_note = self._currently_sounding_note

        if prev_note is not None and prev_st.slide and prev_note == midi_note:
            # Slide into the same pitch: the key is already held, so keep holding it (the TD-3's
            # own sequencer does the same). Sending a second Note On here, with only one Note Off
            # later, left the note stuck on the TD-3, which then went silent until power-off.
            pass
        elif prev_note is not None and prev_st.slide:
            # STRICT TD-3 SLIDE PHYSICS: Send new Note-On BEFORE previous Note-Off (~10ms overlap)!
            self._send_raw_msg(mido.Message("note_on", note=midi_note, velocity=vel, channel=ch))
            self._currently_sounding_note = midi_note
            if prev_note != midi_note:
                # Schedule previous note_off ~10ms later
                def _delayed_off(n: int) -> None:
                    time.sleep(0.010)
                    self._send_raw_msg(mido.Message("note_off", note=n, velocity=0, channel=ch))
                threading.Thread(target=_delayed_off, args=(prev_note,), daemon=True).start()
        else:
            if prev_note is not None:
                self._send_raw_msg(mido.Message("note_off", note=prev_note, velocity=0, channel=ch))
            self._send_raw_msg(mido.Message("note_on", note=midi_note, velocity=vel, channel=ch))
            self._currently_sounding_note = midi_note

        # Decide whether this note stays held into next step (Slide or next step is Tie)
        next_st = pat.steps[(step_idx + 1) % pat.length]
        if st.slide or next_st.gate == "tie":
            self._pending_note_off_at = None
        else:
            self._pending_note_off_at = (time.perf_counter() + step_dur_sec * gate_ratio, midi_note)
