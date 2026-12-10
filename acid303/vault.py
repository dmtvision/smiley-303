"""Persistent Machine Backup Vault & Portable .303bak Archive Manager.

Features:
- SQLite-backed timeline of all full-machine backups, pulls, and automatic pre-push snapshots
- Portable single-file .303bak JSON export/import (64 patterns + hardware config + analog patches)
- 64-slot hardware signature diff engine (compare any snapshot against current bank or another snapshot)
- Audition or cherry-pick single patterns, whole groups, or full machine rollback
"""

from __future__ import annotations

import json
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

from .models import Bank64, all_slot_ids

BACKUP_FORMAT_VERSION = 1


class BackupVault:
    """Thread-safe local SQLite Vault for full TD-3 / TD-3-MO machine snapshots."""

    def __init__(self, db_path: Optional[str | Path] = None) -> None:
        if db_path is None:
            base = Path(__file__).resolve().parent.parent / "data"
            base.mkdir(parents=True, exist_ok=True)
            db_path = base / "vault.db"
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path))
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS snapshots (
                    id TEXT PRIMARY KEY,
                    created_at REAL NOT NULL,
                    label TEXT NOT NULL,
                    kind TEXT NOT NULL,
                    device_model TEXT NOT NULL,
                    firmware TEXT NOT NULL,
                    notes TEXT NOT NULL,
                    non_empty_count INTEGER NOT NULL,
                    payload_json TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS workspace_state (
                    key TEXT PRIMARY KEY,
                    value_json TEXT NOT NULL,
                    updated_at REAL NOT NULL
                )
                """
            )
            conn.commit()

    # ------------------------------------------------------------------
    # Working bank persistence (auto-save across restarts)
    # ------------------------------------------------------------------

    def save_working_bank(self, bank: Bank64) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO workspace_state (key, value_json, updated_at)
                VALUES ('working_bank', ?, ?)
                ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at
                """,
                (json.dumps(bank.to_dict()), time.time()),
            )
            conn.commit()

    def load_working_bank(self) -> Optional[Bank64]:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT value_json FROM workspace_state WHERE key = 'working_bank'"
            ).fetchone()
            if not row:
                return None
            try:
                return Bank64.from_dict(json.loads(row["value_json"]))
            except Exception:
                return None

    # ------------------------------------------------------------------
    # Snapshot CRUD
    # ------------------------------------------------------------------

    def create_snapshot(
        self,
        bank: Bank64,
        label: str = "",
        kind: str = "manual",
        notes: str = "",
    ) -> Dict[str, Any]:
        """Store a full 64-pattern + config snapshot in the vault.

        kind: 'manual' | 'hardware_pull' | 'auto_pre_push' | 'imported' | 'pre_restore'
        """
        snap_id = uuid.uuid4().hex[:12]
        now = time.time()
        non_empty = sum(1 for sid in all_slot_ids() if not bank.get(sid).is_empty())
        if not label.strip():
            ts = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(now))
            kind_prefix = {
                "manual": "Backup",
                "hardware_pull": "HW Dump",
                "auto_pre_push": "Auto Pre-Push",
                "imported": "Imported",
                "pre_restore": "Pre-Restore",
            }.get(kind, "Snapshot")
            label = f"{kind_prefix} · {ts}"

        payload = bank.to_dict()
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO snapshots (
                    id, created_at, label, kind, device_model, firmware, notes,
                    non_empty_count, payload_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    snap_id,
                    now,
                    label.strip()[:96],
                    kind,
                    bank.device_model,
                    bank.firmware,
                    notes.strip()[:500],
                    non_empty,
                    json.dumps(payload),
                ),
            )
            conn.commit()

        return {
            "id": snap_id,
            "created_at": now,
            "label": label.strip()[:96],
            "kind": kind,
            "device_model": bank.device_model,
            "firmware": bank.firmware,
            "notes": notes.strip()[:500],
            "non_empty_count": non_empty,
        }

    def list_snapshots(self, limit: int = 100) -> List[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT id, created_at, label, kind, device_model, firmware, notes, non_empty_count
                FROM snapshots
                ORDER BY created_at DESC
                LIMIT ?
                """,
                (max(1, min(500, int(limit))),),
            ).fetchall()
            return [dict(r) for r in rows]

    def get_snapshot(self, snap_id: str) -> Optional[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM snapshots WHERE id = ?", (snap_id,)
            ).fetchone()
            if not row:
                return None
            bank = Bank64.from_dict(json.loads(row["payload_json"]))
            return {
                "id": row["id"],
                "created_at": row["created_at"],
                "label": row["label"],
                "kind": row["kind"],
                "device_model": row["device_model"],
                "firmware": row["firmware"],
                "notes": row["notes"],
                "non_empty_count": row["non_empty_count"],
                "bank": bank,
            }

    def update_snapshot_meta(self, snap_id: str, label: Optional[str] = None, notes: Optional[str] = None) -> bool:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT label, notes FROM snapshots WHERE id = ?", (snap_id,)).fetchone()
            if not row:
                return False
            new_label = label.strip()[:96] if label is not None else row["label"]
            new_notes = notes.strip()[:500] if notes is not None else row["notes"]
            conn.execute(
                "UPDATE snapshots SET label = ?, notes = ? WHERE id = ?",
                (new_label, new_notes, snap_id),
            )
            conn.commit()
            return True

    def delete_snapshot(self, snap_id: str) -> bool:
        with self._lock, self._connect() as conn:
            cur = conn.execute("DELETE FROM snapshots WHERE id = ?", (snap_id,))
            conn.commit()
            return cur.rowcount > 0

    # ------------------------------------------------------------------
    # Diffing & Selective Restore
    # ------------------------------------------------------------------

    @staticmethod
    def diff_banks(current: Bank64, reference: Bank64) -> Dict[str, Any]:
        """Compare 64 slots + hardware config between `current` and `reference` bank."""
        changed_slots: List[str] = []
        added_slots: List[str] = []
        cleared_slots: List[str] = []
        slot_status: Dict[str, str] = {}

        for sid in all_slot_ids():
            cur_p = current.get(sid)
            ref_p = reference.get(sid)
            if cur_p.hardware_signature() == ref_p.hardware_signature():
                slot_status[sid] = "same"
            elif ref_p.is_empty() and not cur_p.is_empty():
                slot_status[sid] = "added"
                added_slots.append(sid)
                changed_slots.append(sid)
            elif not ref_p.is_empty() and cur_p.is_empty():
                slot_status[sid] = "cleared"
                cleared_slots.append(sid)
                changed_slots.append(sid)
            else:
                slot_status[sid] = "modified"
                changed_slots.append(sid)

        config_changed = current.config.to_dict() != reference.config.to_dict()
        return {
            "total_changed": len(changed_slots),
            "changed_slots": changed_slots,
            "added_slots": added_slots,
            "cleared_slots": cleared_slots,
            "config_changed": config_changed,
            "slot_status": slot_status,
        }

    # ------------------------------------------------------------------
    # Portable .303bak File Export / Import
    # ------------------------------------------------------------------

    @staticmethod
    def export_303bak(bank: Bank64, label: str = "", notes: str = "") -> bytes:
        envelope = {
            "format": "SMILEY-303-BACKUP",
            "version": BACKUP_FORMAT_VERSION,
            "exported_at": time.time(),
            "label": label or f"SMILEY-303 Backup ({bank.device_model})",
            "notes": notes,
            "bank": bank.to_dict(),
        }
        return json.dumps(envelope, indent=2).encode("utf-8")

    @staticmethod
    def import_303bak(raw_bytes: bytes) -> Dict[str, Any]:
        data = json.loads(raw_bytes.decode("utf-8"))
        if isinstance(data, dict) and "bank" in data:
            bank = Bank64.from_dict(data["bank"])
            return {
                "bank": bank,
                "label": str(data.get("label", "Imported Backup")),
                "notes": str(data.get("notes", "")),
                "exported_at": float(data.get("exported_at", time.time())),
            }
        # Also tolerate raw Bank64 JSON dict
        if isinstance(data, dict) and "patterns" in data:
            bank = Bank64.from_dict(data)
            return {
                "bank": bank,
                "label": "Imported Bank JSON",
                "notes": "",
                "exported_at": time.time(),
            }
        raise ValueError("Invalid .303bak file format")
