"""Unit tests for the Persistent Backup Vault, 64-slot Diffing, and .303bak Portability."""

from acid303.midi_engine import build_starter_bank
from acid303.models import Pattern, Step
from acid303.vault import BackupVault


def test_vault_snapshot_diff_and_303bak_roundtrip(tmp_path):
    vault = BackupVault(db_path=tmp_path / "vault.db")
    bank = build_starter_bank()
    vault.save_working_bank(bank)

    loaded = vault.load_working_bank()
    assert loaded is not None
    assert loaded.get("1A1").hardware_signature() == bank.get("1A1").hardware_signature()

    snap1 = vault.create_snapshot(bank, label="Live Set v1", kind="manual", notes="Before club gig")
    snaps = vault.list_snapshots()
    assert len(snaps) == 1
    assert snaps[0]["label"] == "Live Set v1"

    # Modify 2 slots in working bank and verify 64-slot diff
    bank.set("1A1", Pattern(group=0, pattern=0, length=16, steps=[Step(pitch=36, gate="note", accent=True)] * 16))
    bank.set("4B8", Pattern(group=3, pattern=15, length=8, steps=[Step(pitch=24, gate="note")] * 8 + [Step(gate="rest")] * 8))

    fetched = vault.get_snapshot(snap1["id"])
    assert fetched is not None
    diff = vault.diff_banks(bank, fetched["bank"])
    assert diff["total_changed"] == 2
    assert diff["slot_status"]["1A1"] == "modified"
    assert diff["slot_status"]["4B8"] == "added"
    assert diff["slot_status"]["1A2"] == "same"

    # Update metadata & export/import portable .303bak
    assert vault.update_snapshot_meta(snap1["id"], label="Renamed Set", notes="Updated notes")
    bak_bytes = vault.export_303bak(bank, label="Portable Export", notes="Full backup")
    imported = vault.import_303bak(bak_bytes)
    assert imported["label"] == "Portable Export"
    assert imported["bank"].get("1A1").hardware_signature() == bank.get("1A1").hardware_signature()
    assert imported["bank"].get("4B8").length == 8

    assert vault.delete_snapshot(snap1["id"]) is True
    assert len(vault.list_snapshots()) == 0
