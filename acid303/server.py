"""SMILEY-303 FastAPI + WebSocket Backend Server."""

from __future__ import annotations

import asyncio
import json
import os
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import __version__
from .generator import (
    GENRES,
    generate_pattern,
    generate_variation_arc,
    invert_pattern_pitch,
    list_genres,
    list_scales,
    mutate_pattern,
    polyrhythm_unroll,
    quantize_pattern_to_scale,
    randomize_lane,
    reverse_pattern,
    rotate_lane,
    shift_pattern,
    transpose_pattern,
)
from .midi_engine import MidiEngine, TransferCancelled, TransferError, build_starter_bank
from .models import (
    Bank64,
    HardwareConfig,
    Pattern,
    all_slot_ids,
    gp_from_slot_id,
    slot_id_from_gp,
)
from .sysex import (
    build_put_pattern,
    decode_seq_file,
    decode_syx_patterns,
    encode_seq_file,
    encode_syx_patterns,
    export_pattern_to_midi,
    import_pattern_from_midi,
    parse_pattern_sysex,
)
from .vault import BackupVault

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"


class AppContext:
    """Shared application state coordinating MidiEngine, BackupVault, and working Bank64."""

    def __init__(self, vault_path: Optional[str | Path] = None, auto_connect: bool = True) -> None:
        self.vault = BackupVault(db_path=vault_path)
        self.ws_clients: Set[WebSocket] = set()
        self.simulate_only = not auto_connect  # the page must not connect to a TD-3 by itself
        self.loop: Optional[asyncio.AbstractEventLoop] = None
        self._bank_lock = threading.RLock()
        self._save_timer: Optional[threading.Timer] = None
        # Maps slot_id -> last known hardware signature (from Pull or Push)
        self.hw_signatures: Dict[str, str] = {}
        self.device_patterns: Dict[str, Pattern] = {}  # what the TD-3 holds, as last read or written
        # Maps slot_id -> signatures of what this app last wrote there. Such content came from the
        # app, so it needs no backup before the next push overwrites it.
        self.written_signatures: Dict[str, str] = {}

        # Load last working bank or initialize starter acid bank + initial snapshot
        loaded = self.vault.load_working_bank()
        if loaded is None:
            self.bank = build_starter_bank()
            self.vault.save_working_bank(self.bank)
            if not self.vault.list_snapshots(limit=1):
                self.vault.create_snapshot(
                    self.bank,
                    label="Factory Starter Acid Bank",
                    kind="manual",
                    notes="Initial curated 303 starter bank (Acid House, Acid Techno, Deep, Psy, Electro).",
                )
        else:
            self.bank = loaded

        self.active_slot: str = "1A1"
        self.engine = MidiEngine(on_event=self._on_engine_event)
        self.engine.sim_bank = Bank64.from_dict(self.bank.to_dict())
        self.engine.set_live_pattern(self.bank.get(self.active_slot))

        # Auto-connect to real TD-3 / TD-3-MO over USB MIDI if detected on startup!
        if auto_connect:
            ports = self.engine.list_ports()
            if ports.get("detected_td3"):
                st = self.engine.connect(simulate=False)
                if st.get("connected") and not st.get("simulated"):
                    self.bank.device_model = self.engine.device_model
                    self.bank.firmware = self.engine.firmware
                    self.bank.config = HardwareConfig.from_dict(self.engine.hardware_config.to_dict())
            else:
                # In simulator mode, all slots start synced with sim_bank
                self.remember_device(self.engine.sim_bank.patterns)
        else:
            self.remember_device(self.engine.sim_bank.patterns)

    def _on_engine_event(self, payload: Dict[str, Any]) -> None:
        if self.loop is None or not self.ws_clients:
            return
        try:
            asyncio.run_coroutine_threadsafe(self._broadcast(payload), self.loop)
        except Exception:
            pass

    async def _broadcast(self, payload: Dict[str, Any]) -> None:
        if not self.ws_clients:
            return
        text = json.dumps(payload)
        dead: List[WebSocket] = []
        for ws in list(self.ws_clients):
            try:
                await ws.send_text(text)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.ws_clients.discard(ws)

    def remember_device(self, patterns: Dict[str, Pattern]) -> None:
        """Remember what the TD-3 holds in some slots."""
        for sid, pat in patterns.items():
            self.device_patterns[sid] = pat.clone()
            self.hw_signatures[sid] = pat.hardware_signature()

    def forget_device(self) -> None:
        self.device_patterns = {}
        self.hw_signatures = {}

    def device_state(self) -> Dict[str, Any]:
        return {
            "hw_signatures": self.hw_signatures,
            "device_patterns": {sid: pat.to_dict() for sid, pat in self.device_patterns.items()},
        }

    def save_working(self, immediate: bool = False) -> None:
        """Persist working bank to SQLite without blocking real-time MIDI edits."""
        if immediate:
            with self._bank_lock:
                self.vault.save_working_bank(self.bank)
            return
        with self._bank_lock:
            if self._save_timer is not None:
                self._save_timer.cancel()
            self._save_timer = threading.Timer(0.35, lambda: self.vault.save_working_bank(self.bank))
            self._save_timer.daemon = True
            self._save_timer.start()

    def flush_pending_save(self) -> None:
        """Write a save that is still waiting for its delay (called when the app closes)."""
        with self._bank_lock:
            timer, self._save_timer = self._save_timer, None
            if timer is not None and timer.is_alive():
                timer.cancel()
                self.vault.save_working_bank(self.bank)

    def sync_engine(self, slot_id: Optional[str] = None) -> None:
        """Make playback follow the bank after an edit (of one slot, or of any slot if omitted)."""
        if slot_id is None or slot_id.upper() == self.active_slot:
            self.engine.set_live_pattern(self.bank.get(self.active_slot))
        self.engine.refresh_chain(self.bank)

    def backup_device_slots(self, patterns: List[Pattern]) -> Optional[Dict[str, Any]]:
        """Before a push: save what the TD-3 holds in these slots, if the push would destroy it.

        Raises (and so prevents the push) if the TD-3 does not answer. Without a MIDI input port
        the TD-3 cannot be read at all: the push is allowed, as before, without this backup.
        """
        if not self.engine.simulated and not self.engine.in_port_name:
            return None
        on_device = self.engine.read_slots([p.slot_id for p in patterns])
        at_risk = []
        for pat in patterns:
            old = on_device[pat.slot_id]
            sig = old.hardware_signature()
            if not old.is_empty() and sig != pat.hardware_signature() and sig != self.written_signatures.get(pat.slot_id):
                at_risk.append(pat.slot_id)
        if not at_risk:
            return None
        bank = Bank64.from_dict(self.bank.to_dict())
        for sid in at_risk:
            bank.set(sid, on_device[sid])
        shown = ", ".join(at_risk[:16]) + ("..." if len(at_risk) > 16 else "")
        return self.vault.create_snapshot(
            bank,
            label=f"TD-3 before push ({len(at_risk)} slot{'s' if len(at_risk) > 1 else ''})",
            kind="auto_pre_push",
            notes=f"What the TD-3 held in {shown} just before it was overwritten. Other slots: the app's bank.",
        )

    def push(self, patterns: List[Pattern]) -> int:
        """Write patterns to the TD-3 and remember what it now holds, even if it stops part-way."""
        written = 0
        try:
            written = self.engine.push_slots(patterns)
        except TransferError as exc:
            written = exc.written
            raise
        finally:
            for pat in patterns[:written]:
                self.remember_device({pat.slot_id: pat})
                self.written_signatures[pat.slot_id] = pat.hardware_signature()
        return written

    def diff_vs_latest_snapshot(self) -> Optional[Dict[str, Any]]:
        snaps = self.vault.list_snapshots(limit=1)
        if not snaps:
            return None
        latest = self.vault.get_snapshot(snaps[0]["id"])
        if not latest:
            return None
        diff = self.vault.diff_banks(self.bank, latest["bank"])
        diff["reference_id"] = latest["id"]
        diff["reference_label"] = latest["label"]
        return diff


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------

