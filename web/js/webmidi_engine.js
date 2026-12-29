/**
 * Browser WebMIDI + SysEx + Lookahead Sequencer Engine for Behringer TD-3 & TD-3-MO.
 * - Uses navigator.requestMIDIAccess({ sysex: true }) in Chrome / Edge / Opera over HTTPS or localhost.
 * - Gracefully falls back to Virtual TD-3-MO Simulator when WebMIDI is unavailable or no TD-3 is attached.
 * - Lookahead scheduler with Slide overlap (Note-On before Note-Off), Tie sustain,
 *   dynamic Accent velocity from hardware threshold (0x11), MIDI Clock 24PPQ, and LIVE MOD (mod_core.js).
 */

import { generatePattern, generateVariationArc } from "./acid_gen.js";
import {
  CMD_ACK,
  CMD_CONFIG_RESP,
  CMD_FIRMWARE_RESP,
  CMD_PRODUCT_NAME_RESP,
  CMD_PUT_PATTERN,
  TD3_DEFAULT_MODEL_ID,
  allSlotIds,
  buildConfigSetMessages,
  buildGetConfig,
  buildGetFirmware,
  buildGetPattern,
  buildGetProductName,
  buildPutPattern,
  defaultConfig,
  emptyPattern,
  gpFromSlotId,
  parseConfigSysEx,
  parseFirmwareSysEx,
  parsePatternSysEx,
  parseProductNameSysEx,
  sanitizePattern,
} from "./sysex_codec.js";
import { applyToStep, cleanLfo, continuousMods, defaultLfos } from "./mod_core.js";
import { sanitizeBank } from "./web_vault.js";

