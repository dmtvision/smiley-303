/**
 * Pure Client-Side Local Router for the Standalone Static Web Edition of SMILEY-303.
 * Implements the exact same API contract as the desktop Python FastAPI backend
 * with ZERO outbound network requests (enforced by CSP connect-src 'none').
 */

import {
  GENRES,
  generatePattern,
  generateVariationArc,
  invertPatternPitch,
  listGenres,
  listScales,
  mutatePattern,
  polyrhythmUnroll,
  quantizePatternToScale,
  randomizeLane,
  reversePattern,
  rotateLane,
  shiftPattern,
  transposePattern,
} from "./acid_gen.js";
import {
  MAX_UPLOAD_BYTES,
  allSlotIds,
  decodeSeqFile,
  decodeSyxPatterns,
  emptyPattern,
  encodeSeqFile,
  encodeSyxPatterns,
  exportPatternToMidi,
  gpFromSlotId,
  importPatternFromMidi,
  sanitizePattern,
  slotIdFromGP,
} from "./sysex_codec.js";
import { WebBackupVault, diffBanks, sanitizeBank } from "./web_vault.js";
import { TransferError, WebMidiEngine, buildStarterBank } from "./webmidi_engine.js";

export class LocalWebBackend {
  constructor(onEvent) {
    this.onEvent = onEvent || (() => {});
    this.vault = new WebBackupVault();
    this.engine = new WebMidiEngine((ev) => this.onEvent(ev));
    this.bank = null;
    this.activeSlot = "1A1";
    this.hwSignatures = {};
    this.devicePatterns = {}; // slot -> what the TD-3 holds, as last read or written
    // slot -> signature of what this app last wrote there. Such content came from the app, so
    // it needs no backup before the next push overwrites it.
    this.writtenSignatures = {};
  }

  /** Remember what the TD-3 holds in some slots. */
  _remember(patterns) {
    for (const p of patterns) {
      this.devicePatterns[p.slot_id] = p;
      this.hwSignatures[p.slot_id] = p.signature;
    }
  }

  _deviceState() {
    return { hw_signatures: { ...this.hwSignatures }, device_patterns: { ...this.devicePatterns } };
  }

  /** Make playback follow the bank after an edit (of one slot, or of any slot if omitted). */
  _syncEngine(slotId = null) {
    if (slotId === null || slotId === this.activeSlot) this.engine.livePattern = this.bank.patterns[this.activeSlot];
    this.engine.patternChain = this.engine.patternChain.map((p) => this.bank.patterns[p.slot_id]);
  }

  /**
   * Before a push: save what the TD-3 holds in these slots, if the push would destroy it.
   * Throws (and so prevents the push) if the TD-3 does not answer. Without a MIDI input port
   * the TD-3 cannot be read at all: the push is allowed, as before, without this backup.
   */
  async _backupDeviceSlots(patterns) {
    if (!this.engine.simulated && !this.engine.inPort) return null;
    let onDevice;
    try {
      onDevice = await this.engine.readSlots(patterns.map((p) => p.slot_id));
    } catch (err) {
      throw new Error(/nothing was/i.test(err.message) ? err.message : `Nothing was written. ${err.message}`);
    }
    const atRisk = patterns
      .filter((p) => {
        const old = onDevice[p.slot_id];
        return !old.empty && old.signature !== p.signature && this.writtenSignatures[p.slot_id] !== old.signature;
      })
      .map((p) => p.slot_id);
    if (!atRisk.length) return null;
    const bank = { ...this.bank, patterns: { ...this.bank.patterns } };
    for (const sid of atRisk) bank.patterns[sid] = onDevice[sid];
    const shown = atRisk.slice(0, 16).join(", ") + (atRisk.length > 16 ? "..." : "");
    return await this.vault.createSnapshot(bank, {
      label: `TD-3 before push (${atRisk.length} slot${atRisk.length > 1 ? "s" : ""})`,
      kind: "auto_pre_push",
      notes: `What the TD-3 held in ${shown} just before it was overwritten. Other slots: the app's bank.`,
    });
  }

