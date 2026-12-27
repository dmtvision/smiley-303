"""End-to-end FastAPI & WebSocket integration tests using the Virtual TD-3-MO Simulator."""

from fastapi.testclient import TestClient

from acid303.server import create_app


def test_full_api_workflow(tmp_path):
    app = create_app(vault_path=tmp_path / "test_vault.db", auto_connect=False)
    with TestClient(app) as client:
        # 1. Bootstrap & Frontend HTML served
        r_html = client.get("/")
        assert r_html.status_code == 200
        assert "SMILEY" in r_html.text

        boot = client.get("/api/bootstrap").json()
        assert boot["status"]["simulated"] is True
        assert boot["status"]["device_model"] == "TD-3-MO"
        assert len(boot["genres"]) == 12
        assert len(boot["bank"]["patterns"]) == 64
        assert len(boot["snapshots"]) >= 1

        # 2. Generate pattern + 8-variation arc + transform
        gen = client.post(
            "/api/generate",
            json={"slot_id": "3A1", "genre": "psytrance_rolling", "root_note": "F", "chaos": 0.4},
        ).json()
        assert gen["pattern"]["slot_id"] == "3A1"
        assert gen["pattern"]["steps"][0]["gate"] == "rest"

        arc = client.post(
            "/api/generate-arc",
            json={"group": 2, "section": "B", "genre": "acid_techno", "root_note": "A"},
        ).json()
        assert len(arc["patterns"]) == 8
        assert arc["patterns"][0]["slot_id"] == "3B1"

        tx = client.post("/api/transform", json={"slot_id": "3A1", "op": "transpose", "semitones": 2}).json()
        assert tx["pattern"]["slot_id"] == "3A1"

        # 3. Copy/Swap slots in Bank 64
        cp = client.post("/api/bank/copy", json={"src": "3A1", "dst": "3A2", "swap": False}).json()
        assert cp["bank"]["patterns"]["3A2"]["signature"] == cp["bank"]["patterns"]["3A1"]["signature"]

        # 4. Push & Pull in Simulator (creates auto pre-push + HW dump snapshots)
        push = client.post("/api/hardware/push-slots", json={"slot_ids": ["3A1", "3A2"], "auto_snapshot": True}).json()
        assert push["written"] == 2
        assert push["snapshot"]["kind"] == "auto_pre_push"

        pull = client.post("/api/hardware/pull-all").json()
        assert pull["snapshot"]["kind"] == "hardware_pull"

        # 5. Scratch-slot hardware audition & TD-3-MO CC74 / LFO
        scratch = client.post(
            "/api/hardware/audition-scratch",
            json={"slot_id": "3A1", "scratch_slot": "4B8", "start_clock": False},
        ).json()
        assert scratch["ok"] is True and scratch["scratch_slot"] == "4B8"

        cc = client.post("/api/hardware/cc74", json={"value": 92, "force": True}).json()
        assert cc["value"] == 92

        mod = client.post("/api/mod", json={"lfos": [{}, {"on": True, "target": "pitch", "rate": 2, "depth": 30}]}).json()["mod"]
        assert mod["cutoff"] == 92
        assert mod["lfos"][0]["on"] is False
        assert mod["lfos"][1] == {"on": True, "target": "pitch", "shape": "sine", "rate": 2, "depth": 30}
        assert client.get("/api/bootstrap").json()["status"]["mod"] == mod

        # 6. Export .seq, .syx, .mid, and .303bak + Vault restore
        assert len(client.get("/api/export/slot/3A1?fmt=seq").content) >= 146
        assert client.get("/api/export/slot/3A1?fmt=syx").content[0] == 0xF0
        assert client.get("/api/export/slot/3A1?fmt=mid").content[:4] == b"MThd"
        assert b"SMILEY-303-BACKUP" in client.get("/api/export/303bak").content

        snaps = client.get("/api/vault/snapshots").json()["snapshots"]
        first_snap_id = snaps[-1]["id"]
        rest = client.post(
            f"/api/vault/restore/{first_snap_id}",
            json={"mode": "slots", "slot_ids": ["1A1"], "push_to_hardware": False},
        ).json()
        assert rest["restored_count"] == 1

        # 7. WebSocket handshake
        with client.websocket_connect("/ws") as ws:
            hello = ws.receive_json()
            assert hello["type"] == "status"
            ws.send_json({"type": "cc74", "value": 80})
