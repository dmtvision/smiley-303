/**
 * SMILEY-303 Main Application Controller:
 * - Coordinates REST API + real-time WebSocket telemetry
 * - Synchronizes WebAudio 303/909 Engine with Backend 1ms MIDI Engine
 * - Manages Undo/Redo stack, Tap Tempo, Keyboard Shortcuts, Modals & Toasts
 */

import { AcidAudioEngine } from "./audio_engine.js";
import { BankExplorerView } from "./bank_ui.js";
import { HardwareDrawer } from "./hardware_ui.js";
import { SequencerView } from "./sequencer_ui.js";
import { escapeHtml } from "./sparkline.js";
import { VaultView } from "./vault_ui.js";
import { installHelpText, QUICK_GUIDE, SHORTCUTS } from "./help_text.js";

class Smiley303App {
  constructor() {
    this.audio = new AcidAudioEngine();
    this.ws = null;
    this.currentView = "sequencer";

    this.state = {
      status: {},
      ports: {},
      activeSlot: "1A1",
      bank: null,
      genres: [],
      scales: [],
      snapshots: [],
      diffVsLatest: null,
      hwSignatures: {},
      autoWriteHw: false,
      monitor: [],
      chain: [],
      activeChainIndex: -1,
    };

    this.undoStack = [];
    this.redoStack = [];
    this.tapTimes = [];
    this._pendingSaves = new Map(); // slot -> edit waiting to be saved
    this._autoWriteTimer = null;
    this._cc74Throttle = 0;

    this.seqView = new SequencerView(document.getElementById("view-sequencer"), this);
    this.bankView = new BankExplorerView(document.getElementById("view-bank"), this);
    this.vaultView = new VaultView(document.getElementById("view-vault"), this);
    this.hwDrawer = new HardwareDrawer(
      document.getElementById("hardware-drawer"),
      document.getElementById("hardware-drawer-content"),
      document.getElementById("hardware-drawer-backdrop"),
      this
    );

    this._bindGlobalUI();
    this._bindShortcuts();
    installHelpText(document.body);
    this.init();
  }

  async init() {
    const data = await this.api("/api/bootstrap");
    if (!data) return;

    this.state.status = data.status;
    this.state.ports = data.ports;
    this.state.activeSlot = data.active_slot || "1A1";
    this.state.bank = data.bank;
    this.state.genres = data.genres || [];
    this.state.scales = data.scales || [];
    this.state.snapshots = data.snapshots || [];
    this.state.diffVsLatest = data.diff_vs_latest;
    this.state.hwSignatures = data.hw_signatures || {};
    this.state.monitor = data.monitor || [];

    const active = this.getActivePattern();
    if (active) {
      this.seqView.setOriginalForCompare(active);
      this.audio.updatePatch(active.patch);
    }

    this.syncTopbar();
    this.renderAll();
    this.connectWebSocket();
  }

  // ---------------- Network & WebSocket ----------------

  async api(url, opts = {}) {
    try {
      const headers = opts.body instanceof FormData ? {} : { "Content-Type": "application/json" };
      const resp = await fetch(url, { ...opts, headers: { ...headers, ...(opts.headers || {}) } });
      if (!resp.ok) {
        let detail = `HTTP ${resp.status}`;
        try {
          const errJson = await resp.json();
          if (errJson.detail) detail = errJson.detail;
        } catch {}
        this.toast(detail, true);
        return null;
      }
      return await resp.json();
    } catch (err) {
      this.toast(`Connection error: ${err.message}`, true);
      return null;
    }
  }