  /** Write patterns to the TD-3 and remember what it now holds, even if it stops part-way. */
  async _push(patterns) {
    let written = 0;
    try {
      written = await this.engine.pushSlots(patterns);
    } catch (err) {
      if (err instanceof TransferError) written = err.written;
      throw err;
    } finally {
      this._remember(patterns.slice(0, written));
      for (const p of patterns.slice(0, written)) this.writtenSignatures[p.slot_id] = p.signature;
    }
    return written;
  }

  async init() {
    await this.vault.init();
    const loaded = await this.vault.loadWorkingBank();
    if (loaded) {
      this.bank = loaded;
    } else {
      this.bank = buildStarterBank();
      await this.vault.saveWorkingBank(this.bank);
      const snaps = await this.vault.listSnapshots();
      if (snaps.length === 0) {
        await this.vault.createSnapshot(this.bank, {
          label: "Factory Starter Acid Bank",
          kind: "manual",
          notes: "Initial curated 303 starter bank (Acid House, Acid Techno, Deep, Psy, Electro).",
        }).catch(() => {}); // the app must still start (saveWorkingBank already warned)
      }
    }
    this.engine.simBank = sanitizeBank(this.bank);
    this.engine.livePattern = this.bank.patterns[this.activeSlot];
    this._remember(Object.values(this.engine.simBank.patterns)); // the simulator starts with the app's bank
  }

  async _diffVsLatest() {
    const snaps = await this.vault.listSnapshots();
    if (!snaps.length) return null;
    const latest = await this.vault.getSnapshot(snaps[0].id);
    if (!latest) return null;
    const diff = diffBanks(this.bank, latest.bank);
    diff.reference_id = latest.id;
    diff.reference_label = latest.label;
    return diff;
  }

  /** The TD-3 does not store names or patch notes: keep ours when the notes are unchanged. */
  _keepLocalInfo(oldP, newP) {
    if (!oldP || oldP.signature !== newP.signature) return;
    newP.name = oldP.name;
    newP.genre = oldP.genre;
    newP.tags = [...oldP.tags];
    newP.color = oldP.color;
    newP.patch = { ...oldP.patch };
  }