class ConnectRequest(BaseModel):
    in_port: Optional[str] = None
    out_port: Optional[str] = None
    simulate: bool = False
    device_model: Optional[str] = None


class TransportRequest(BaseModel):
    action: Optional[str] = None  # 'play' | 'stop' | 'toggle'
    bpm: Optional[float] = None
    swing: Optional[float] = None
    output_mode: Optional[str] = None
    send_midi_clock: Optional[bool] = None
    live_midi_offset: Optional[int] = None
    sysex_pacing_ms: Optional[int] = None
    active_slot: Optional[str] = None
    chain: Optional[List[str]] = None


class CopySwapRequest(BaseModel):
    src: str
    dst: str
    swap: bool = False


class ClearSlotsRequest(BaseModel):
    slot_ids: List[str]


class PutSlotsRequest(BaseModel):
    patterns: List[Dict[str, Any]]


class PushSlotsRequest(BaseModel):
    slot_ids: Optional[List[str]] = None  # None = push all 64
    auto_snapshot: bool = True
    backup_device: Optional[bool] = None  # Save what the push overwrites; None = same as auto_snapshot
    snapshot_note: str = ""


class AuditionScratchRequest(BaseModel):
    slot_id: str = "1A1"
    scratch_slot: str = "4B8"
    start_clock: bool = True


class GenerateRequest(BaseModel):
    slot_id: str = "1A1"
    genre: str = "acid_house"
    root_note: Optional[str] = None
    scale: Optional[str] = None
    chaos: float = 0.35
    density: Optional[float] = None
    accent_density: Optional[float] = None
    slide_density: Optional[float] = None
    octave_jump: Optional[float] = None
    root_anchor: Optional[float] = None
    length: Optional[int] = None
    triplet: Optional[bool] = None
    euclidean_hits: Optional[int] = None
    seed: Optional[int] = None
    preserve_locked: bool = True
    commit: bool = True


class GenerateArcRequest(BaseModel):
    group: int = Field(0, ge=0, le=3)
    section: str = "A"
    genre: str = "acid_house"
    root_note: Optional[str] = None
    scale: Optional[str] = None
    chaos: float = 0.35
    seed: Optional[int] = None


class TransformRequest(BaseModel):
    slot_id: str = "1A1"
    op: str
    delta: int = 1
    lane: str = "pitch"
    semitones: int = 0
    root_note: str = "C"
    scale: str = "pentatonic_minor"
    amount: float = 0.25
    pitch_cycle: int = 5
    rhythm_cycle: int = 4


class CC74Request(BaseModel):
    value: int = Field(64, ge=0, le=127)
    force: bool = False


class ModRequest(BaseModel):
    """Changes for LFO 1 and LFO 2, in that order. Leave out what must not change."""

    lfos: List[Dict[str, Any]] = Field(default_factory=list, max_length=2)


class SnapshotCreateRequest(BaseModel):
    label: str = ""
    notes: str = ""


class SnapshotUpdateRequest(BaseModel):
    label: Optional[str] = None
    notes: Optional[str] = None