  connectWebSocket() {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    this.ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        this._handleWsMessage(msg);
      } catch {}
    };
    this.ws.onclose = () => {
      setTimeout(() => this.connectWebSocket(), 1500);
    };
  }

  _handleWsMessage(msg) {
    if (msg.type === "step") {
      const mode = this.state.status.output_mode || "both";
      const playSynth = mode === "synth" || mode === "both";
      this.audio.triggerStep(msg, playSynth);
      this.seqView.setPlayingStep(msg.step);

      // Subtle Acid Smiley logo beat pulse on downbeats (0, 4, 8, 12)
      if (msg.step % (msg.triplet ? 3 : 4) === 0) {
        const svg = document.querySelector(".smiley-svg");
        if (svg) {
          svg.classList.add("beat-pulse");
          setTimeout(() => svg.classList.remove("beat-pulse"), 95);
        }
      }

      if (msg.chain_index !== this.state.activeChainIndex) {
        this.state.activeChainIndex = msg.chain_index;
        if (this.currentView === "sequencer") this.seqView._renderChainBar();
      }
    } else if (msg.type === "transport") {
      this.state.status.playing = Boolean(msg.playing);
      if (!msg.playing) {
        this.audio.silence();
        this.seqView.setPlayingStep(-1);
      }
      this.syncTopbar();
    } else if (msg.type === "mod") {
      this.audio.setMod(msg.cutoff, msg.offsets);
      if (this.currentView === "sequencer") this.seqView.modRack?.onMod(msg);
    } else if (msg.type === "status") {
      this.state.status = msg.status;
      this.syncTopbar();
    } else if (msg.type === "transfer") {
      const pct = Math.round((msg.done / Math.max(1, msg.total)) * 100);
      this.showBanner(
        `${{ pull: "PULLING FROM TD-3", backup: "SAVING WHAT THE TD-3 HOLDS" }[msg.op] || "PUSHING TO TD-3"} · Slot ${msg.slot_id} (${msg.done}/${msg.total})`,
        { progress: pct, cancelable: true }
      );
    } else if (msg.type === "transfer_done") {
      this.hideBanner();
    } else if (msg.type === "midi_log" && msg.entry) {
      this.state.monitor.push(msg.entry);
      if (this.state.monitor.length > 250) this.state.monitor.shift();
      this.hwDrawer.appendMonitorEntry(msg.entry);
    }
  }

  // ---------------- Core State & Editing ----------------

  getActivePattern() {
    if (!this.state.bank) return null;
    return this.state.bank.patterns[this.state.activeSlot];
  }

  async selectActiveSlot(slotId) {
    const sid = slotId.toUpperCase();
    if (!this.state.bank || !this.state.bank.patterns[sid]) return;
    this.state.activeSlot = sid;
    this.undoStack = [];
    this.redoStack = [];
    const pat = this.getActivePattern();
    this.seqView.setOriginalForCompare(pat);
    this.audio.updatePatch(pat.patch);
    this.renderAll();

    await this.api("/api/transport", {
      method: "POST",
      body: JSON.stringify({ active_slot: sid }),
    });
  }

  pushUndoSnapshot() {
    const cur = this.getActivePattern();
    if (!cur) return;
    this.undoStack.push(JSON.parse(JSON.stringify(cur)));
    if (this.undoStack.length > 50) this.undoStack.shift();
    this.redoStack = [];
  }

  undo() {
    if (this.undoStack.length === 0) return this.toast("Nothing to undo.");
    const cur = this.getActivePattern();
    this.redoStack.push(JSON.parse(JSON.stringify(cur)));
    const prev = this.undoStack.pop();
    this.commitPatternEdit(prev, { skipHistory: true });
  }

  redo() {
    if (this.redoStack.length === 0) return this.toast("Nothing to redo.");
    const cur = this.getActivePattern();
    this.undoStack.push(JSON.parse(JSON.stringify(cur)));
    const nxt = this.redoStack.pop();
    this.commitPatternEdit(nxt, { skipHistory: true });
  }

  commitPatternEdit(updatedPat, opts = {}) {
    const sid = updatedPat.slot_id || this.state.activeSlot;
    if (!opts.skipHistory) this.pushUndoSnapshot();
    if (!opts.keepCompare) this.seqView.compareActive = false;

    this.state.bank.patterns[sid] = updatedPat;

    // 1. REAL-TIME 0ms MIDI ENGINE UPDATE OVER WEBSOCKET!
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "live_pattern", pattern: updatedPat }));
    }

    // 2. Fast lightweight UI update (avoid rebuilding side drawer DOM on step clicks/drags!)
    if (this.currentView === "sequencer") {
      this.seqView.renderFast(updatedPat, Boolean(opts.patchChanged));
    } else {
      this.renderAll();
    }

    // Persist in the background and get the pattern's canonical signature back.
    clearTimeout(this._pendingSaves.get(sid)?.timer);
    const save = async () => {
      this._pendingSaves.delete(sid);
      const res = await this.api(`/api/bank/slot/${sid}`, {
        method: "PUT",
        body: JSON.stringify(updatedPat),
      });
      // A newer edit may have been made while this one was being saved: keep the newer one.
      if (res && res.pattern && this.state.bank.patterns[sid] === updatedPat) {
        this.state.bank.patterns[sid] = res.pattern;
        this.state.diffVsLatest = res.diff_vs_latest;
        this.syncTopbar();
        if (this.currentView === "sequencer" && this.state.activeSlot === sid) this.seqView.updateSyncBar(res.pattern);
        if (this.currentView === "bank") this.bankView.render();
      }
    };
    this._pendingSaves.set(sid, { save, timer: setTimeout(save, 60) });

    if (!opts.skipAutoWrite) this.scheduleAutoWrite(sid);
  }

  /** Save edits that are still waiting for their short delay (before anything that uses the bank). */
  async flushEdits() {
    const pending = [...this._pendingSaves.values()];
    for (const p of pending) clearTimeout(p.timer);
    await Promise.all(pending.map((p) => p.save()));
  }

  /** AUTO-WRITE: write the slot to the TD-3 shortly after the last edit. */
  scheduleAutoWrite(sid) {
    if (!this.state.autoWriteHw) return;
    clearTimeout(this._autoWriteTimer);
    this._autoWriteTimer = setTimeout(() => this.writeSingleSlotToHardware(sid, { quiet: true }), 450);
  }

  /** Remember some slots before a bank operation. Returns a function that puts them back. */
  rememberSlots(slotIds) {
    const saved = JSON.stringify({ patterns: slotIds.map((sid) => this.state.bank.patterns[sid]) });
    return async () => {
      const res = await this.api("/api/bank/slots", { method: "PUT", body: saved });
      if (!res || !res.bank) return;
      this.state.bank = res.bank;
      this.state.diffVsLatest = res.diff_vs_latest;
      this.syncTopbar();
      this.renderAll();
      this.toast(`Undone (${slotIds.length} slot${slotIds.length > 1 ? "s" : ""} put back).`);
    };
  }

  async pullSingleSlotFromHardware(slotId) {
    await this.flushEdits();
    const res = await this.api(`/api/hardware/pull-slot/${slotId}`, { method: "POST" });
    if (res && res.pattern) {
      if (res.pattern.slot_id === this.state.activeSlot) this.pushUndoSnapshot(); // your edit stays one Ctrl+Z away
      this.state.bank.patterns[res.pattern.slot_id] = res.pattern;
      if (res.hw_signatures) this.state.hwSignatures = res.hw_signatures;
      this.state.diffVsLatest = res.diff_vs_latest;
      this.syncTopbar();
      this.renderAll();
      this.toast(`Read slot ${slotId} from ${this.state.status.device_model || "TD-3"}.`);
    }
  }

  async writeSingleSlotToHardware(slotId, opts = {}) {
    await this.flushEdits();
    const res = await this.api("/api/hardware/push-slots", {
      method: "POST",
      body: JSON.stringify({ slot_ids: [slotId], auto_snapshot: false, backup_device: !opts.quiet }),
    });
    if (res) {
      if (res.hw_signatures) this.state.hwSignatures = res.hw_signatures;
      if (res.snapshots) this.state.snapshots = res.snapshots;
      this.state.diffVsLatest = res.diff_vs_latest;
      this.syncTopbar();
      if (this.currentView === "sequencer") this.seqView.updateSyncBar(this.getActivePattern());
      if (!opts.quiet) {
        this.toast(`Written ${slotId} to ${this.state.status.device_model || "TD-3"} memory!${res.device_snapshot ? " What it held before is in the VAULT." : ""}`);
      }
    }
  }

  async cycleClockSource() {
    const cur = this.state.status?.config?.clock_source ?? 0;
    // Toggle cleanly between Internal (0 - standalone unplugged!) and MIDI USB (2)
    const next = cur === 0 ? 2 : 0;
    const res = await this.api("/api/hardware/clock-source", {
      method: "POST",
      body: JSON.stringify({ source: next }),
    });
    if (res && res.status) {
      this.state.status = res.status;
      this.syncTopbar();
      const name = next === 0 ? "INTERNAL (Safe to unplug & play standalone)" : "MIDI USB (Synced to DAW / Computer)";
      this.toast(`TD-3 Clock Source → ${name}`);
    }
  }

  previewSingleNote(pitch, accent = false) {
    const mode = this.state.status.output_mode || "both";
    if (mode === "synth" || mode === "both") {
      this.audio.previewNote(pitch, accent, 0.17);
    }
    if (mode === "midi" || mode === "both") {
      this.api("/api/preview-note", { method: "POST", body: JSON.stringify({ pitch, accent, duration_ms: 170 }) });
    }
  }

  sendCC74Fast(val) {
    this.audio.setCC74(val);
    const now = performance.now();
    if (now - this._cc74Throttle < 22) return;
    this._cc74Throttle = now;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "cc74", value: val }));
    } else {
      this.api("/api/hardware/cc74", { method: "POST", body: JSON.stringify({ value: val }) });
    }
  }

  // ---------------- Transport & Chain ----------------

  async togglePlay() {
    this.audio.ensureContext();
    const res = await this.api("/api/transport", {
      method: "POST",
      body: JSON.stringify({ action: "toggle", active_slot: this.state.activeSlot }),
    });
    if (res) {
      this.state.status = res.status;
      if (!res.status.playing) {
        this.audio.silence();
        this.seqView.setPlayingStep(-1);
      }
      this.syncTopbar();
    }
  }

  async setBpm(bpm) {
    const clamped = Math.max(40, Math.min(240, Math.round(Number(bpm) || 128)));
    document.getElementById("input-bpm").value = String(clamped);
    const res = await this.api("/api/transport", {
      method: "POST",
      body: JSON.stringify({ bpm: clamped }),
    });
    if (res) this.state.status = res.status;
  }

  tapTempo() {
    const now = performance.now();
    this.tapTimes = this.tapTimes.filter((t) => now - t < 2500);
    this.tapTimes.push(now);
    if (this.tapTimes.length >= 2) {
      let sum = 0;
      for (let i = 1; i < this.tapTimes.length; i++) sum += this.tapTimes[i] - this.tapTimes[i - 1];
      const avg = sum / (this.tapTimes.length - 1);
      const bpm = Math.round(60000 / avg);
      if (bpm >= 40 && bpm <= 240) this.setBpm(bpm);
    }
  }

  async addToChain(slotIds) {
    const next = [...this.state.chain, ...slotIds];
    await this.setChain(next);
  }

  async setChain(slotIds) {
    this.state.chain = slotIds;
    this.state.activeChainIndex = slotIds.length > 0 ? 0 : -1;
    await this.api("/api/transport", { method: "POST", body: JSON.stringify({ chain: slotIds }) });
    this.seqView._renderChainBar();
  }

  // ---------------- Hardware Pull / Push / Backup / Import ----------------

  async pullAllFromHardware() {
    const ok = await this.confirmModal(
      "PULL ALL 64 PATTERNS FROM TD-3",
      "Read all 64 pattern slots + device configuration from your TD-3 / TD-3-MO over USB MIDI?\n\nA snapshot of the dump will be automatically archived in the Vault.",
      "↓ PULL ALL 64"
    );
    if (!ok) return;
    await this.flushEdits();
    const res = await this.api("/api/hardware/pull-all", { method: "POST" });
    if (res && res.bank) {
      this.state.bank = res.bank;
      if (res.hw_signatures) this.state.hwSignatures = res.hw_signatures;
      this.state.snapshots = res.snapshots;
      this.state.diffVsLatest = res.diff_vs_latest;
      this.syncTopbar();
      this.renderAll();
      this.toast("Pulled all 64 patterns and archived snapshot to Vault!");
    }
  }

  async confirmAndPushSlots(slotIds) {
    const count = slotIds ? slotIds.length : 64;
    const desc = slotIds
      ? `Write ${count} pattern slot(s) (${slotIds.slice(0, 6).join(", ")}${count > 6 ? "…" : ""}) to your ${this.state.status.device_model || "TD-3"}?`
      : `Write ALL 64 pattern slots to your ${this.state.status.device_model || "TD-3"}?`;
    const ok = await this.confirmModal(
      "PUSH TO HARDWARE",
      `${desc}\n\nSafety: patterns the TD-3 holds in these slots are first read and saved to the Vault.`,
      `↑ PUSH ${count} SLOT${count > 1 ? "S" : ""}`
    );
    if (!ok) return;

    await this.flushEdits();
    const res = await this.api("/api/hardware/push-slots", {
      method: "POST",
      body: JSON.stringify({ slot_ids: slotIds, auto_snapshot: true }),
    });
    if (res) {
      if (res.hw_signatures) this.state.hwSignatures = res.hw_signatures;
      this.state.snapshots = res.snapshots;
      this.state.diffVsLatest = res.diff_vs_latest;
      this.syncTopbar();
      this.renderAll();
      this.toast(`Pushed ${res.written}/${res.total} slot(s) to hardware. ${res.device_snapshot ? "What the TD-3 held before is in the VAULT." : "Backup saved in the VAULT."}`);
    }
  }

  async promptQuickBackup() {
    const defaultLabel = `Backup ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
    const label = await this.promptModal(
      "CREATE MACHINE SNAPSHOT",
      "Save all 64 patterns, analog patches, and TD-3 configuration into the Backup Vault:",
      defaultLabel
    );
    if (label === null) return;
    const res = await this.api("/api/vault/snapshot", {
      method: "POST",
      body: JSON.stringify({ label, notes: "" }),
    });
    if (res) {
      this.state.snapshots = res.snapshots;
      this.state.diffVsLatest = res.diff_vs_latest;
      this.syncTopbar();
      if (this.currentView === "vault") {
        this.vaultView.selectSnapshot(res.snapshot.id);
      }
      this.toast(`Saved snapshot "${res.snapshot.label}" to Vault!`);
    }
  }

  async upload303Bak(file) {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("load_into_bank", "true");
    const res = await this.api("/api/import/303bak", { method: "POST", body: fd });
    if (res && res.bank) {
      this.state.bank = res.bank;
      this.state.snapshots = res.snapshots;
      this.state.diffVsLatest = res.diff_vs_latest;
      this.syncTopbar();
      this.renderAll();
      this.vaultView.selectSnapshot(res.snapshot.id);
      this.toast(`Imported backup "${file.name}" into Vault and loaded into working bank!`);
    }
  }

  async uploadPatternFiles(fileList) {
    await this.flushEdits();
    const undo = this.rememberSlots(Object.keys(this.state.bank.patterns));
    const fd = new FormData();
    for (const f of fileList) fd.append("files", f);
    if (fileList.length === 1) fd.append("target_slot", this.state.activeSlot);
    const res = await this.api("/api/import/patterns", { method: "POST", body: fd });
    if (res && res.bank) {
      this.state.bank = res.bank;
      if (res.snapshots) this.state.snapshots = res.snapshots;
      this.state.diffVsLatest = res.diff_vs_latest;
      this.syncTopbar();
      this.renderAll();
      this.toast(`Imported ${res.imported_slots.length} pattern(s): ${res.imported_slots.slice(0, 6).join(", ")}`, false, undo);
      if (res.errors && res.errors.length) this.toast(`Skipped: ${res.errors.join("; ")}`, true);
    }
  }

  downloadExport(kind, params = {}) {
    if (kind === "slot") {
      window.location.href = `/api/export/slot/${params.slotId}?fmt=${params.fmt || "seq"}`;
    } else if (kind === "bank-syx") {
      window.location.href = "/api/export/bank-syx";
    } else if (kind === "303bak") {
      window.location.href = params.snapId ? `/api/export/303bak?snap_id=${encodeURIComponent(params.snapId)}` : "/api/export/303bak";
    }
  }

  // ---------------- View Switching & Global UI ----------------

  switchView(viewName) {
    if (this.currentView === "vault" && viewName !== "vault") {
      this.vaultView.stopAudition();
    }
    this.currentView = viewName;
    document.querySelectorAll(".nav-tab").forEach((t) => {
      t.classList.toggle("active", t.dataset.view === viewName);
    });
    document.querySelectorAll(".view").forEach((v) => {
      v.classList.toggle("active", v.id === `view-${viewName}`);
    });
    this.renderAll();
  }

  renderAll() {
    if (!this.state.bank) return;
    if (this.currentView === "sequencer") this.seqView.render();
    else if (this.currentView === "bank") this.bankView.render();
    else if (this.currentView === "vault") this.vaultView.render();
  }

  syncTopbar() {
    const st = this.state.status || {};
    const dot = document.getElementById("hw-status-dot");
    const txt = document.getElementById("hw-status-text");
    this.seqView.modRack?.adopt(st.mod);
    if (this.state.bank && this.seqView._built) this.seqView._markRack();
    dot.className = "status-dot" + (!st.connected ? " err" : !st.simulated ? " usb" : "");
    txt.textContent = st.connected
      ? `${st.device_model || "TD-3"} · ${st.simulated ? "SIM" : "USB"}`
      : "DISCONNECTED";

    const clkPill = document.getElementById("btn-clock-pill");
    const clkTxt = document.getElementById("hw-clock-text");
    if (clkPill && clkTxt) {
      const src = st.config?.clock_source ?? 0;
      const labels = { 0: "CLK: INT", 1: "CLK: DIN", 2: "CLK: USB", 3: "CLK: TRIG" };
      clkTxt.textContent = labels[src] || "CLK: INT";
      clkPill.classList.toggle("clock-warn", src !== 0);
    }

    const btnPlay = document.getElementById("btn-play-stop");
    btnPlay.classList.toggle("playing", Boolean(st.playing));
    document.getElementById("play-icon").textContent = st.playing ? "■" : "▶";
    document.getElementById("play-label").textContent = st.playing ? "STOP" : "PLAY";

    if (st.bpm) document.getElementById("input-bpm").value = String(Math.round(st.bpm));

    document.querySelectorAll("#output-mode-seg .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.mode === (st.output_mode || "both"));
    });

    document.getElementById("vault-count-badge").textContent = String((this.state.snapshots || []).length);

    const diffPill = document.getElementById("top-diff-pill");
    const changed = this.state.diffVsLatest ? this.state.diffVsLatest.total_changed : 0;
    if (changed > 0) {
      diffPill.style.display = "inline-block";
      diffPill.textContent = String(changed);
    } else {
      diffPill.style.display = "none";
    }
  }

  _bindGlobalUI() {
    document.querySelectorAll(".nav-tab").forEach((tab) => {
      tab.addEventListener("click", () => this.switchView(tab.dataset.view));
    });

    document.getElementById("btn-hardware-drawer").addEventListener("click", () => this.hwDrawer.toggle());
    document.getElementById("btn-clock-pill")?.addEventListener("click", () => this.cycleClockSource());
    document.getElementById("btn-play-stop").addEventListener("click", () => this.togglePlay());
    document.getElementById("input-bpm").addEventListener("change", (e) => this.setBpm(e.target.value));
    document.getElementById("btn-tap-tempo").addEventListener("click", () => this.tapTempo());

    document.getElementById("output-mode-seg").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-mode]");
      if (!btn) return;
      const mode = btn.dataset.mode;
      const res = await this.api("/api/transport", {
        method: "POST",
        body: JSON.stringify({ output_mode: mode }),
      });
      if (res) {
        this.state.status = res.status;
        if (mode === "midi") this.audio.silence();
        this.syncTopbar();
      }
    });

    document.getElementById("select-drums").addEventListener("change", (e) => {
      this.audio.setDrumMode(e.target.value);
    });
    document.getElementById("drum-vol").addEventListener("input", (e) => {
      this.audio.setDrumVolume(Number(e.target.value));
    });

    document.getElementById("btn-quick-backup").addEventListener("click", () => this.promptQuickBackup());
    document.getElementById("btn-cancel-transfer").addEventListener("click", () => {
      this.api("/api/hardware/cancel-transfer", { method: "POST" });
    });
    document.getElementById("btn-dismiss-banner").addEventListener("click", () => this.hideBanner());
    document.getElementById("btn-help")?.addEventListener("click", () => this.showHelp());
  }

  _bindShortcuts() {
    window.addEventListener("keydown", (e) => {
      // While a dialog is open, keys belong to the dialog (Esc closes it, see _openModal).
      if (!document.getElementById("modal-root").classList.contains("hidden")) return;
      const el = document.activeElement;
      // On a slider only the arrow keys belong to the control: Space still plays, G still generates.
      const onSlider = el?.tagName === "INPUT" && el.type === "range";
      if (onSlider ? e.key.startsWith("Arrow") : ["INPUT", "TEXTAREA", "SELECT"].includes(el?.tagName)) return;

      if (e.key === "?") {
        e.preventDefault();
        this.showHelp();
        return;
      }

      if (e.code === "Space") {
        e.preventDefault();
        this.togglePlay();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) this.redo();
        else this.undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        this.redo();
      } else if (e.key.toLowerCase() === "g" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        this.seqView.runGenerate();
      } else if (e.key.toLowerCase() === "a" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        this.seqView.toggleABCompare();
      } else if (e.key.toLowerCase() === "l" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (!e.repeat) this.seqView.modRack?.toggle(e.shiftKey ? 1 : 0);
      } else if (e.key === "[" || e.key === "ArrowLeft") {
        e.preventDefault();
        this.seqView.runTransform({ op: "shift", delta: -1 });
      } else if (e.key === "]" || e.key === "ArrowRight") {
        e.preventDefault();
        this.seqView.runTransform({ op: "shift", delta: 1 });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        this.seqView.runTransform({ op: "transpose", semitones: e.shiftKey ? 12 : 1 });
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        this.seqView.runTransform({ op: "transpose", semitones: e.shiftKey ? -12 : -1 });
      } else if (/^(Digit|Numpad)[1-8]$/.test(e.code) && !e.ctrlKey && !e.altKey && !e.metaKey) {
        // Physical number keys: on AZERTY keyboards they type & é " ' ( - è _ without Shift.
        const cur = this.getActivePattern();
        if (cur) {
          const sec = cur.pattern < 8 ? "A" : "B";
          this.selectActiveSlot(`${cur.group + 1}${sec}${e.code.slice(-1)}`);
        }
      }
    });
  }

  // ---------------- Banner, Modals & Toasts ----------------

  showBanner(text, opts = {}) {
    const el = document.getElementById("global-banner");
    el.classList.remove("hidden", "error");
    if (opts.error) el.classList.add("error");
    document.getElementById("banner-text").textContent = text;
    const pWrap = document.getElementById("banner-progress-wrap");
    const pBar = document.getElementById("banner-progress-bar");
    if (typeof opts.progress === "number") {
      pWrap.classList.remove("hidden");
      pBar.style.width = `${opts.progress}%`;
    } else {
      pWrap.classList.add("hidden");
    }
    document.getElementById("btn-cancel-transfer").classList.toggle("hidden", !opts.cancelable);
    document.getElementById("btn-dismiss-banner").classList.toggle("hidden", Boolean(opts.cancelable));
  }

  hideBanner() {
    document.getElementById("global-banner").classList.add("hidden");
  }

  /** Short message at the bottom. `undo` (a function) adds an UNDO button. */
  toast(message, isError = false, undo = null) {
    const stack = document.getElementById("toast-stack");
    const el = document.createElement("div");
    el.className = "toast" + (isError ? " error" : "");
    el.textContent = message;
    if (undo) {
      const btn = document.createElement("button");
      btn.className = "btn-mini";
      btn.textContent = "UNDO";
      btn.addEventListener("click", () => {
        el.remove();
        undo();
      });
      el.append(" ", btn);
    }
    stack.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.25s";
      setTimeout(() => el.remove(), 260);
    }, undo || isError ? 9000 : 3400);
  }

  /** Close the open dialog with Esc (one-shot listener, removed when the dialog closes). */
  _closeOnEscape(close) {
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      window.removeEventListener("keydown", onKey, true);
      close();
    };
    window.addEventListener("keydown", onKey, true);
    const root = document.getElementById("modal-root");
    const obs = new MutationObserver(() => {
      if (root.classList.contains("hidden")) {
        window.removeEventListener("keydown", onKey, true);
        obs.disconnect();
      }
    });
    obs.observe(root, { attributes: true, attributeFilter: ["class"] });
  }

  /** "?" button: what each tab is for, safety rules and keyboard shortcuts. */
  showHelp() {
    const root = document.getElementById("modal-root");
    root.classList.remove("hidden");
    const rows = (list) =>
      list.map(([k, v]) => `<tr><td class="help-key">${escapeHtml(k)}</td><td>${escapeHtml(v)}</td></tr>`).join("");
    root.innerHTML = `
      <div class="modal-box help-box">
        <div class="modal-title">QUICK GUIDE</div>
        <table class="help-table">${rows(QUICK_GUIDE)}</table>
        <div class="modal-title" style="margin-top:6px">KEYBOARD SHORTCUTS</div>
        <table class="help-table">${rows(SHORTCUTS)}</table>
        <div style="color:var(--text-dim);font-size:11.5px">Hover any button or setting to see what it does.</div>
        <div class="row" style="justify-content:flex-end;margin-top:6px">
          <button id="m-ok" class="btn-acid">CLOSE</button>
        </div>
      </div>
    `;
    const finish = () => {
      root.classList.add("hidden");
      root.innerHTML = "";
    };
    root.querySelector("#m-ok").addEventListener("click", finish);
    this._closeOnEscape(finish);
  }

  confirmModal(title, message, okLabel = "CONFIRM", danger = false) {
    return new Promise((resolve) => {
      const root = document.getElementById("modal-root");
      root.classList.remove("hidden");
      root.innerHTML = `
        <div class="modal-box">
          <div class="modal-title">${escapeHtml(title)}</div>
          <div style="white-space:pre-line;color:var(--text-dim);font-size:12.5px">${escapeHtml(message)}</div>
          <div class="row" style="justify-content:flex-end;margin-top:6px">
            <button id="m-cancel">CANCEL</button>
            <button id="m-ok" class="${danger ? "btn-danger" : "btn-acid"}">${escapeHtml(okLabel)}</button>
          </div>
        </div>
      `;
      const finish = (val) => {
        root.classList.add("hidden");
        root.innerHTML = "";
        resolve(val);
      };
      root.querySelector("#m-cancel").addEventListener("click", () => finish(false));
      root.querySelector("#m-ok").addEventListener("click", () => finish(true));
      this._closeOnEscape(() => finish(false));
    });
  }

  promptModal(title, message, defaultVal = "") {
    return new Promise((resolve) => {
      const root = document.getElementById("modal-root");
      root.classList.remove("hidden");
      root.innerHTML = `
        <div class="modal-box">
          <div class="modal-title">${escapeHtml(title)}</div>
          <div style="color:var(--text-dim);font-size:12.5px">${escapeHtml(message)}</div>
          <input type="text" id="m-input" value="${escapeHtml(defaultVal)}" style="width:100%" />
          <div class="row" style="justify-content:flex-end;margin-top:6px">
            <button id="m-cancel">CANCEL</button>
            <button id="m-ok" class="btn-acid">SAVE</button>
          </div>
        </div>
      `;
      const inp = root.querySelector("#m-input");
      inp.focus();
      inp.select();
      const finish = (val) => {
        root.classList.add("hidden");
        root.innerHTML = "";
        resolve(val);
      };
      root.querySelector("#m-cancel").addEventListener("click", () => finish(null));
      root.querySelector("#m-ok").addEventListener("click", () => finish(inp.value));
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") finish(inp.value);
        if (e.key === "Escape") finish(null);
      });
    });
  }
}

window.smileyApp = new Smiley303App();
