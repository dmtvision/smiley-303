"""File import/export round-trips and safety checks for the desktop server (Simulator only)."""

import importlib
from pathlib import Path

from fastapi.testclient import TestClient

from acid303.server import create_app

ROOT = Path(__file__).resolve().parent.parent


def _client(tmp_path):
    return TestClient(create_app(vault_path=tmp_path / "vault.db", auto_connect=False))


def test_importing_server_module_has_no_side_effects():
    # Importing must not build the app: that would open the user's vault and the USB MIDI ports.
    server = importlib.import_module("acid303.server")
    assert not hasattr(server, "app")


def test_frontend_files_are_not_cached_stale(tmp_path):
    with _client(tmp_path) as client:
        assert client.get("/").headers["cache-control"] == "no-cache"
        assert client.get("/static/js/app.js").headers["cache-control"] == "no-cache"
        assert "cache-control" not in client.get("/api/bank").headers


def test_pattern_file_round_trips(tmp_path):
    with _client(tmp_path) as client:
        src = client.get("/api/bank").json()["bank"]["patterns"]["1A1"]
        for fmt in ("seq", "syx", "mid"):
            data = client.get(f"/api/export/slot/1A1?fmt={fmt}").content
            res = client.post(
                "/api/import/patterns",
                files=[("files", (f"roundtrip.{fmt}", data, "application/octet-stream"))],
                data={"target_slot": "4A1"},
            )
            assert res.status_code == 200, res.text
            assert res.json()["imported_slots"] == ["4A1"]
            got = res.json()["bank"]["patterns"]["4A1"]
            assert [s["gate"] for s in got["steps"]] == [s["gate"] for s in src["steps"]], fmt
            # Seq and SysEx store exact pitches; MIDI too (same octave offset both ways).
            played = [i for i, s in enumerate(src["steps"]) if s["gate"] == "note"]
            assert [got["steps"][i]["pitch"] for i in played] == [src["steps"][i]["pitch"] for i in played], fmt


def test_bank_syx_and_303bak_round_trips(tmp_path):
    with _client(tmp_path) as client:
        syx = client.get("/api/export/bank-syx").content
        res = client.post("/api/import/patterns", files=[("files", ("bank.syx", syx, "application/octet-stream"))])
        assert res.status_code == 200
        assert len(res.json()["imported_slots"]) == 64
        # .syx holds only what the TD-3 stores (no names); .303bak must keep everything.
        bank = res.json()["bank"]["patterns"]

        bak = client.get("/api/export/303bak").content
        res = client.post("/api/import/303bak", files={"file": ("full.303bak", bak, "application/json")})
        assert res.status_code == 200
        got = res.json()["bank"]["patterns"]
        assert all(got[sid]["signature"] == bank[sid]["signature"] for sid in bank)


def test_corrupt_or_unknown_files_are_rejected_cleanly(tmp_path):
    with _client(tmp_path) as client:
        before = client.get("/api/bank").json()
        for name in ("broken.seq", "broken.syx", "broken.mid"):
            res = client.post(
                "/api/import/patterns",
                files=[("files", (name, b"\x00\x01garbage", "application/octet-stream"))],
            )
            assert res.status_code == 400, (name, res.status_code, res.text)
            assert name in res.json()["detail"]
        res = client.post("/api/import/patterns", files=[("files", ("notes.txt", b"hello", "text/plain"))])
        assert res.status_code == 400
        assert client.get("/api/bank").json()["bank"]["patterns"] == before["bank"]["patterns"]

        res = client.post("/api/import/303bak", files={"file": ("bad.303bak", b"{not json", "application/json")})
        assert res.status_code == 400


def test_oversized_uploads_are_refused(tmp_path):
    big = b"\xf0" + b"\x00" * (5 * 1024 * 1024 + 10) + b"\xf7"
    with _client(tmp_path) as client:
        res = client.post("/api/import/patterns", files=[("files", ("huge.syx", big, "application/octet-stream"))])
        assert res.status_code == 413
        res = client.post("/api/import/303bak", files={"file": ("huge.303bak", big, "application/json")})
        assert res.status_code == 413


def test_good_files_still_import_when_one_file_is_bad(tmp_path):
    with _client(tmp_path) as client:
        seq = client.get("/api/export/slot/1A1?fmt=seq").content
        res = client.post(
            "/api/import/patterns",
            files=[
                ("files", ("good.seq", seq, "application/octet-stream")),
                ("files", ("bad.mid", b"nope", "application/octet-stream")),
            ],
        )
        assert res.status_code == 200
        body = res.json()
        assert len(body["imported_slots"]) == 1
        assert any("bad.mid" in e for e in body["errors"])


def test_shared_ui_files_are_identical_in_both_editions():
    shared = ["audio_engine.js", "bank_ui.js", "hardware_ui.js", "help_text.js",
              "mod_core.js", "mod_ui.js",
              "sequencer_ui.js", "sparkline.js", "td3_link.js", "vault_ui.js"]
    for name in shared:
        a = (ROOT / "frontend" / "js" / name).read_bytes()
        b = (ROOT / "web" / "js" / name).read_bytes()
        assert a == b, f"frontend/js/{name} and web/js/{name} differ: run scripts/sync_web.py"
    assert (ROOT / "frontend/css/style.css").read_bytes() == (ROOT / "web/css/style.css").read_bytes()
