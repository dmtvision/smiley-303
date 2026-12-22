"""Nothing the user made may be lost silently: cancelled pulls, failed or overwriting pushes, imports."""

import json

from fastapi.testclient import TestClient

from acid303.models import Bank64, Pattern, Step
from acid303.server import create_app


def _app(tmp_path):
    app = create_app(vault_path=tmp_path / "vault.db", auto_connect=False)
    return app, app.state.ctx


def _patterns(client):
    return client.get("/api/bank").json()["bank"]["patterns"]


def _riff(slot_group, slot_pattern, pitch):
    steps = [Step(pitch=pitch, gate="note")] + [Step(pitch=24, gate="rest") for _ in range(15)]
    return Pattern(group=slot_group, pattern=slot_pattern, length=16, steps=steps)


class _UnpluggedPort:
    """A MIDI port whose cable is pulled out after `ok` pattern writes."""

    def __init__(self, ok=0):
        self.ok = ok

    def send(self, msg):
        if msg.type != "sysex":
            return
        if self.ok <= 0:
            raise OSError("device unplugged")
        self.ok -= 1

    def close(self):
        pass


def _on_hardware(ctx, port):
    ctx.engine._out_port, ctx.engine.simulated, ctx.engine.connected = port, False, True
    ctx.engine.sysex_pacing_ms = 20


def test_cancelled_pull_changes_nothing(tmp_path):
    app, ctx = _app(tmp_path)
    with TestClient(app) as client:
        before = _patterns(client)
        snaps = len(client.get("/api/vault/snapshots").json()["snapshots"])
        real_pull = ctx.engine.pull_pattern

        def pull_then_cancel(sid, retries=3):
            if sid == "1A5":
                ctx.engine.cancel_transfer()
            return real_pull(sid, retries)

        ctx.engine.pull_pattern = pull_then_cancel
        res = client.post("/api/hardware/pull-all")
        assert res.status_code == 409
        assert "not changed" in res.json()["detail"]
        assert _patterns(client) == before
        assert len(client.get("/api/vault/snapshots").json()["snapshots"]) == snaps


def test_pull_backs_up_edits_that_are_in_no_backup(tmp_path):
    app, _ctx = _app(tmp_path)
    with TestClient(app) as client:
        client.post("/api/generate", json={"slot_id": "4A1", "genre": "acid_house", "seed": 7})
        mine = _patterns(client)["4A1"]["signature"]
        snaps = client.post("/api/hardware/pull-all").json()["snapshots"]
        assert _patterns(client)["4A1"]["signature"] != mine  # replaced by the TD-3's
        saved = client.get(f"/api/vault/snapshot/{snaps[1]['id']}").json()
        assert saved["label"].startswith("Pre-Pull")
        assert saved["bank"]["patterns"]["4A1"]["signature"] == mine


def test_push_first_saves_what_the_td3_held(tmp_path):
    app, ctx = _app(tmp_path)
    with TestClient(app) as client:
        ctx.engine.sim_bank.set("1A1", _riff(0, 0, 30))  # made on the TD-3 itself
        on_device = ctx.engine.sim_bank.get("1A1").hardware_signature()
        body = {"slot_ids": ["1A1", "1A2"], "auto_snapshot": False, "backup_device": True}
        res = client.post("/api/hardware/push-slots", json=body).json()
        assert res["written"] == 2
        saved = client.get(f"/api/vault/snapshot/{res['device_snapshot']['id']}").json()
        assert saved["bank"]["patterns"]["1A1"]["signature"] == on_device
        assert "1A1" in saved["notes"] and "1A2" not in saved["notes"]

        # Writing again over content that came from this app does not fill the vault with copies.
        client.post("/api/transform", json={"slot_id": "1A1", "op": "transpose", "semitones": 1})
        assert client.post("/api/hardware/push-slots", json=body).json()["device_snapshot"] is None