  async handle(path, opts = {}) {
    const method = (opts.method || "GET").toUpperCase();
    let body = {};
    if (opts.body && typeof opts.body === "string") {
      body = JSON.parse(opts.body);
    }

    // --- Bootstrap & Ports ---
    if (path === "/api/bootstrap") {
      return {
        status: this.engine.getStatus(),
        ports: await this.engine.scanPorts(),
        active_slot: this.activeSlot,
        bank: this.bank,
        genres: listGenres(),
        scales: listScales(),
        snapshots: await this.vault.listSnapshots(),
        diff_vs_latest: await this._diffVsLatest(),
        ...this._deviceState(),
        monitor: this.engine.monitor.slice(-80),
      };
    }

    if (path === "/api/ports") {
      return await this.engine.scanPorts();
    }

    // --- Hardware Connection & Config ---
    if (path === "/api/hardware/connect" && method === "POST") {
      this.hwSignatures = {}; // unknown until it is read (/api/hardware/check)
      this.devicePatterns = {};
      const status = await this.engine.connect(body);
      this.bank.device_model = this.engine.deviceModel;
      this.bank.firmware = this.engine.firmware;
      this.bank.config = { ...this.engine.config };
      await this.vault.saveWorkingBank(this.bank);
      return { status, ports: await this.engine.scanPorts() };
    }

    // Read (only) what the TD-3 holds, so that the screen can tell what is written and what is not.
    if (path === "/api/hardware/check" && method === "POST") {
      const patterns = await this.engine.readDevice();
      this.hwSignatures = {};
      this.devicePatterns = {};
      this._remember(Object.values(patterns));
      return this._deviceState();
    }

    if (path === "/api/hardware/config" && method === "GET") {
      const config = await this.engine.readConfig();
      this.bank.config = config;
      await this.vault.saveWorkingBank(this.bank);
      return { config, status: this.engine.getStatus() };
    }

    if (path === "/api/hardware/config" && method === "POST") {
      const config = await this.engine.writeConfig(body);
      this.bank.config = config;
      await this.vault.saveWorkingBank(this.bank);
      return { config, status: this.engine.getStatus() };
    }

    if (path === "/api/hardware/clock-source" && method === "POST") {
      const clock_source = await this.engine.setClockSource(body.source ?? 0);
      this.bank.config.clock_source = clock_source;
      await this.vault.saveWorkingBank(this.bank);
      return { clock_source, status: this.engine.getStatus() };
    }

    const pullSlotMatch = path.match(/^\/api\/hardware\/pull-slot\/([1-4][AB][1-8])$/i);
    if (pullSlotMatch && method === "POST") {
      const sid = pullSlotMatch[1].toUpperCase();
      const pat = await this.engine.pullPattern(sid);
      this._keepLocalInfo(this.bank.patterns[sid], pat);
      this.bank.patterns[sid] = pat;
      this._remember([pat]);
      await this.vault.saveWorkingBank(this.bank);
      this._syncEngine(sid);
      return { pattern: pat, ...this._deviceState(), diff_vs_latest: await this._diffVsLatest() };
    }

    if (path === "/api/hardware/pull-all" && method === "POST") {
      const pulled = await this.engine.pullAll64();
      // The pull replaces the whole working bank: keep edits that are in no backup yet.
      const unsaved = await this._diffVsLatest();
      if (unsaved === null || unsaved.total_changed) {
        await this.vault.createSnapshot(this.bank, {
          label: "Pre-Pull (app bank)",
          kind: "pre_restore",
          notes: "Your patterns in the app just before they were replaced by the TD-3's.",
        });
      }
      for (const sid of allSlotIds()) this._keepLocalInfo(this.bank.patterns[sid], pulled.patterns[sid]);
      this.bank = pulled;
      this._remember(Object.values(pulled.patterns));
      await this.vault.saveWorkingBank(this.bank);
      const snapshot = await this.vault.createSnapshot(this.bank, {
        label: `Hardware Dump (${this.bank.device_model})`,
        kind: "hardware_pull",
        notes: "Full 64-pattern + configuration pull via WebMIDI.",
      });
      this._syncEngine();
      return {
        bank: this.bank,
        ...this._deviceState(),
        snapshot,
        snapshots: await this.vault.listSnapshots(),
        diff_vs_latest: await this._diffVsLatest(),
      };
    }

    if (path === "/api/hardware/push-slots" && method === "POST") {
      const ids = Array.isArray(body.slot_ids) && body.slot_ids.length ? body.slot_ids : allSlotIds();
      const pats = ids.map((sid) => this.bank.patterns[sid.toUpperCase()]).filter(Boolean);
      let snapshot = null;
      const device_snapshot = (body.backup_device ?? body.auto_snapshot !== false) ? await this._backupDeviceSlots(pats) : null;
      if (body.auto_snapshot !== false) {
        snapshot = await this.vault.createSnapshot(this.bank, {
          label: `Pre-Push (${pats.length} slots)`,
          kind: "auto_pre_push",
          notes: body.snapshot_note || `Automatic safety snapshot before pushing ${pats.length} slot(s).`,
        });
      }
      const written = await this._push(pats);
      return {
        written,
        total: pats.length,
        ...this._deviceState(),
        snapshot,
        device_snapshot,
        snapshots: await this.vault.listSnapshots(),
        diff_vs_latest: await this._diffVsLatest(),
      };
    }

    if (path === "/api/hardware/cancel-transfer" && method === "POST") {
      this.engine.cancelTransfer();
      return { ok: true };
    }

    if (path === "/api/hardware/audition-scratch" && method === "POST") {
      const slotId = String(body.slot_id || this.activeSlot).toUpperCase();
      const scratchSlot = String(body.scratch_slot || "4B8").toUpperCase();
      const [sg, sp] = gpFromSlotId(scratchSlot);
      const scratchPat = sanitizePattern(this.bank.patterns[slotId], sg, sp);
      await this._backupDeviceSlots([scratchPat]);
      await this.vault.createSnapshot(this.bank, {
        label: `Pre-Scratch (${scratchSlot})`,
        kind: "auto_pre_push",
        notes: `Auto-backup before auditioning ${slotId} on hardware scratch slot ${scratchSlot}.`,
      });
      await this._push([scratchPat]);
      this.engine.outputMode = "hw_scratch";
      this.engine.sendMidiClock = true;
      this.engine.livePattern = scratchPat;
      if (body.start_clock !== false) this.engine.start();
      return {
        ok: true,
        scratch_slot: scratchPat.slot_id,
        status: this.engine.getStatus(),
        ...this._deviceState(),
        message: `Pushed ${slotId} to scratch slot ${scratchSlot}. Select ${scratchSlot} on your TD-3 and set Clock=USB.`,
      };
    }

    if (path === "/api/hardware/cc74" && method === "POST") {
      return { value: this.engine.setCC74(body.value, Boolean(body.force)) };
    }

    if (path === "/api/mod" && method === "POST") {
      return { mod: this.engine.setMod(body.lfos) };
    }

    // --- Working Bank CRUD ---
    const slotMatch = path.match(/^\/api\/bank\/slot\/([1-4][AB][1-8])$/i);
    if (slotMatch && method === "PUT") {
      const sid = slotMatch[1].toUpperCase();
      const [g, p] = gpFromSlotId(sid);
      const saved = sanitizePattern(body, g, p);
      this.bank.patterns[sid] = saved;
      await this.vault.saveWorkingBank(this.bank);
      this._syncEngine(sid);
      return { pattern: saved, warnings: [], diff_vs_latest: await this._diffVsLatest() };
    }

    // Put several patterns back at once (undo of a copy, erase, import or arc)
    if (path === "/api/bank/slots" && method === "PUT") {
      const restored = (body.patterns || []).map((raw) => sanitizePattern(raw, ...gpFromSlotId(String(raw.slot_id))));
      for (const pat of restored) this.bank.patterns[pat.slot_id] = pat;
      await this.vault.saveWorkingBank(this.bank);
      this._syncEngine();
      return { bank: this.bank, diff_vs_latest: await this._diffVsLatest() };
    }

    if (path === "/api/bank/copy" && method === "POST") {
      const src = String(body.src || "").toUpperCase();
      const dst = String(body.dst || "").toUpperCase();
      const [sg, sp] = gpFromSlotId(src);
      const [dg, dp] = gpFromSlotId(dst);
      const srcCopy = sanitizePattern(this.bank.patterns[src], dg, dp);
      const dstCopy = sanitizePattern(this.bank.patterns[dst], sg, sp);
      this.bank.patterns[dst] = srcCopy;
      if (body.swap) this.bank.patterns[src] = dstCopy;
      await this.vault.saveWorkingBank(this.bank);
      this._syncEngine();
      return { bank: this.bank, diff_vs_latest: await this._diffVsLatest() };
    }

    if (path === "/api/bank/clear" && method === "POST") {
      for (const sid of body.slot_ids || []) {
        try {
          const [g, p] = gpFromSlotId(sid);
          this.bank.patterns[sid.toUpperCase()] = emptyPattern(g, p);
        } catch {}
      }
      await this.vault.saveWorkingBank(this.bank);
      this._syncEngine();
      return { bank: this.bank, diff_vs_latest: await this._diffVsLatest() };
    }

    // --- Transport & Preview ---
    if (path === "/api/transport" && method === "POST") {
      if (body.active_slot) {
        const sid = String(body.active_slot).toUpperCase();
        gpFromSlotId(sid);
        this.activeSlot = sid;
        this.engine.livePattern = this.bank.patterns[sid];
      }
      if (Array.isArray(body.chain)) {
        this.engine.patternChain = body.chain.map((s) => this.bank.patterns[String(s).toUpperCase()]).filter(Boolean);
        this.engine.chainIndex = 0;
      }
      if (body.bpm !== undefined) this.engine.bpm = Math.max(40, Math.min(240, Number(body.bpm)));
      if (body.swing !== undefined) this.engine.swing = Math.max(0.5, Math.min(0.66, Number(body.swing)));
      if (body.output_mode) {
        const wasScratch = this.engine.outputMode === "hw_scratch";
        if (wasScratch && body.output_mode !== "hw_scratch") this.engine.stop();
        this.engine.outputMode = body.output_mode;
        // The clock only drives the TD-3's own sequencer: back to live notes, switch it off again.
        if (body.output_mode === "hw_scratch") this.engine.sendMidiClock = true;
        else if (wasScratch) this.engine.sendMidiClock = false;
      }
      if (body.send_midi_clock !== undefined) this.engine.sendMidiClock = Boolean(body.send_midi_clock);
      if (body.live_midi_offset !== undefined) this.engine.liveMidiOffset = Math.max(-24, Math.min(36, Math.trunc(body.live_midi_offset)));
      if (body.sysex_pacing_ms !== undefined) this.engine.sysexPacingMs = Math.max(20, Math.min(200, Math.trunc(body.sysex_pacing_ms)));

      if (body.action === "play") this.engine.start();
      else if (body.action === "stop") this.engine.stop();
      else if (body.action === "toggle") {
        if (this.engine.playing) this.engine.stop();
        else this.engine.start();
      }
      return { status: this.engine.getStatus(), active_slot: this.activeSlot };
    }

    if (path === "/api/preview-note" && method === "POST") {
      this.engine.previewNote(body.pitch, Boolean(body.accent), body.duration_ms || 170);
      return { ok: true };
    }

    // --- Acid Generator & Transforms ---
    if (path === "/api/generate" && method === "POST") {
      const sid = String(body.slot_id || this.activeSlot).toUpperCase();
      const [g, p] = gpFromSlotId(sid);
      const existing = body.preserve_locked !== false ? this.bank.patterns[sid] : null;
      const pat = generatePattern({ ...body, group: g, pattern_idx: p, existing });
      if (body.commit !== false) {
        this.bank.patterns[sid] = pat;
        await this.vault.saveWorkingBank(this.bank);
        this._syncEngine(sid);
      }
      return {
        pattern: pat,
        recommended_bpm: (GENRES[body.genre] || GENRES.acid_house).bpm,
        diff_vs_latest: await this._diffVsLatest(),
      };
    }

    if (path === "/api/generate-arc" && method === "POST") {
      const pats = generateVariationArc(body);
      for (const p of pats) this.bank.patterns[p.slot_id] = p;
      await this.vault.saveWorkingBank(this.bank);
      this._syncEngine();
      return { patterns: pats, bank: this.bank, diff_vs_latest: await this._diffVsLatest() };
    }

    if (path === "/api/transform" && method === "POST") {
      const sid = String(body.slot_id || this.activeSlot).toUpperCase();
      const cur = this.bank.patterns[sid];
      let res = cur;
      const op = String(body.op || "").toLowerCase();
      if (op === "shift") res = shiftPattern(cur, body.delta || 0);
      else if (op === "rotate_lane") res = rotateLane(cur, body.lane || "pitch", body.delta || 1);
      else if (op === "polyrhythm") res = polyrhythmUnroll(cur, body.pitch_cycle || 5, body.rhythm_cycle || 4);
      else if (op === "reverse") res = reversePattern(cur);
      else if (op === "transpose") res = transposePattern(cur, body.semitones || 0);
      else if (op === "invert") res = invertPatternPitch(cur);
      else if (op === "quantize") res = quantizePatternToScale(cur, body.root_note || "C", body.scale || "pentatonic_minor");
      else if (op === "mutate") res = mutatePattern(cur, body.amount ?? 0.25, body.root_note || "C", body.scale || "pentatonic_minor");
      else if (op === "randomize_lane") res = randomizeLane(cur, body.lane || "pitch", body.root_note || "C", body.scale || "pentatonic_minor");

      this.bank.patterns[sid] = res;
      await this.vault.saveWorkingBank(this.bank);
      this._syncEngine(sid);
      return { pattern: res, diff_vs_latest: await this._diffVsLatest() };
    }

    // --- Backup Vault ---
    if (path === "/api/vault/snapshots" && method === "GET") {
      return { snapshots: await this.vault.listSnapshots() };
    }

    if (path === "/api/vault/snapshot" && method === "POST") {
      const snapshot = await this.vault.createSnapshot(this.bank, { label: body.label, kind: "manual", notes: body.notes });
      return { snapshot, snapshots: await this.vault.listSnapshots(), diff_vs_latest: await this._diffVsLatest() };
    }

    const snapMatch = path.match(/^\/api\/vault\/snapshot\/([a-zA-Z0-9_-]+)$/);
    if (snapMatch) {
      const id = snapMatch[1];
      if (method === "GET") {
        const snap = await this.vault.getSnapshot(id);
        if (!snap) throw new Error("Snapshot not found");
        return { ...snap, diff: diffBanks(this.bank, snap.bank) };
      }
      if (method === "PATCH") {
        await this.vault.updateSnapshotMeta(id, body);
        return { ok: true, snapshots: await this.vault.listSnapshots() };
      }
      if (method === "DELETE") {
        await this.vault.deleteSnapshot(id);
        return { ok: true, snapshots: await this.vault.listSnapshots() };
      }
    }

    const restMatch = path.match(/^\/api\/vault\/restore\/([a-zA-Z0-9_-]+)$/);
    if (restMatch && method === "POST") {
      const snap = await this.vault.getSnapshot(restMatch[1]);
      if (!snap) throw new Error("Snapshot not found");
      await this.vault.createSnapshot(this.bank, {
        label: `Pre-Restore (before ${snap.label.slice(0, 32)})`,
        kind: "pre_restore",
        notes: "Automatic safety snapshot before restoring a historical backup.",
      });
      const restoredIds = [];
      if (body.mode === "full") {
        this.bank = sanitizeBank(snap.bank);
        restoredIds.push(...allSlotIds());
      } else if (body.mode === "group" && body.group >= 0 && body.group <= 3) {
        for (let p = 0; p < 16; p++) {
          const sid = slotIdFromGP(body.group, p);
          this.bank.patterns[sid] = sanitizePattern(snap.bank.patterns[sid], body.group, p);
          restoredIds.push(sid);
        }
      } else if (body.mode === "slots" && Array.isArray(body.slot_ids)) {
        for (const sid of body.slot_ids) {
          const s = String(sid).toUpperCase();
          const [g, p] = gpFromSlotId(s);
          this.bank.patterns[s] = sanitizePattern(snap.bank.patterns[s], g, p);
          restoredIds.push(s);
        }
      }
      await this.vault.saveWorkingBank(this.bank);
      this._syncEngine();
      let pushed = 0;
      let push_error = ""; // The app's bank is restored either way, so the reply must carry it
      if (body.push_to_hardware && restoredIds.length) {
        const pats = restoredIds.map((s) => this.bank.patterns[s]);
        try {
          await this._backupDeviceSlots(pats);
          pushed = await this._push(pats);
        } catch (err) {
          push_error = err.message;
        }
      }
      return {
        restored_count: restoredIds.length,
        pushed_to_hardware: pushed,
        push_error,
        ...this._deviceState(),
        bank: this.bank,
        snapshots: await this.vault.listSnapshots(),
        diff_vs_latest: await this._diffVsLatest(),
      };
    }

    throw new Error(`Unsupported local route: ${method} ${path}`);
  }