class SnapshotRestoreRequest(BaseModel):
    mode: str = "full"  # 'full' | 'group' | 'slots'
    group: Optional[int] = None
    slot_ids: Optional[List[str]] = None
    push_to_hardware: bool = False


class PreviewNoteRequest(BaseModel):
    pitch: int = 24
    accent: bool = False
    duration_ms: int = 180


class ClockSourceRequest(BaseModel):
    source: int = Field(0, ge=0, le=3)  # 0=Internal, 1=MIDI DIN, 2=MIDI USB, 3=Trigger


# ---------------------------------------------------------------------------
# FastAPI App Factory
# ---------------------------------------------------------------------------

# Same safety cap as the web edition (web/js/sysex_codec.js MAX_UPLOAD_BYTES).
MAX_UPLOAD_BYTES = 5 * 1024 * 1024


async def _read_upload(file: UploadFile) -> bytes:
    """Read an uploaded file, refusing anything larger than MAX_UPLOAD_BYTES (HTTP 413)."""
    raw = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail=f"{file.filename}: file larger than 5 MB")
    return raw


def create_app(vault_path: Optional[str | Path] = None, auto_connect: bool = True) -> FastAPI:
    ctx = AppContext(vault_path=vault_path, auto_connect=auto_connect)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        ctx.loop = asyncio.get_running_loop()
        yield
        ctx.engine.shutdown()
        ctx.flush_pending_save()

    app = FastAPI(title="SMILEY-303", version=__version__, lifespan=lifespan)
    app.state.ctx = ctx

    # --- Static Frontend ---
    @app.middleware("http")
    async def no_stale_frontend(request, call_next):
        # Ask the browser to revalidate the UI files on every load, so an updated app
        # never runs with old cached JavaScript (files are small and served locally).
        response = await call_next(request)
        if request.url.path == "/" or request.url.path.startswith("/static/"):
            response.headers["Cache-Control"] = "no-cache"
        return response

    @app.exception_handler(TransferCancelled)
    async def on_transfer_cancelled(_request, exc: TransferCancelled):
        return JSONResponse(status_code=409, content={"detail": str(exc)})

    @app.exception_handler(TransferError)
    async def on_transfer_error(_request, exc: TransferError):
        return JSONResponse(status_code=504, content={"detail": str(exc)})

    if FRONTEND_DIR.exists():
        app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")

    @app.get("/")
    async def serve_index():
        index_path = FRONTEND_DIR / "index.html"
        if not index_path.exists():
            raise HTTPException(status_code=404, detail="Frontend not found")
        return FileResponse(str(index_path))

    # --- Bootstrap ---
    @app.get("/api/bootstrap")
    async def bootstrap():
        return {
            "status": ctx.engine.get_status(),
            "ports": ctx.engine.list_ports(),
            "active_slot": ctx.active_slot,
            "bank": ctx.bank.to_dict(),
            "genres": list_genres(),
            "scales": list_scales(),
            "snapshots": ctx.vault.list_snapshots(limit=100),
            "diff_vs_latest": ctx.diff_vs_latest_snapshot(),
            "simulate_only": ctx.simulate_only,
            **ctx.device_state(),
            "monitor": ctx.engine.get_monitor_log(limit=80),
        }

    # --- Hardware Connection & Config ---
    @app.get("/api/ports")
    async def get_ports():
        return ctx.engine.list_ports()

    @app.post("/api/hardware/connect")
    async def connect_hardware(req: ConnectRequest):
        ctx.forget_device()  # unknown until it is read (/api/hardware/check)
        status = await asyncio.to_thread(
            ctx.engine.connect,
            req.in_port,
            req.out_port,
            req.simulate,
            req.device_model,  # type: ignore[arg-type]
        )
        ctx.bank.device_model = ctx.engine.device_model
        ctx.bank.firmware = ctx.engine.firmware
        ctx.bank.config = HardwareConfig.from_dict(ctx.engine.hardware_config.to_dict())
        ctx.save_working()
        return {"status": status, "ports": ctx.engine.list_ports()}

    @app.post("/api/hardware/check")
    async def check_hardware():
        """Read (only) what the TD-3 holds, so that the screen can tell what is written and what is not."""
        try:
            patterns = await asyncio.to_thread(ctx.engine.read_device)
        except TimeoutError as exc:
            raise HTTPException(status_code=504, detail=str(exc))
        ctx.forget_device()
        ctx.remember_device(patterns)
        return ctx.device_state()

    @app.get("/api/hardware/config")
    async def read_hardware_config():
        cfg = await asyncio.to_thread(ctx.engine.read_config)
        ctx.bank.config = cfg
        ctx.save_working()
        return {"config": cfg.to_dict(), "status": ctx.engine.get_status()}

    @app.post("/api/hardware/config")
    async def write_hardware_config(payload: Dict[str, Any]):
        cfg = HardwareConfig.from_dict(payload)
        written = await asyncio.to_thread(ctx.engine.write_config, cfg)
        ctx.bank.config = written
        ctx.save_working()
        return {"config": written.to_dict(), "status": ctx.engine.get_status()}

    @app.post("/api/hardware/clock-source")
    async def set_clock_source(req: ClockSourceRequest):
        src = await asyncio.to_thread(ctx.engine.set_clock_source, req.source)
        ctx.bank.config.clock_source = src
        ctx.save_working()
        return {"clock_source": src, "status": ctx.engine.get_status()}

    @app.get("/api/hardware/monitor")
    async def get_monitor():
        return {"monitor": ctx.engine.get_monitor_log(limit=150)}

    # --- Hardware SysEx Pull / Push / Scratch Audition ---
    @app.post("/api/hardware/pull-slot/{slot_id}")
    async def pull_slot(slot_id: str):
        try:
            gp_from_slot_id(slot_id)
            pat = await asyncio.to_thread(ctx.engine.pull_pattern, slot_id)
        except TimeoutError as exc:
            raise HTTPException(status_code=504, detail=str(exc))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

        # Preserve local metadata (name/tags/patch) if hardware signature matches
        existing = ctx.bank.get(slot_id)
        if existing.hardware_signature() == pat.hardware_signature():
            pat.name = existing.name
            pat.genre = existing.genre
            pat.tags = list(existing.tags)
            pat.color = existing.color
            pat.patch = existing.patch

        ctx.bank.set(slot_id, pat)
        ctx.remember_device({pat.slot_id: pat})
        ctx.save_working()
        ctx.sync_engine(pat.slot_id)
        return {
            "pattern": pat.to_dict(),
            **ctx.device_state(),
            "diff_vs_latest": ctx.diff_vs_latest_snapshot(),
        }

    @app.post("/api/hardware/pull-all")
    async def pull_all():
        try:
            pulled = await asyncio.to_thread(ctx.engine.pull_all_64)
        except TimeoutError as exc:
            raise HTTPException(status_code=504, detail=str(exc))
        except TransferCancelled as exc:
            raise TransferCancelled(f"{exc} Your patterns were not changed.") from exc
        # The pull replaces the whole working bank: keep edits that are in no backup yet.
        diff = ctx.diff_vs_latest_snapshot()
        if diff is None or diff["total_changed"]:
            ctx.vault.create_snapshot(
                ctx.bank,
                label="Pre-Pull (app bank)",
                kind="pre_restore",
                notes="Your patterns in the app just before they were replaced by the TD-3's.",
            )
        with ctx._bank_lock:
            # Carry over local names/tags/patches where hardware pattern bytes are unchanged
            for sid in all_slot_ids():
                old_p = ctx.bank.get(sid)
                new_p = pulled.get(sid)
                if old_p.hardware_signature() == new_p.hardware_signature():
                    new_p.name = old_p.name
                    new_p.genre = old_p.genre
                    new_p.tags = list(old_p.tags)
                    new_p.color = old_p.color
                    new_p.patch = old_p.patch
            ctx.bank = pulled
            ctx.remember_device(pulled.patterns)
            ctx.save_working(immediate=True)
        snap = ctx.vault.create_snapshot(
            ctx.bank,
            label=f"Hardware Dump ({ctx.bank.device_model})",
            kind="hardware_pull",
            notes="Full 64-pattern + configuration pull from hardware.",
        )
        ctx.sync_engine()
        return {
            "bank": ctx.bank.to_dict(),
            **ctx.device_state(),
            "snapshot": snap,
            "snapshots": ctx.vault.list_snapshots(limit=100),
            "diff_vs_latest": ctx.diff_vs_latest_snapshot(),
        }

    @app.post("/api/hardware/push-slots")
    async def push_slots(req: PushSlotsRequest):
        target_ids = req.slot_ids if req.slot_ids else all_slot_ids()
        patterns: List[Pattern] = []
        for sid in target_ids:
            try:
                gp_from_slot_id(sid)
                patterns.append(ctx.bank.get(sid))
            except ValueError:
                continue
        if not patterns:
            raise HTTPException(status_code=400, detail="No valid slots selected for push")

        snap = None
        device_snap = None
        if req.auto_snapshot if req.backup_device is None else req.backup_device:
            device_snap = await _backup_device(patterns)
        if req.auto_snapshot:
            snap = ctx.vault.create_snapshot(
                ctx.bank,
                label=f"Pre-Push ({len(patterns)} slots)",
                kind="auto_pre_push",
                notes=req.snapshot_note or f"Automatic safety snapshot before pushing {len(patterns)} slot(s).",
            )

        written = await asyncio.to_thread(ctx.push, patterns)
        return {
            "written": written,
            "total": len(patterns),
            **ctx.device_state(),
            "snapshot": snap,
            "device_snapshot": device_snap,
            "snapshots": ctx.vault.list_snapshots(limit=100),
            "diff_vs_latest": ctx.diff_vs_latest_snapshot(),
        }

    async def _backup_device(patterns: List[Pattern]) -> Optional[Dict[str, Any]]:
        try:
            return await asyncio.to_thread(ctx.backup_device_slots, patterns)
        except TimeoutError as exc:
            raise HTTPException(status_code=504, detail=f"Nothing was written. {exc}")

    @app.post("/api/hardware/cancel-transfer")
    async def cancel_transfer():
        ctx.engine.cancel_transfer()
        return {"ok": True}

    @app.post("/api/hardware/audition-scratch")
    async def audition_scratch(req: AuditionScratchRequest):
        """Push active pattern to a safe scratch slot (default 4B8) & trigger internal HW sequencer."""
        try:
            sg, sp = gp_from_slot_id(req.scratch_slot)
            src = ctx.bank.get(req.slot_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

        scratch_pat = src.clone(group=sg, pattern=sp)
        await _backup_device([scratch_pat])
        # Safety snapshot before touching scratch slot
        ctx.vault.create_snapshot(
            ctx.bank,
            label=f"Pre-Scratch ({req.scratch_slot})",
            kind="auto_pre_push",
            notes=f"Auto-backup before auditioning {req.slot_id} on hardware scratch slot {req.scratch_slot}.",
        )
        await asyncio.to_thread(ctx.push, [scratch_pat])
        ctx.engine.set_transport_params(output_mode="hw_scratch", send_midi_clock=True)
        ctx.engine.set_live_pattern(scratch_pat)
        if req.start_clock:
            ctx.engine.start_playback()
        return {
            "ok": True,
            "scratch_slot": scratch_pat.slot_id,
            "status": ctx.engine.get_status(),
            **ctx.device_state(),
            "message": f"Pushed {req.slot_id} to scratch slot {req.scratch_slot}. Select {req.scratch_slot} on your TD-3 and set Clock=USB to hear authentic internal hardware playback.",
        }

    # --- LIVE MOD: CC 74 cutoff & LFOs ---
    @app.post("/api/hardware/cc74")
    async def set_cc74(req: CC74Request):
        val = ctx.engine.set_mo_cc74(req.value, force=req.force)
        return {"value": val}

    @app.post("/api/mod")
    async def set_mod(req: ModRequest):
        return {"mod": ctx.engine.set_mod(req.lfos)}

    # --- Working Bank 64 CRUD ---
    @app.get("/api/bank")
    async def get_bank():
        return {
            "bank": ctx.bank.to_dict(),
            "active_slot": ctx.active_slot,
            "diff_vs_latest": ctx.diff_vs_latest_snapshot(),
        }

    @app.put("/api/bank/slot/{slot_id}")
    async def update_slot(slot_id: str, payload: Dict[str, Any]):
        try:
            g, p = gp_from_slot_id(slot_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        payload["group"] = g
        payload["pattern"] = p
        pat = Pattern.from_dict(payload)
        warnings = pat.sanitize_hardware_edge_cases()
        saved = ctx.bank.set(slot_id, pat)
        # Update live MIDI engine FIRST (0ms latency!) before background SQLite save
        ctx.sync_engine(saved.slot_id)
        ctx.save_working(immediate=False)
        return {
            "pattern": saved.to_dict(),
            "warnings": warnings,
            "diff_vs_latest": ctx.diff_vs_latest_snapshot(),
        }

    @app.put("/api/bank/slots")
    async def update_slots(req: PutSlotsRequest):
        """Put several patterns back at once (undo of a copy, erase, import or arc)."""
        restored = []
        for raw in req.patterns:
            try:
                g, p = gp_from_slot_id(str(raw.get("slot_id", "")))
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc))
            restored.append(Pattern.from_dict({**raw, "group": g, "pattern": p}))
        for pat in restored:
            ctx.bank.set(pat.slot_id, pat)
        ctx.save_working()
        ctx.sync_engine()
        return {"bank": ctx.bank.to_dict(), "diff_vs_latest": ctx.diff_vs_latest_snapshot()}

    @app.post("/api/bank/copy")
    async def copy_or_swap_slot(req: CopySwapRequest):
        try:
            gp_from_slot_id(req.src)
            gp_from_slot_id(req.dst)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        src_p = ctx.bank.get(req.src).clone()
        dst_p = ctx.bank.get(req.dst).clone()
        ctx.bank.set(req.dst, src_p)
        if req.swap:
            ctx.bank.set(req.src, dst_p)
        ctx.save_working()
        ctx.sync_engine()
        return {"bank": ctx.bank.to_dict(), "diff_vs_latest": ctx.diff_vs_latest_snapshot()}

    @app.post("/api/bank/clear")
    async def clear_slots(req: ClearSlotsRequest):
        for sid in req.slot_ids:
            try:
                g, p = gp_from_slot_id(sid)
                ctx.bank.set(sid, Pattern.empty_pattern(g, p))
            except ValueError:
                continue
        ctx.save_working()
        ctx.sync_engine()
        return {"bank": ctx.bank.to_dict(), "diff_vs_latest": ctx.diff_vs_latest_snapshot()}

    # --- Transport & Live Playback ---
    @app.post("/api/transport")
    async def control_transport(req: TransportRequest):
        if req.active_slot is not None:
            try:
                gp_from_slot_id(req.active_slot)
                ctx.active_slot = req.active_slot.upper()
                ctx.sync_engine()
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc))

        if req.chain is not None:
            chain_pats = []
            for sid in req.chain:
                try:
                    gp_from_slot_id(sid)
                    chain_pats.append(ctx.bank.get(sid))
                except ValueError:
                    continue
            ctx.engine.set_pattern_chain(chain_pats)

        ctx.engine.set_transport_params(
            bpm=req.bpm,
            swing=req.swing,
            output_mode=req.output_mode,
            send_midi_clock=req.send_midi_clock,
            live_midi_offset=req.live_midi_offset,
            sysex_pacing_ms=req.sysex_pacing_ms,
        )

        if req.action == "play":
            ctx.engine.start_playback()
        elif req.action == "stop":
            ctx.engine.stop_playback()
        elif req.action == "toggle":
            if ctx.engine.get_status()["playing"]:
                ctx.engine.stop_playback()
            else:
                ctx.engine.start_playback()

        return {"status": ctx.engine.get_status(), "active_slot": ctx.active_slot}

    @app.post("/api/preview-note")
    async def preview_note(req: PreviewNoteRequest):
        ctx.engine.preview_single_note(req.pitch, accent=req.accent, duration_ms=req.duration_ms)
        return {"ok": True}

    # --- Acid Sequence Generator & Pattern Transforms ---
    @app.post("/api/generate")
    async def api_generate(req: GenerateRequest):
        try:
            g, p = gp_from_slot_id(req.slot_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        existing = ctx.bank.get(req.slot_id) if req.preserve_locked else None
        pat = generate_pattern(
            genre_key=req.genre,
            root_note=req.root_note,
            scale_key=req.scale,
            chaos=req.chaos,
            density=req.density,
            accent_density=req.accent_density,
            slide_density=req.slide_density,
            octave_jump=req.octave_jump,
            root_anchor=req.root_anchor,
            length=req.length,
            triplet=req.triplet,
            euclidean_hits=req.euclidean_hits,
            seed=req.seed,
            existing=existing,
            group=g,
            pattern_idx=p,
        )
        if req.commit:
            ctx.bank.set(req.slot_id, pat)
            ctx.save_working()
            ctx.sync_engine(pat.slot_id)
        preset = GENRES.get(req.genre)
        return {
            "pattern": pat.to_dict(),
            "recommended_bpm": preset.bpm if preset else 128,
            "diff_vs_latest": ctx.diff_vs_latest_snapshot(),
        }

    @app.post("/api/generate-arc")
    async def api_generate_arc(req: GenerateArcRequest):
        pats = generate_variation_arc(
            genre_key=req.genre,
            root_note=req.root_note,
            scale_key=req.scale,
            chaos=req.chaos,
            group=req.group,
            section=req.section,
            seed=req.seed,
        )
        for p in pats:
            ctx.bank.set(p.slot_id, p)
        ctx.save_working()
        ctx.sync_engine()
        return {
            "patterns": [p.to_dict() for p in pats],
            "bank": ctx.bank.to_dict(),
            "diff_vs_latest": ctx.diff_vs_latest_snapshot(),
        }

    @app.post("/api/transform")
    async def api_transform(req: TransformRequest):
        try:
            gp_from_slot_id(req.slot_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        cur = ctx.bank.get(req.slot_id)
        op = req.op.lower()
        if op == "shift":
            res = shift_pattern(cur, req.delta)
        elif op == "rotate_lane":
            res = rotate_lane(cur, req.lane, req.delta)
        elif op == "polyrhythm":
            res = polyrhythm_unroll(cur, req.pitch_cycle, req.rhythm_cycle)
        elif op == "reverse":
            res = reverse_pattern(cur)
        elif op == "transpose":
            res = transpose_pattern(cur, req.semitones)
        elif op == "invert":
            res = invert_pattern_pitch(cur)
        elif op == "quantize":
            res = quantize_pattern_to_scale(cur, req.root_note, req.scale)
        elif op == "mutate":
            res = mutate_pattern(cur, req.amount, req.root_note, req.scale)
        elif op == "randomize_lane":
            res = randomize_lane(cur, req.lane, req.root_note, req.scale)
        else:
            raise HTTPException(status_code=400, detail=f"Unknown transform op: {req.op}")

        ctx.bank.set(req.slot_id, res)
        ctx.save_working()
        ctx.sync_engine(res.slot_id)
        return {"pattern": res.to_dict(), "diff_vs_latest": ctx.diff_vs_latest_snapshot()}

    # --- Backup Vault ---
    @app.get("/api/vault/snapshots")
    async def list_vault_snapshots():
        return {"snapshots": ctx.vault.list_snapshots(limit=150)}

    @app.post("/api/vault/snapshot")
    async def create_vault_snapshot(req: SnapshotCreateRequest):
        snap = ctx.vault.create_snapshot(ctx.bank, label=req.label, kind="manual", notes=req.notes)
        return {
            "snapshot": snap,
            "snapshots": ctx.vault.list_snapshots(limit=150),
            "diff_vs_latest": ctx.diff_vs_latest_snapshot(),
        }

    @app.get("/api/vault/snapshot/{snap_id}")
    async def get_vault_snapshot(snap_id: str):
        snap = ctx.vault.get_snapshot(snap_id)
        if not snap:
            raise HTTPException(status_code=404, detail="Snapshot not found")
        diff = ctx.vault.diff_banks(ctx.bank, snap["bank"])
        return {
            "id": snap["id"],
            "created_at": snap["created_at"],
            "label": snap["label"],
            "kind": snap["kind"],
            "device_model": snap["device_model"],
            "firmware": snap["firmware"],
            "notes": snap["notes"],
            "non_empty_count": snap["non_empty_count"],
            "bank": snap["bank"].to_dict(),
            "diff": diff,
        }

    @app.patch("/api/vault/snapshot/{snap_id}")
    async def update_vault_snapshot(snap_id: str, req: SnapshotUpdateRequest):
        ok = ctx.vault.update_snapshot_meta(snap_id, label=req.label, notes=req.notes)
        if not ok:
            raise HTTPException(status_code=404, detail="Snapshot not found")
        return {"ok": True, "snapshots": ctx.vault.list_snapshots(limit=150)}

    @app.delete("/api/vault/snapshot/{snap_id}")
    async def delete_vault_snapshot(snap_id: str):
        ok = ctx.vault.delete_snapshot(snap_id)
        if not ok:
            raise HTTPException(status_code=404, detail="Snapshot not found")
        return {"ok": True, "snapshots": ctx.vault.list_snapshots(limit=150)}

    @app.post("/api/vault/restore/{snap_id}")
    async def restore_vault_snapshot(snap_id: str, req: SnapshotRestoreRequest):
        snap = ctx.vault.get_snapshot(snap_id)
        if not snap:
            raise HTTPException(status_code=404, detail="Snapshot not found")

        # Always preserve current working memory before restoring!
        ctx.vault.create_snapshot(
            ctx.bank,
            label=f"Pre-Restore (before {snap['label'][:32]})",
            kind="pre_restore",
            notes="Automatic safety snapshot before restoring a historical backup.",
        )

        ref_bank: Bank64 = snap["bank"]
        restored_slots: List[str] = []

        if req.mode == "full":
            ctx.bank = Bank64.from_dict(ref_bank.to_dict())
            restored_slots = all_slot_ids()
        elif req.mode == "group" and req.group is not None and 0 <= req.group <= 3:
            for p_idx in range(16):
                sid = slot_id_from_gp(req.group, p_idx)
                ctx.bank.set(sid, ref_bank.get(sid))
                restored_slots.append(sid)
        elif req.mode == "slots" and req.slot_ids:
            for sid in req.slot_ids:
                try:
                    gp_from_slot_id(sid)
                    ctx.bank.set(sid, ref_bank.get(sid))
                    restored_slots.append(sid.upper())
                except ValueError:
                    continue
        else:
            raise HTTPException(status_code=400, detail="Invalid restore mode or parameters")

        ctx.save_working()
        ctx.sync_engine()

        pushed = 0
        push_error = ""  # The app's bank is restored either way, so the reply must carry it
        if req.push_to_hardware and restored_slots:
            pats = [ctx.bank.get(sid) for sid in restored_slots]
            try:
                await _backup_device(pats)
                pushed = await asyncio.to_thread(ctx.push, pats)
            except HTTPException as exc:
                push_error = str(exc.detail)
            except (TransferError, TransferCancelled) as exc:
                push_error = str(exc)

        return {
            "restored_count": len(restored_slots),
            "push_error": push_error,
            "pushed_to_hardware": pushed,
            **ctx.device_state(),
            "bank": ctx.bank.to_dict(),
            "snapshots": ctx.vault.list_snapshots(limit=150),
            "diff_vs_latest": ctx.diff_vs_latest_snapshot(),
        }

    # --- File Export / Import (.303bak, .seq, .syx, .mid) ---
    @app.get("/api/export/303bak")
    async def export_303bak(snap_id: Optional[str] = Query(default=None)):
        if snap_id:
            snap = ctx.vault.get_snapshot(snap_id)
            if not snap:
                raise HTTPException(status_code=404, detail="Snapshot not found")
            data = ctx.vault.export_303bak(snap["bank"], label=snap["label"], notes=snap["notes"])
            fname = f"smiley303_{snap['id']}.303bak"
        else:
            ts = time.strftime("%Y%m%d_%H%M%S")
            data = ctx.vault.export_303bak(ctx.bank, label=f"Full Backup {ts}")
            fname = f"smiley303_{ctx.bank.device_model.lower()}_{ts}.303bak"
        return Response(
            content=data,
            media_type="application/json",
            headers={"Content-Disposition": f'attachment; filename="{fname}"'},
        )

    @app.post("/api/import/303bak")
    async def import_303bak(
        file: UploadFile = File(...),
        load_into_bank: bool = Form(True),
    ):
        raw = await _read_upload(file)
        try:
            parsed = ctx.vault.import_303bak(raw)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Invalid .303bak file: {exc}")

        imported_bank: Bank64 = parsed["bank"]
        snap = ctx.vault.create_snapshot(
            imported_bank,
            label=parsed["label"] or (file.filename or "Imported .303bak"),
            kind="imported",
            notes=parsed["notes"] or f"Imported from {file.filename}",
        )
        if load_into_bank:
            ctx.vault.create_snapshot(
                ctx.bank,
                label="Pre-Import Backup",
                kind="pre_restore",
                notes=f"Auto-backup before loading {file.filename}",
            )
            ctx.bank = Bank64.from_dict(imported_bank.to_dict())
            ctx.save_working()
            ctx.sync_engine()

        return {
            "snapshot": snap,
            "loaded": load_into_bank,
            "bank": ctx.bank.to_dict(),
            "snapshots": ctx.vault.list_snapshots(limit=150),
            "diff_vs_latest": ctx.diff_vs_latest_snapshot(),
        }

    @app.get("/api/export/slot/{slot_id}")
    async def export_slot(
        slot_id: str,
        fmt: str = Query(default="seq", pattern="^(seq|syx|mid)$"),
    ):
        try:
            gp_from_slot_id(slot_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        pat = ctx.bank.get(slot_id)
        if fmt == "seq":
            data = encode_seq_file(pat, device_model=ctx.bank.device_model, version=ctx.bank.firmware.split("-")[0])
            media = "application/octet-stream"
        elif fmt == "syx":
            data = encode_syx_patterns([pat], model_id=ctx.engine.model_id)
            media = "application/octet-stream"
        else:
            data = export_pattern_to_midi(
                pat,
                bpm=ctx.engine.get_status()["bpm"],
                midi_offset=ctx.engine.live_midi_offset,
            )
            media = "audio/midi"
        fname = f"smiley303_{pat.slot_id}.{fmt}"
        return Response(
            content=data,
            media_type=media,
            headers={"Content-Disposition": f'attachment; filename="{fname}"'},
        )

    @app.get("/api/export/bank-syx")
    async def export_bank_syx():
        pats = [ctx.bank.get(sid) for sid in all_slot_ids()]
        data = encode_syx_patterns(pats, model_id=ctx.engine.model_id)
        ts = time.strftime("%Y%m%d_%H%M%S")
        return Response(
            content=data,
            media_type="application/octet-stream",
            headers={"Content-Disposition": f'attachment; filename="smiley303_bank64_{ts}.syx"'},
        )

    @app.post("/api/import/patterns")
    async def import_patterns(
        files: List[UploadFile] = File(...),
        target_slot: Optional[str] = Form(default=None),
    ):
        """Import one or many .seq, .syx, or .mid files into target slot or next empty slots."""
        imported_ids: List[str] = []
        all_ids = all_slot_ids()

        def next_slot(preferred: Optional[str] = None) -> str:
            if preferred and preferred.upper() not in imported_ids:
                return preferred.upper()
            for sid in all_ids:
                if ctx.bank.get(sid).is_empty() and sid not in imported_ids:
                    return sid
            # Fallback to sequential slots
            for sid in all_ids:
                if sid not in imported_ids:
                    return sid
            return "1A1"

        before = Bank64.from_dict(ctx.bank.to_dict())
        errors: List[str] = []
        uploads = [(f.filename or "pattern", await _read_upload(f)) for f in files]
        for filename, raw in uploads:
            name = filename.lower()
            stem = Path(filename).stem[:40]
            try:
                decoded = _decode_pattern_file(name, raw, stem)
            except Exception as exc:  # corrupt file: report it, keep importing the others
                errors.append(f"{filename}: {exc or type(exc).__name__}")
                continue
            if decoded is None:
                errors.append(f"{filename}: unsupported file type (use .seq, .syx or .mid)")
                continue
            for pat, keep_slot in decoded:
                sid = pat.slot_id if keep_slot else next_slot(target_slot if len(uploads) == 1 else None)
                ctx.bank.set(sid, pat)
                imported_ids.append(sid)

        if not imported_ids:
            raise HTTPException(status_code=400, detail="Nothing imported. " + "; ".join(errors))

        ctx.vault.create_snapshot(
            before,
            label=f"Pre-Import Backup ({len(imported_ids)} slot{'s' if len(imported_ids) > 1 else ''})",
            kind="pre_restore",
            notes="Your patterns just before importing " + ", ".join(name for name, _ in uploads)[:300],
        )
        ctx.save_working()
        ctx.sync_engine()
        return {
            "imported_slots": imported_ids,
            "errors": errors,
            "snapshots": ctx.vault.list_snapshots(limit=150),
            "bank": ctx.bank.to_dict(),
            "diff_vs_latest": ctx.diff_vs_latest_snapshot(),
        }

    def _decode_pattern_file(name: str, raw: bytes, stem: str):
        """Decode one pattern file. Returns [(pattern, keep_its_own_slot)] or None if unsupported.

        Patterns are decoded into slot 1A1 first; the caller moves them to the target slot.
        A multi-pattern .syx (e.g. a full bank dump) keeps the slots stored in the file.
        """
        if name.endswith(".seq"):
            pat, _model = decode_seq_file(raw, group=0, pattern_idx=0)
            pat.name = stem
            return [(pat, False)]
        if name.endswith(".syx"):
            pats = decode_syx_patterns(raw)
            if not pats:
                raise ValueError("no TD-3 pattern found in this SysEx file")
            for pat in pats:
                pat.name = pat.name or stem
            return [(pat, len(pats) > 1) for pat in pats]
        if name.endswith(".mid") or name.endswith(".midi"):
            pat = import_pattern_from_midi(
                raw,
                group=0,
                pattern_idx=0,
                midi_offset=ctx.engine.live_midi_offset,
                accent_threshold=ctx.engine.hardware_config.accent_velocity,
            )
            pat.name = stem
            return [(pat, False)]
        return None

    # --- WebSocket Telemetry ---
    @app.websocket("/ws")
    async def websocket_endpoint(ws: WebSocket):
        await ws.accept()
        ctx.ws_clients.add(ws)
        try:
            await ws.send_text(json.dumps({"type": "status", "status": ctx.engine.get_status()}))
            while True:
                raw = await ws.receive_text()
                try:
                    msg = json.loads(raw)
                except Exception:
                    continue
                # Fast low-latency CC 74 slider path over WS!
                if msg.get("type") == "cc74":
                    ctx.engine.set_mo_cc74(int(msg.get("value", 64)))
                elif msg.get("type") == "live_pattern" and isinstance(msg.get("pattern"), dict):
                    pat = Pattern.from_dict(msg["pattern"])
                    pat.sanitize_hardware_edge_cases()
                    saved = ctx.bank.set(pat.slot_id, pat)
                    ctx.sync_engine(saved.slot_id)
                    ctx.save_working(immediate=False)
        except WebSocketDisconnect:
            pass
        finally:
            ctx.ws_clients.discard(ws)

    return app


def main(argv: Optional[List[str]] = None) -> None:
    """Command-line entry point: ``python -m acid303.server [--simulate] [--vault PATH]``."""
    import argparse

    import uvicorn

    parser = argparse.ArgumentParser(description="SMILEY-303 desktop server (TD-3 / TD-3-MO controller).")
    parser.add_argument("--host", default=os.environ.get("SMILEY303_HOST", "127.0.0.1"),
                        help="Interface to bind (default 127.0.0.1, local machine only).")
    parser.add_argument("--port", type=int, default=int(os.environ.get("SMILEY303_PORT", "3030")),
                        help="HTTP port (default 3030).")
    parser.add_argument("--vault", default=os.environ.get("SMILEY303_VAULT") or None,
                        help="Path of the SQLite backup vault (default: data/vault.db next to the app).")
    parser.add_argument("--simulate", action="store_true",
                        help="Start in Simulator mode: do not auto-connect to a TD-3 found on USB.")
    args = parser.parse_args(argv)

    # The app is only built here (not at import time) so that importing this module,
    # e.g. from the tests, never opens the user's vault or the USB MIDI ports.
    app = create_app(vault_path=args.vault, auto_connect=not args.simulate)
    print(f"SMILEY-303 running on http://{args.host}:{args.port}  (Ctrl+C to stop)")
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