def test_push_is_refused_when_the_td3_does_not_answer(tmp_path):
    app, ctx = _app(tmp_path)
    with TestClient(app) as client:
        port = _UnpluggedPort(ok=99)
        _on_hardware(ctx, port)
        ctx.engine.in_port_name = "TD-3"
        ctx.engine._wait_sysex_reply = lambda *_a, **_k: None
        res = client.post("/api/hardware/push-slots", json={"slot_ids": ["1A1"]})
        assert res.status_code == 504
        assert "Nothing was written" in res.json()["detail"]
        assert port.ok == 96  # three read requests, no write


def test_failed_push_is_reported_and_counts_only_written_slots(tmp_path):
    app, ctx = _app(tmp_path)
    with TestClient(app) as client:
        ctx.hw_signatures.clear()
        _on_hardware(ctx, _UnpluggedPort(ok=1))
        res = client.post("/api/hardware/push-slots", json={"slot_ids": ["1A1", "1A2", "1A3"]})
        assert res.status_code == 504
        assert "1 of 3" in res.json()["detail"]
        assert list(ctx.hw_signatures) == ["1A1"]


def test_restore_still_updates_the_app_when_the_push_fails(tmp_path):
    app, ctx = _app(tmp_path)
    with TestClient(app) as client:
        snap = client.get("/api/vault/snapshots").json()["snapshots"][0]
        original = _patterns(client)["1A1"]["signature"]
        client.post("/api/bank/clear", json={"slot_ids": ["1A1"]})
        _on_hardware(ctx, _UnpluggedPort())
        body = {"mode": "slots", "slot_ids": ["1A1"], "push_to_hardware": True}
        res = client.post(f"/api/vault/restore/{snap['id']}", json=body)
        assert res.status_code == 200
        assert res.json()["pushed_to_hardware"] == 0
        assert "not reachable" in res.json()["push_error"]
        assert res.json()["bank"]["patterns"]["1A1"]["signature"] == original


def test_pattern_import_is_backed_up_and_slots_can_be_put_back(tmp_path):
    app, _ctx = _app(tmp_path)
    with TestClient(app) as client:
        before = _patterns(client)
        syx = client.get("/api/export/slot/1A1?fmt=syx").content
        res = client.post(
            "/api/import/patterns",
            files=[("files", ("riff.syx", syx, "application/octet-stream"))],
            data={"target_slot": "1A2"},
        ).json()
        assert res["bank"]["patterns"]["1A2"]["signature"] != before["1A2"]["signature"]
        saved = client.get(f"/api/vault/snapshot/{res['snapshots'][0]['id']}").json()
        assert saved["label"].startswith("Pre-Import")
        assert saved["bank"]["patterns"]["1A2"]["signature"] == before["1A2"]["signature"]

        assert client.put("/api/bank/slots", json={"patterns": [before["1A2"]]}).status_code == 200
        assert _patterns(client)["1A2"] == before["1A2"]
        assert client.put("/api/bank/slots", json={"patterns": [{"slot_id": "9Z9"}]}).status_code == 400


def test_edits_are_heard_in_a_running_chain(tmp_path):
    app, ctx = _app(tmp_path)
    with TestClient(app) as client:
        client.post("/api/transport", json={"chain": ["1A1", "1A2"]})
        client.post("/api/transform", json={"slot_id": "1A2", "op": "transpose", "semitones": 3})
        assert ctx.engine._pattern_chain[1].hardware_signature() == ctx.bank.get("1A2").hardware_signature()


def test_last_edit_is_saved_when_the_app_closes(tmp_path):
    app, _ctx = _app(tmp_path)
    with TestClient(app) as client:
        client.post("/api/bank/clear", json={"slot_ids": ["1A1"]})
    reopened, ctx = _app(tmp_path)
    assert ctx.bank.get("1A1").is_empty()
    ctx.engine.shutdown()
    assert isinstance(ctx.bank, Bank64) and json.dumps(ctx.bank.to_dict())