  // ---------------- Client-Side File Imports & Downloads ----------------

  async import303BakFile(file) {
    if (!file || file.size > MAX_UPLOAD_BYTES) throw new Error("Backup file exceeds 5 MB safety limit.");
    const text = await file.text();
    const parsed = this.vault.import303BakText(text);
    const snapshot = await this.vault.createSnapshot(parsed.bank, {
      label: parsed.label || file.name,
      kind: "imported",
      notes: parsed.notes || `Imported from ${file.name}`,
    });
    await this.vault.createSnapshot(this.bank, {
      label: "Pre-Import Backup",
      kind: "pre_restore",
      notes: `Auto-backup before loading ${file.name}`,
    });
    this.bank = parsed.bank;
    await this.vault.saveWorkingBank(this.bank);
    this._syncEngine();
    return {
      snapshot,
      bank: this.bank,
      snapshots: await this.vault.listSnapshots(),
      diff_vs_latest: await this._diffVsLatest(),
    };
  }

  async importPatternFiles(fileList, targetSlot = null) {
    const imported = [];
    const before = sanitizeBank(this.bank);
    const ids = allSlotIds();
    const pickSlot = (pref) => {
      if (pref && !imported.includes(pref.toUpperCase())) return pref.toUpperCase();
      for (const sid of ids) {
        if (this.bank.patterns[sid].empty && !imported.includes(sid)) return sid;
      }
      for (const sid of ids) {
        if (!imported.includes(sid)) return sid;
      }
      return "1A1";
    };

    // Each file is decoded on its own: a corrupt or unsupported file is reported in
    // `errors` and the other files are still imported (same behaviour as the desktop server).
    const errors = [];
    for (const file of fileList) {
      if (file.size > MAX_UPLOAD_BYTES) {
        errors.push(`${file.name}: file larger than 5 MB`);
        continue;
      }
      const lower = file.name.toLowerCase();
      const stem = file.name.replace(/\.[^.]+$/, "").slice(0, 40);
      let decoded; // [[pattern, keepOwnSlot], ...]
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (lower.endsWith(".seq")) {
          decoded = [[{ ...decodeSeqFile(bytes, 0, 0), name: stem }, false]];
        } else if (lower.endsWith(".syx")) {
          const pats = decodeSyxPatterns(bytes);
          if (!pats.length) throw new Error("no TD-3 pattern found in this SysEx file");
          decoded = pats.map((pat) => [{ ...pat, name: pat.name || stem }, pats.length > 1]);
        } else if (lower.endsWith(".mid") || lower.endsWith(".midi")) {
          const pat = importPatternFromMidi(bytes, 0, 0, this.engine.liveMidiOffset, this.engine.config.accent_velocity);
          decoded = [[{ ...pat, name: stem }, false]];
        } else {
          errors.push(`${file.name}: unsupported file type (use .seq, .syx or .mid)`);
          continue;
        }
      } catch (err) {
        errors.push(`${file.name}: ${err?.message || "could not be read"}`);
        continue;
      }
      for (const [pat, keepOwnSlot] of decoded) {
        const sid = keepOwnSlot ? pat.slot_id : pickSlot(fileList.length === 1 ? targetSlot : null);
        const [g, p] = gpFromSlotId(sid);
        this.bank.patterns[sid] = sanitizePattern(pat, g, p);
        imported.push(sid);
      }
    }