export function buildStarterBank() {
  const patterns = {};
  for (const sid of allSlotIds()) {
    const [g, p] = gpFromSlotId(sid);
    patterns[sid] = emptyPattern(g, p);
  }
  for (const p of generateVariationArc({ genre: "acid_house", root_note: "A", group: 0, section: "A", seed: 30301 })) {
    patterns[p.slot_id] = p;
  }
  for (const p of generateVariationArc({ genre: "acid_techno", root_note: "F", group: 0, section: "B", seed: 30302 })) {
    patterns[p.slot_id] = p;
  }
  const showcase = [
    ["deep_techno", "D", 401],
    ["psytrance_rolling", "F", 402],
    ["psytrance_goa", "E", 403],
    ["electro", "C", 404],
    ["hard_techno", "F#", 405],
    ["minimal", "G", 406],
    ["acid_trance", "A", 407],
    ["ebm_industrial", "D", 408],
  ];
  showcase.forEach(([genre, root_note, seed], idx) => {
    const p = generatePattern({ genre, root_note, seed, group: 1, pattern_idx: idx });
    patterns[p.slot_id] = p;
  });
  [
    ["rave_breakbeat", "E", 501],
    ["dub_techno", "C", 502],
    ["acid_house", "C", 503],
    ["psytrance_rolling", "G", 504],
  ].forEach(([genre, root_note, seed], idx) => {
    const p = generatePattern({ genre, root_note, seed, group: 1, pattern_idx: 8 + idx });
    patterns[p.slot_id] = p;
  });

  return sanitizeBank({
    device_model: "TD-3-MO",
    firmware: "1.3.7-WEB",
    config: defaultConfig(),
    patterns,
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A transfer to the TD-3 stopped part-way. `written` = slots written before it stopped. */
export class TransferError extends Error {
  constructor(message, written = 0) {
    super(message);
    this.written = written;
  }
}

/** Repeating timer that keeps its pace while the tab is hidden (see clock_worker.js). */
class SteadyTimer {
  constructor(onTick) {
    this.onTick = onTick;
    this._interval = null;
    this._worker = null;
  }

  start(ms) {
    this.stop();
    if (this._worker === null && typeof Worker !== "undefined") {
      try {
        this._worker = new Worker(new URL("./clock_worker.js", import.meta.url));
        this._worker.onmessage = () => this.onTick();
        this._worker.onerror = () => {
          // Worker refused (old browser, file://...): use a normal timer instead.
          this._worker = false;
          if (this._ms) this._interval = setInterval(() => this.onTick(), this._ms);
        };
      } catch {
        this._worker = false;
      }
    }
    this._ms = ms;
    if (this._worker) this._worker.postMessage(ms);
    else this._interval = setInterval(() => this.onTick(), ms);
  }

  stop() {
    this._ms = 0;
    if (this._worker) this._worker.postMessage(0);
    clearInterval(this._interval);
    this._interval = null;
  }
}

export class WebMidiEngine {
  constructor(onEvent) {
    this.onEvent = onEvent || (() => {});
    this.midiAccess = null;
    this.inPort = null;
    this.outPort = null;

    this.simulated = true;
    this.connected = true;
    this.inPortName = "Virtual TD-3-MO (WEB SIM)";
    this.outPortName = "Virtual TD-3-MO (WEB SIM)";
    this.deviceModel = "TD-3-MO";
    this.firmware = "1.3.7-WEB";
    this.modelId = TD3_DEFAULT_MODEL_ID;
    this.lastError = "";
    this.sysexPacingMs = 65;
    this.liveMidiOffset = 12;

    this.simBank = buildStarterBank();
    this.config = defaultConfig();
    this.monitor = [];
    this._rxWaiters = [];

    // Live Sequencer & Clock state
    this.playing = false;
    this.bpm = 128;
    this.swing = 0.5;
    this.outputMode = "both";
    this.sendMidiClock = false;
    this.livePattern = this.simBank.patterns["1A1"];
    this.patternChain = [];
    this.chainIndex = 0;
    this.currentStep = -1;
    this._soundingNote = null;
    // Notes we sent (or scheduled) a Note On for and not yet a Note Off. See _send / _flushNotes.
    this._heldNotes = new Set();
    this._timer = new SteadyTimer(() => this._schedulerTick());
    this._nextStepTime = 0;
    this._stepCounter = 0;

    // LIVE MOD: two LFOs (see mod_core.js) + the CC 74 cutoff they move around
    this.lfos = defaultLfos();
    this.cutoff = 64; // slider position (centre of a cutoff LFO)
    this._cutoffLastSent = -1;
    this._cutoffUsed = false; // never send CC 74 before the slider or an LFO is used
    this._bendLastSent = 8192;
    this._modActive = false;
    this._modLastTick = 0;
    // Song position in bars (4 beats) at a given time; 0 = the last PLAY.
    this._modBars = 0;
    this._modTime = performance.now();
    this._stepBars = 0;
    // While playing, the steady scheduler timer also ticks (see _schedulerTick).
    this._modTimer = setInterval(() => this._tickMod(), 20);

    // Page closed or reloaded: never leave the TD-3 with a held note or a bent pitch.
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", () => {
        this.stop();
        this._releaseMod();
      });
    }

    this.transferActive = false;
    this._cancelTransfer = false;
    this._unplugged = null; // Port names to reopen when the TD-3 is plugged back in
    this._replugTimer = null;
  }

  _log(dir, kind, summary, hex = "") {
    const entry = { ts: Date.now() / 1000, dir, kind, summary, hex: hex.slice(0, 120) };
    this.monitor.push(entry);
    if (this.monitor.length > 250) this.monitor.shift();
    this.onEvent({ type: "midi_log", entry });
  }

  async scanPorts() {
    if (!navigator.requestMIDIAccess) {
      return {
        inputs: [],
        outputs: [],
        detected_td3: null,
        error: "WebMIDI is not supported in this browser. Use Chrome, Edge, or Opera over HTTPS for USB TD-3 control.",
      };
    }
    try {
      if (!this.midiAccess) {
        this.midiAccess = await navigator.requestMIDIAccess({ sysex: true });
        this.midiAccess.onstatechange = (ev) => this._onPortChange(ev.port);
      }
      const inputs = Array.from(this.midiAccess.inputs.values()).map((p) => p.name);
      const outputs = Array.from(this.midiAccess.outputs.values()).map((p) => p.name);
      const td3In = inputs.find((n) => /td-?3/i.test(n)) || null;
      const td3Out = outputs.find((n) => /td-?3/i.test(n)) || null;
      return {
        inputs,
        outputs,
        detected_td3: td3In || td3Out ? { input: td3In, output: td3Out } : null,
        error: "",
      };
    } catch (err) {
      return {
        inputs: [],
        outputs: [],
        detected_td3: null,
        error: `WebMIDI SysEx permission denied or unavailable (${err.message}).`,
      };
    }
  }

  /** The TD-3 was unplugged (show it at once) or plugged back in (reconnect by itself). */
  _onPortChange(port) {
    if (!port || port.type !== "output") return;
    if (port.state === "connected" && !this.outPort && !this._unplugged && /td-?3/i.test(port.name)) {
      // Plugged in after the page was opened. The matching input port shows up separately.
      clearTimeout(this._replugTimer);
      this._replugTimer = setTimeout(() => this.onEvent({ type: "td3_found" }), 700);
    } else if (port.state === "disconnected" && this.outPort && port.id === this.outPort.id) {
      this._unplugged = { in_port: this.inPortName || null, out_port: this.outPortName, device_model: this.deviceModel };
      this.cancelTransfer();
      this.stop();
      if (this.inPort) this.inPort.onmidimessage = null;
      this.inPort = null;
      this.outPort = null;
      this._heldNotes.clear();
      this.connected = false;
      this.lastError = "The TD-3 was unplugged.";
      this._log("SYS", "ERROR", this.lastError);
      this.onEvent({ type: "status", status: this.getStatus() });
      this.onEvent({ type: "notice", message: "TD-3 unplugged. Plug it back in and the app reconnects by itself.", error: true });
    } else if (port.state === "connected" && this._unplugged && port.name === this._unplugged.out_port) {
      // Wait a moment: the matching input port shows up separately.
      clearTimeout(this._replugTimer);
      this._replugTimer = setTimeout(async () => {
        const want = this._unplugged;
        if (!want) return;
        const st = await this.connect(want);
        if (st.connected) this.onEvent({ type: "notice", message: `${st.device_model} reconnected.` });
      }, 700);
    }
  }

  getStatus() {
    return {
      connected: this.connected,
      simulated: this.simulated,
      in_port: this.inPortName,
      out_port: this.outPortName,
      device_model: this.deviceModel,
      firmware: this.firmware,
      model_id: this.modelId,
      last_error: this.lastError,
      sysex_pacing_ms: this.sysexPacingMs,
      live_midi_offset: this.liveMidiOffset,
      playing: this.playing,
      bpm: this.bpm,
      swing: this.swing,
      output_mode: this.outputMode,
      send_midi_clock: this.sendMidiClock,
      current_step: this.currentStep,
      transfer_active: this.transferActive,
      config: { ...this.config },
      mod: this.getMod(),
    };
  }

  async connect({ in_port = null, out_port = null, simulate = false, device_model = null } = {}) {
    this.stop();
    this._releaseMod();
    this._unplugged = null;
    if (this.inPort) this.inPort.onmidimessage = null;
    this.inPort = null;
    this.outPort = null;
    this.lastError = "";

    if (simulate) {
      this.simulated = true;
      this.connected = true;
      this.inPortName = "Virtual TD-3-MO (WEB SIM)";
      this.outPortName = "Virtual TD-3-MO (WEB SIM)";
      this.deviceModel = device_model === "TD-3" ? "TD-3" : "TD-3-MO";
      this.firmware = "1.3.7-WEB";
      this._log("SYS", "INFO", `Connected to ${this.deviceModel} Web Simulator`);
      const st = this.getStatus();
      this.onEvent({ type: "status", status: st });
      return st;
    }

    const ports = await this.scanPorts();
    if (ports.error) {
      this.simulated = false;
      this.connected = false;
      this.lastError = ports.error;
      this._log("SYS", "ERROR", ports.error);
      const st = this.getStatus();
      this.onEvent({ type: "status", status: st });
      return st;
    }

    const det = ports.detected_td3 || {};
    const wantIn = in_port || det.input || "";
    const wantOut = out_port || det.output || "";
    const outObj = Array.from(this.midiAccess.outputs.values()).find((p) => p.name === wantOut) || null;
    const inObj = Array.from(this.midiAccess.inputs.values()).find((p) => p.name === wantIn) || null;

    if (!outObj) {
      this.simulated = false;
      this.connected = false;
      this.lastError = "No TD-3 / TD-3-MO USB MIDI output port found. Connect via USB (close SynthTribe/DAW on Windows) or switch to Simulator.";
      this._log("SYS", "ERROR", this.lastError);
      const st = this.getStatus();
      this.onEvent({ type: "status", status: st });
      return st;
    }

    this.outPort = outObj;
    this.inPort = inObj;
    if (this.inPort) {
      this.inPort.onmidimessage = (ev) => this._onMidiMessage(ev);
    }
    this.simulated = false;
    this.connected = true;
    this.inPortName = inObj ? inObj.name : "";
    this.outPortName = outObj.name;
    this.deviceModel = device_model === "TD-3" || device_model === "TD-3-MO"
      ? device_model
      : /mo/i.test(outObj.name) ? "TD-3-MO" : "TD-3";

    this._log("SYS", "INFO", `Opened WebMIDI OUT=${this.outPortName} IN=${this.inPortName || "(none)"}`);
    await this.identifyHardware();
    const st = this.getStatus();
    this.onEvent({ type: "status", status: st });
    return st;
  }

  _onMidiMessage(ev) {
    const data = ev.data;
    if (!data || data.length === 0) return;
    if (data[0] === 0xf0) {
      const hex = Array.from(data.slice(0, 20)).map((b) => b.toString(16).padStart(2, "0").toUpperCase()).join(" ");
      this._log("RX", "SYSEX", `SysEx (${data.length}B)`, hex);
      for (let i = this._rxWaiters.length - 1; i >= 0; i--) {
        const w = this._rxWaiters[i];
        if (w.predicate(data)) {
          this._rxWaiters.splice(i, 1);
          clearTimeout(w.timer);
          w.resolve(data);
          break;
        }
      }
    }
  }

  /** Send one message. Returns false if it could not be sent (no port, TD-3 unplugged...). */
  _send(bytes, timestamp = undefined) {
    if (this.simulated) return true;
    if (!this.outPort || this.outPort.state === "disconnected") return false;
    try {
      this.outPort.send(bytes, timestamp);
    } catch (err) {
      this.lastError = `WebMIDI send error: ${err.message}`;
      return false;
    }
    const kind = bytes[0] & 0xf0;
    if (kind === 0x90 && bytes[2] > 0) this._heldNotes.add(bytes[1]);
    else if (kind === 0x80 || kind === 0x90) this._heldNotes.delete(bytes[1]);
    return true;
  }

  _sendSysEx(bytes, summary) {
    const hex = Array.from(bytes.slice(0, 20)).map((b) => b.toString(16).padStart(2, "0").toUpperCase()).join(" ");
    this._log("TX", "SYSEX", summary, hex);
    return this._send(bytes);
  }

  _waitSysEx(predicate, timeoutMs = 550) {
    return new Promise((resolve) => {
      const entry = { predicate, resolve, timer: null };
      entry.timer = setTimeout(() => {
        const idx = this._rxWaiters.indexOf(entry);
        if (idx >= 0) this._rxWaiters.splice(idx, 1);
        resolve(null);
      }, timeoutMs);
      this._rxWaiters.push(entry);
    });
  }

  _flushNotes() {
    // Release every note we turned on, one by one: the TD-3 does not seem to act on
    // "All Notes Off" (CC 123) alone, and a note left held makes every following note legato
    // (no new attack), so the TD-3 goes silent. Sent again a little later to also cover
    // Note Ons the scheduler had already queued a few ms ahead.
    const ch = this.config.midi_in_channel & 0x0f;
    const held = new Set(this._heldNotes);
    if (this._soundingNote !== null) held.add(this._soundingNote);
    const later = performance.now() + 60;
    for (const note of held) {
      this._send([0x80 | ch, note, 0]);
      this._send([0x80 | ch, note, 0], later);
    }
    this._soundingNote = null;
    this._send([0xb0 | ch, 123, 0]);
  }

  async identifyHardware() {
    if (this.simulated) return;
    this._flushNotes();
    this._sendSysEx(buildGetProductName(this.modelId), "Get Product Name (0x06)");
    const pReply = await this._waitSysEx((d) => d.length > 8 && d[7] === CMD_PRODUCT_NAME_RESP, 400);
    if (pReply) {
      const name = parseProductNameSysEx(pReply);
      if (name) {
        const portIsMo = /mo/i.test(this.outPortName) || /mo/i.test(this.inPortName);
        this.deviceModel = /mo/i.test(name) || portIsMo ? "TD-3-MO" : "TD-3";
      }
    }
    this._sendSysEx(buildGetFirmware(this.modelId), "Get Firmware (0x08)");
    const fReply = await this._waitSysEx((d) => d.length > 8 && d[7] === CMD_FIRMWARE_RESP, 400);
    if (fReply) {
      const fw = parseFirmwareSysEx(fReply);
      if (fw) this.firmware = fw;
    }
    this._sendSysEx(buildGetConfig(this.modelId), "Get Config (0x75)");
    const cReply = await this._waitSysEx((d) => d.length > 17 && d[7] === CMD_CONFIG_RESP, 500);
    if (cReply) {
      const cfg = parseConfigSysEx(cReply);
      if (cfg) this.config = cfg;
    }
  }

  async readConfig() {
    if (this.simulated) {
      this._log("RX", "SYSEX", "Config Dump (WEB SIM)");
      return { ...this.config };
    }
    await this.identifyHardware();
    return { ...this.config };
  }

  async setClockSource(source) {
    const src = Math.max(0, Math.min(3, Math.trunc(Number(source) || 0)));
    this._sendSysEx(new Uint8Array([0xf0, 0x00, 0x20, 0x32, 0x00, 0x01, this.modelId & 0x7f, 0x1b, src, 0xf7]), `Set Clock Source=${src}`);
    this.config.clock_source = src;
    this.simBank.config.clock_source = src;
    this.onEvent({ type: "status", status: this.getStatus() });
    return src;
  }

  async writeConfig(cfg) {
    this.stop();
    const clean = defaultConfig(cfg);
    this._flushNotes();
    const msgs = buildConfigSetMessages(clean, this.modelId);
    for (let i = 0; i < msgs.length; i++) {
      this._sendSysEx(msgs[i], `Set Config #${i + 1}`);
      if (!this.simulated) await sleep(30);
    }
    this.config = clean;
    this.simBank.config = clean;
    this.onEvent({ type: "status", status: this.getStatus() });
    return clean;
  }

  async pullPattern(slotId, retries = 3) {
    const [g, p] = gpFromSlotId(slotId);
    if (this.simulated) {
      this._log("RX", "SYSEX", `Pull ${slotId} (SIM)`);
      return sanitizePattern(this.simBank.patterns[slotId], g, p);
    }
    this._flushNotes();
    const req = buildGetPattern(g, p, this.modelId);
    for (let attempt = 1; attempt <= retries; attempt++) {
      this._sendSysEx(req, `Pull ${slotId} (try ${attempt})`);
      const reply = await this._waitSysEx(
        (d) => d.length >= 123 && d[7] === CMD_PUT_PATTERN && (d[8] & 0x03) === g && (d[9] & 0x0f) === p,
        550
      );
      if (reply) {
        const parsed = parsePatternSysEx(reply);
        if (parsed) return parsed;
      }
    }
    throw new Error(`TD-3 did not respond to pattern pull for ${slotId}. Check USB cable and close SynthTribe.`);
  }

  async pushPattern(pat) {
    const clean = sanitizePattern(pat);
    if (this.simulated) {
      this.simBank.patterns[clean.slot_id] = clean;
      this._log("TX", "SYSEX", `Push ${clean.slot_id} (SIM)`);
      return;
    }
    this._flushNotes();
    const ack = this.inPort ? this._waitSysEx((d) => d.length >= 11 && d[7] === CMD_ACK, 400) : null;
    if (!this._sendSysEx(buildPutPattern(clean, this.modelId), `Push ${clean.slot_id}`)) {
      throw new TransferError(
        `Could not write ${clean.slot_id}: the TD-3 is not reachable (unplugged or port closed). Check the USB cable, then reconnect from the device pill.`
      );
    }
    const reply = await ack;
    if (reply && reply[9] !== 0) throw new TransferError(`The TD-3 refused to write ${clean.slot_id}.`);
    if (!reply) await sleep(Math.max(30, this.sysexPacingMs));
    if (!this.inPort) return; // the TD-3 cannot be read: nothing to check with
    // Read the slot back: "written" on the screen must mean that the TD-3 really holds it.
    let stored;
    try {
      stored = await this.pullPattern(clean.slot_id);
    } catch (err) {
      throw new TransferError(`${clean.slot_id} was sent but could not be checked. ${err.message}`);
    }
    if (stored.signature !== clean.signature) {
      throw new TransferError(`${clean.slot_id} was sent, but the TD-3 holds something else. Try again.`);
    }
  }

  /** What the TD-3 holds in all 64 slots (read only, about 1/4 s). Stops playback. */
  async readDevice() {
    this.stop();
    const patterns = {};
    if (!this.simulated && !this.inPort) return patterns;
    this.transferActive = true;
    try {
      for (const sid of allSlotIds()) patterns[sid] = await this.pullPattern(sid);
      return patterns;
    } finally {
      this.transferActive = false;
    }
  }

  async pullAll64() {
    this.stop();
    this._cancelTransfer = false;
    this.transferActive = true;
    const slots = allSlotIds();
    const patterns = {};
    try {
      const cfg = await this.readConfig();
      for (let i = 0; i < slots.length; i++) {
        if (this._cancelTransfer) throw new Error(`Pull cancelled after ${i} of ${slots.length} slots. Your patterns were not changed.`);
        const sid = slots[i];
        patterns[sid] = await this.pullPattern(sid);
        this.onEvent({ type: "transfer", op: "pull", done: i + 1, total: slots.length, slot_id: sid });
        if (this.simulated) await sleep(8);
      }
      return sanitizeBank({ device_model: this.deviceModel, firmware: this.firmware, config: cfg, patterns });
    } finally {
      this.transferActive = false;
      this.onEvent({ type: "transfer_done", op: "pull", cancelled: this._cancelTransfer });
    }
  }

  /** Read some slots from the TD-3, e.g. to back up what a push is about to overwrite. */
  async readSlots(slotIds) {
    this.stop();
    this._cancelTransfer = false;
    this.transferActive = true;
    const out = {};
    try {
      for (let i = 0; i < slotIds.length; i++) {
        if (this._cancelTransfer) throw new Error("Cancelled before writing: nothing was changed on the TD-3.");
        out[slotIds[i]] = await this.pullPattern(slotIds[i]);
        this.onEvent({ type: "transfer", op: "backup", done: i + 1, total: slotIds.length, slot_id: slotIds[i] });
      }
      return out;
    } finally {
      this.transferActive = false;
      this.onEvent({ type: "transfer_done", op: "backup", cancelled: this._cancelTransfer });
    }
  }

  async pushSlots(patterns) {
    this.stop();
    this._cancelTransfer = false;
    this.transferActive = true;
    let written = 0;
    try {
      for (let i = 0; i < patterns.length; i++) {
        if (this._cancelTransfer) break;
        try {
          await this.pushPattern(patterns[i]);
        } catch (err) {
          throw new TransferError(`${err.message} ${written} of ${patterns.length} slot(s) were written before that.`, written);
        }
        written++;
        this.onEvent({ type: "transfer", op: "push", done: i + 1, total: patterns.length, slot_id: patterns[i].slot_id });
        if (this.simulated) await sleep(8);
      }
      return written;
    } finally {
      this.transferActive = false;
      this.onEvent({ type: "transfer_done", op: "push", written, cancelled: this._cancelTransfer });
    }
  }

  cancelTransfer() {
    this._cancelTransfer = true;
  }

  // ---------------- Live Playback & MIDI Clock ----------------

  _velocities() {
    const t = this.config.accent_velocity ?? 96;
    const acc = Math.min(127, Math.max(t + 18, 100));
    const norm = Math.max(1, Math.min(t - 22, 72));
    return [acc <= t ? Math.min(127, t + 1) : acc, norm >= t ? Math.max(1, t - 1) : norm];
  }

  start() {
    if (this.playing) return;
    this.playing = true;
    this._stepCounter = 0;
    this._stepBars = 0;
    this.chainIndex = 0;
    this._nextStepTime = performance.now();
    if (this.sendMidiClock) {
      this._send([0xfa]);
      this._log("TX", "CLOCK", "MIDI Start (0xFA)");
    }
    this._timer.start(10);
    this.onEvent({ type: "transport", playing: true, bpm: this.bpm });
  }

  stop() {
    const was = this.playing;
    this.playing = false;
    this.currentStep = -1;
    this._timer.stop();
    if (was && this.sendMidiClock) {
      this._send([0xfc]);
      this._log("TX", "CLOCK", "MIDI Stop (0xFC)");
    }
    this._flushNotes();
    if (was) this.onEvent({ type: "transport", playing: false, step: -1 });
  }

  _schedulerTick() {
    if (!this.playing) return;
    this._tickMod();
    const now = performance.now();
    // After a long pause (computer asleep, page frozen), go on from now instead of
    // firing all the missed steps at once.
    if (this._nextStepTime < now - 150) this._nextStepTime = now;
    while (this._nextStepTime <= now + 18) {
      const pat = this.patternChain.length ? this.patternChain[this.chainIndex % this.patternChain.length] : this.livePattern;
      const stepIdx = this._stepCounter % pat.length;
      const baseStepMs = pat.triplet ? (60000 / this.bpm) / 3 : (60000 / this.bpm) / 4;
      const stepMs = !pat.triplet && this.swing > 0.501
        ? baseStepMs * (stepIdx % 2 === 1 ? 2 * (1 - this.swing) : 2 * this.swing)
        : baseStepMs;

      this._modBars = this._stepBars;
      this._modTime = this._nextStepTime;
      this._stepBars += (stepMs * this.bpm) / 240000;
      this._fireStep(pat, stepIdx, stepMs, this._nextStepTime);

      // Schedule 6 (or 8 for triplet) 24PPQ MIDI Clock pulses inside this step
      if (this.sendMidiClock && !this.simulated && this.outPort) {
        const pulses = pat.triplet ? 8 : 6;
        const pInt = stepMs / pulses;
        for (let k = 0; k < pulses; k++) {
          this._send([0xf8], this._nextStepTime + k * pInt);
        }
      }

      this._nextStepTime += stepMs;
      this._stepCounter++;
      if (this._stepCounter >= pat.length) {
        this._stepCounter = 0;
        if (this.patternChain.length) this.chainIndex = (this.chainIndex + 1) % this.patternChain.length;
      }
    }
  }

  _fireStep(pat, stepIdx, stepMs, whenMs) {
    const st = pat.steps[stepIdx];
    const prev = pat.steps[(stepIdx - 1 + pat.length) % pat.length];
    const nxt = pat.steps[(stepIdx + 1) % pat.length];
    this.currentStep = stepIdx;

    // LIVE MOD on accents, note length and octave: read the waves in the middle of the step.
    let { pitch, accent } = st;
    let gateOffset = 0;
    if (st.gate === "note") {
      const middle = this._modBars + (stepMs * this.bpm) / 480000;
      ({ pitch, accent, gate: gateOffset } = applyToStep(this.lfos, middle, st.pitch, st.accent));
    }
    const gateRatio = Math.max(0.1, Math.min(0.95, (accent ? 0.65 : 0.52) + gateOffset));

    this.onEvent({
      type: "step",
      step: stepIdx,
      slot_id: pat.slot_id,
      chain_index: this.patternChain.length ? this.chainIndex : -1,
      length: pat.length,
      triplet: pat.triplet,
      pitch,
      gate: st.gate,
      accent,
      gate_ratio: gateOffset ? gateRatio : null,
      slide: st.slide,
      prev_slide: prev.slide,
      step_dur: stepMs / 1000,
    });

    if (this.outputMode !== "midi" && this.outputMode !== "both") return;
    const ch = this.config.midi_in_channel & 0x0f;
    const note = Math.max(0, Math.min(127, pitch + this.liveMidiOffset));
    const [accVel, normVel] = this._velocities();

    if (st.gate === "rest") {
      if (this._soundingNote !== null) {
        this._send([0x80 | ch, this._soundingNote, 0], whenMs);
        this._soundingNote = null;
      }
      return;
    }
    if (st.gate === "tie") {
      if (this._soundingNote !== null && !st.slide && nxt.gate !== "tie") {
        this._send([0x80 | ch, this._soundingNote, 0], whenMs + stepMs * 0.55);
        this._soundingNote = null;
      }
      return;
    }

    const vel = accent ? accVel : normVel;
    const prevNote = this._soundingNote;
    if (prevNote !== null && prev.slide && prevNote === note) {
      // Slide into the same pitch: the key is already held, keep holding it. A second Note On
      // with only one Note Off later left the note stuck on the TD-3, which then went silent.
    } else if (prevNote !== null && prev.slide) {
      // Strict TD-3 Slide overlap: Note-On 10ms BEFORE previous Note-Off
      this._send([0x90 | ch, note, vel], whenMs);
      if (prevNote !== note) this._send([0x80 | ch, prevNote, 0], whenMs + 10);
    } else {
      if (prevNote !== null) this._send([0x80 | ch, prevNote, 0], whenMs);
      this._send([0x90 | ch, note, vel], whenMs);
    }
    this._soundingNote = note;

    if (!st.slide && nxt.gate !== "tie") {
      const gateEnd = whenMs + stepMs * gateRatio;
      this._send([0x80 | ch, note, 0], gateEnd);
      this._soundingNote = null;
    }
  }

  previewNote(pitch, accent = false, durationMs = 170) {
    if (this.outputMode !== "midi" && this.outputMode !== "both") return;
    const ch = this.config.midi_in_channel & 0x0f;
    const note = Math.max(0, Math.min(127, pitch + this.liveMidiOffset));
    if (this._heldNotes.has(note)) return; // already sounding: a second Note On would leave it stuck
    const [accVel, normVel] = this._velocities();
    const now = performance.now();
    this._send([0x90 | ch, note, accent ? accVel : normVel], now);
    this._send([0x80 | ch, note, 0], now + durationMs);
  }

  // ---------------- LIVE MOD: CC 74 filter cutoff (TD-3-MO) and the two LFOs ----------------

  getMod() {
    return { cutoff: this.cutoff, lfos: this.lfos.map((l) => ({ ...l })) };
  }

  /** Change some settings of LFO 1 and/or 2, e.g. [{}, { on: true, target: "pitch" }]. */
  setMod(patches) {
    const list = Array.isArray(patches) ? patches : [];
    this.lfos = this.lfos.map((lfo, i) => cleanLfo(list[i], lfo));
    return this.getMod();
  }

  /** Move the cutoff. The next tick sends it, or at once with `force`. */
  setCC74(val, force = false) {
    this.cutoff = Math.max(0, Math.min(127, Math.round(Number(val) || 0)));
    this._cutoffUsed = true;
    if (force) this._sendCutoff(this.cutoff);
    return this.cutoff;
  }

  _sendCutoff(value) {
    const v = Math.max(0, Math.min(127, Math.round(value)));
    if (v !== this._cutoffLastSent && this.deviceModel === "TD-3-MO") {
      if (this._send([0xb0 | (this.config.midi_in_channel & 0x0f), 74, v])) this._cutoffLastSent = v;
    }
    return v;
  }

  /** Pitch bend, limited to the bend range set in the TD-3 (0 = the TD-3 ignores bend). */
  _sendBend(semitones) {
    const range = this.config.pitch_bend_range ?? 2;
    const offset = range > 0 ? Math.round((semitones / range) * 8191) : 0;
    const v = 8192 + Math.max(-8191, Math.min(8191, offset));
    if (v === this._bendLastSent) return;
    if (this._send([0xe0 | (this.config.midi_in_channel & 0x0f), v & 0x7f, v >> 7])) this._bendLastSent = v;
  }

  /** Leave the TD-3 as it was: no pitch bend, cutoff back on the slider position. */
  _releaseMod() {
    this._sendBend(0);
    if (this._cutoffUsed && this._cutoffLastSent >= 0) this._sendCutoff(this.cutoff);
    // A machine connected next has received nothing yet.
    this._cutoffLastSent = -1;
    this._bendLastSent = 8192;
  }

  /** Move the continuous targets, playing or not. */
  _tickMod() {
    const now = performance.now();
    // Nothing between the SysEx messages of a transfer.
    if (this.transferActive || now - this._modLastTick < 15) return;
    this._modLastTick = now;
    // Re-anchor on every tick, so that a tempo change does not make the waves jump.
    this._modBars += ((now - this._modTime) * this.bpm) / 240000;
    this._modTime = now;
    const offsets = continuousMods(this.lfos, this._modBars);
    if ("cutoff" in offsets) this._cutoffUsed = true;
    const target = Math.max(0, Math.min(127, Math.round(this.cutoff + (offsets.cutoff || 0))));
    const cutoff = this._cutoffUsed ? this._sendCutoff(target) : target;
    this._sendBend(offsets.pitch || 0);
    const active = this.lfos.some((l) => l.on);
    // One last event when the LFOs stop: back to zero.
    if (active || this._modActive) this.onEvent({ type: "mod", bars: this._modBars, cutoff, offsets });
    this._modActive = active;
  }
}