    if (imported.length === 0) throw new Error(`Nothing imported. ${errors.join("; ")}`);

    await this.vault.createSnapshot(before, {
      label: `Pre-Import Backup (${imported.length} slot${imported.length > 1 ? "s" : ""})`,
      kind: "pre_restore",
      notes: `Your patterns just before importing ${Array.from(fileList, (f) => f.name).join(", ").slice(0, 300)}`,
    });
    await this.vault.saveWorkingBank(this.bank);
    this._syncEngine();
    return {
      imported_slots: imported,
      errors,
      bank: this.bank,
      snapshots: await this.vault.listSnapshots(),
      diff_vs_latest: await this._diffVsLatest(),
    };
  }

  async triggerDownload(kind, params = {}) {
    let blob = null;
    let filename = "smiley303_export.bin";
    const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 15);

    if (kind === "303bak") {
      if (params.snapId) {
        const snap = await this.vault.getSnapshot(params.snapId);
        if (!snap) throw new Error("Snapshot not found");
        blob = this.vault.export303Bak(snap.bank, snap.label, snap.notes);
        filename = `smiley303_${snap.id}.303bak`;
      } else {
        blob = this.vault.export303Bak(this.bank, `Full Backup ${ts}`);
        filename = `smiley303_${this.bank.device_model.toLowerCase()}_${ts}.303bak`;
      }
    } else if (kind === "bank-syx") {
      const bytes = encodeSyxPatterns(allSlotIds().map((s) => this.bank.patterns[s]), this.engine.modelId);
      blob = new Blob([bytes], { type: "application/octet-stream" });
      filename = `smiley303_bank64_${ts}.syx`;
    } else if (kind === "slot") {
      const pat = this.bank.patterns[String(params.slotId).toUpperCase()];
      if (!pat) throw new Error("Slot not found");
      if (params.fmt === "seq") {
        const bytes = encodeSeqFile(pat, this.bank.device_model, this.bank.firmware.split("-")[0]);
        blob = new Blob([bytes], { type: "application/octet-stream" });
      } else if (params.fmt === "syx") {
        const bytes = encodeSyxPatterns([pat], this.engine.modelId);
        blob = new Blob([bytes], { type: "application/octet-stream" });
      } else {
        const bytes = exportPatternToMidi(pat, this.engine.bpm, this.engine.liveMidiOffset);
        blob = new Blob([bytes], { type: "audio/midi" });
      }
      filename = `smiley303_${pat.slot_id}.${params.fmt}`;
    }

    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
