/**
 * The link between the app and the TD-3, as the user sees it:
 * - finds and connects the TD-3 by itself, and reads what it holds (never writes on its own);
 * - says for every slot whether the app's pattern is on the TD-3 or not;
 * - says what PLAY will do, and never lets PLAY be silent without a word;
 * - warns before a write replaces something, and offers a free slot instead.
 *
 * This file is shared verbatim by the desktop edition (frontend/) and the web edition (web/).
 */

import { escapeHtml, renderPatternSparklineSVG } from "./sparkline.js";

const SIMULATOR_KEY = "smiley303.simulator"; // the user chose the simulator: do not connect by ourselves
const CLOCK_NAMES = ["its own clock", "the MIDI DIN socket", "USB", "the trigger input"];

export const isEmptyPattern = (p) => !p || !p.steps.slice(0, p.length).some((st) => st.gate !== "rest");

/** "2A3" -> "group 2, section A, pattern 3" */
export const slotWords = (sid) => `group ${sid[0]}, section ${sid[1]}, pattern ${sid[2]}`;

export class Td3Link {
  constructor(app) {
    this.app = app;
    this.checking = false;
    this._key = null;
    this._written = {}; // slot -> signature this app wrote there since the page was opened
    this._warnedNoTd3 = false;
  }

  get _status() {
    return this.app.state.status || {};
  }

  /** A real TD-3 is connected (not the simulator). */
  get real() {
    return Boolean(this._status.connected && !this._status.simulated);
  }

  get _name() {
    return this._status.device_model || "TD-3";
  }

  // ---------------- Connection ----------------

  _prefersSimulator() {
    if (this.app.state.simulateOnly) return true; // the desktop server was started with --simulate
    try {
      return localStorage.getItem(SIMULATOR_KEY) === "1";
    } catch {
      return false;
    }
  }

  rememberChoice(simulator) {
    this.app.state.simulateOnly = false; // choosing here overrides --simulate
    try {
      if (simulator) localStorage.setItem(SIMULATOR_KEY, "1");
      else localStorage.removeItem(SIMULATOR_KEY);
    } catch {} // private browsing: the choice lasts until the page is closed
  }

  /** Once at start-up, and when a TD-3 is plugged in. */
  async autoConnect() {
    if (this.real) return this.check();
    if (this._status.simulated && !this._prefersSimulator() && this.app.state.ports?.detected_td3) await this.connect();
  }

  async onTd3Found() {
    const ports = await this.app.api("/api/ports");
    if (ports) this.app.state.ports = ports;
    if (!this.real && !this._prefersSimulator()) await this.connect();
  }

  async connect() {
    const res = await this.app.api("/api/hardware/connect", { method: "POST", body: JSON.stringify({ simulate: false }) });
    if (!res) return false;
    this.app.state.status = res.status;
    this.app.state.ports = res.ports;
    if (this.real) this.rememberChoice(false);
    this.app.syncTopbar();
    return this.real;
  }

  /** Called on every status change: what the TD-3 holds is only known for the machine we read. */
  watch() {
    const st = this._status;
    const key = st.connected ? `${st.simulated}|${st.out_port}` : "none";
    if (key === this._key) return;
    const first = this._key === null;
    this._key = key;
    if (first) return;
    this.app.state.hwSignatures = {};
    this.app.state.devicePatterns = {};
    this._written = {};
    if (st.connected) this.check();
    else this.refresh();
  }

  /** Read (only) the 64 slots of the TD-3. */
  async check({ tell = this.real } = {}) {
    if (this.checking) return;
    this.checking = true;
    this.refresh();
    const res = await this.app.api("/api/hardware/check", { method: "POST" });
    this.checking = false;
    this.adopt(res);
    this.app.syncTopbar();
    if (this.app.currentView === "bank") this.app.renderAll();
    if (res && tell) {
      const left = Object.keys(this.app.state.bank.patterns).filter((sid) => this.isUnsent(sid)).length;
      this.app.toast(`${this._name} read. ${left ? `${left} slot${left > 1 ? "s" : ""} of the app ${left > 1 ? "are" : "is"} not written on it.` : "It holds the same patterns as the app."}`);
    }
  }

  adopt(res) {
    if (res?.hw_signatures) this.app.state.hwSignatures = res.hw_signatures;
    if (res?.device_patterns) this.app.state.devicePatterns = res.device_patterns;
  }

  // ---------------- What is written ----------------

  /** "written", "differs", "empty" (free on the TD-3), "only" (empty in the app, not on the TD-3),
   *  "blank" (empty on both sides) or "unknown". */
  slotState(sid) {
    const signature = this.app.state.hwSignatures?.[sid];
    const pat = this.app.state.bank?.patterns[sid];
    if (!signature || !pat?.signature) return "unknown";
    const held = this.app.state.devicePatterns?.[sid];
    if (held && isEmptyPattern(held) && isEmptyPattern(pat)) return "blank";
    if (signature === pat.signature) return "written";
    if (isEmptyPattern(pat)) return "only";
    return held && isEmptyPattern(held) ? "empty" : "differs";
  }

  /** Marks on the pattern tiles. Only for a real TD-3: the simulator says nothing about it. */
  isUnsent(sid) {
    return this.real && ["differs", "empty"].includes(this.slotState(sid));
  }

  isWritten(sid) {
    return this.real && this.slotState(sid) === "written";
  }

  /** First slot that is empty both in the app and on the TD-3. */
  _freeSlot() {
    return Object.keys(this.app.state.bank.patterns).sort().find((sid) => this.slotState(sid) === "blank");
  }

  // ---------------- PLAY ----------------

  async setOutput(mode) {
    const res = await this.app.api("/api/transport", { method: "POST", body: JSON.stringify({ output_mode: mode }) });
    if (!res) return;
    this.app.state.status = res.status;
    if (mode === "midi") this.app.audio.silence();
    this.app.syncTopbar();
  }

  /** Before PLAY: false = do not start. */
  async readyToPlay() {
    const mode = this._status.output_mode || "both";
    if (this._status.playing || mode === "synth" || this.real) return true;
    if (!this._prefersSimulator() && (await this.connect())) return true;
    if (mode === "both") {
      if (!this._warnedNoTd3) this.app.toast("No TD-3 connected: you only hear the app's own synth.");
      this._warnedNoTd3 = true;
      return true;
    }
    const choice = await this._ask(
      "NO TD-3 CONNECTED",
      `<p>The sound is set to <b>TD-3</b>, but no TD-3 is connected, so PLAY would be silent.</p>
       <ul>
         <li>Is the TD-3 switched on and plugged into this computer with its USB cable?</li>
         <li>If the browser asked to use MIDI devices, was it allowed? (The icon left of the address changes it.)</li>
         <li>Close SynthTribe and any music software that may be using the TD-3.</li>
       </ul>
       ${this._status.last_error ? `<p class="ask-note">${escapeHtml(this._status.last_error)}</p>` : ""}`,
      [["setup", "CONNECTION SETTINGS"], ["app", "PLAY IN THE APP", "btn-acid"]]
    );
    if (choice === "setup") this.app.hwDrawer.open();
    if (choice !== "app") return false;
    await this.setOutput("synth");
    return true;
  }

  // ---------------- WRITE / LOAD ----------------

  /** Write one slot to the TD-3. Asks first if that replaces something this app did not write. */
  async write(sid, { quiet = false } = {}) {
    const { app } = this;
    await app.flushEdits();
    if (!this._status.connected) {
      if (quiet || !(await this.connect())) return app.toast("Nothing was written: no TD-3 connected.", true);
      await this.check({ tell: false });
    }
    const state = this.slotState(sid);
    const signature = app.state.hwSignatures?.[sid];
    const ours = Boolean(signature) && this._written[sid] === signature;
    if (!quiet && this.real) {
      if (state === "written") return app.toast(`${sid} is already on the ${this._name}.`);
      if ((["differs", "only"].includes(state) && !ours) || state === "unknown") {
        const target = await this._confirmReplace(sid, state);
        if (!target) return;
        if (target !== sid) {
          const res = await app.api("/api/bank/copy", { method: "POST", body: JSON.stringify({ src: sid, dst: target, swap: false }) });
          if (!res) return;
          app.state.bank = res.bank;
          app.state.diffVsLatest = res.diff_vs_latest;
          await app.selectActiveSlot(target);
          sid = target;
        }
      }
    }
    const wasPlaying = this._status.playing; // a transfer stops playback
    const res = await app.api("/api/hardware/push-slots", {
      method: "POST",
      body: JSON.stringify({ slot_ids: [sid], auto_snapshot: false, backup_device: !(quiet && ours) }),
    });
    if (res) {
      this.adopt(res);
      if (res.snapshots) app.state.snapshots = res.snapshots;
      app.state.diffVsLatest = res.diff_vs_latest;
      this._written[sid] = app.state.hwSignatures[sid];
      if (!quiet) {
        app.toast(
          this.real
            ? `${sid} is written on the ${this._name}.${res.device_snapshot ? " What it held before is in the VAULT." : ""}`
            : `${sid} is written on the simulator only: no TD-3 is connected.`
        );
      }
    }
    app.syncTopbar();
    if (wasPlaying && !this._status.playing) await app.togglePlay();
  }

  async _confirmReplace(sid, state) {
    const { app } = this;
    if (state === "unknown") {
      const ok = await this._ask(
        `WRITE ${sid} WITHOUT A BACKUP?`,
        `<p>The app cannot read this TD-3 (no MIDI input), so it cannot tell what ${sid} holds or save it first. Whatever is there will be replaced.</p>`,
        [["ok", `WRITE ${sid}`, "btn-acid"]]
      );
      return ok ? sid : null;
    }
    const pat = app.state.bank.patterns[sid];
    const free = this._freeSlot();
    const erase = isEmptyPattern(pat);
    const card = (title, p, note) =>
      `<div class="ask-card"><b>${title}</b>${renderPatternSparklineSVG(p, 200, 46)}<span>${escapeHtml(note)}</span></div>`;
    const choice = await this._ask(
      erase ? `ERASE ${sid} ON THE TD-3?` : `REPLACE ${sid} ON THE TD-3?`,
      `<p>${sid} (${slotWords(sid)}) already holds another pattern on your ${escapeHtml(this._name)}.</p>
       <div class="ask-compare">
         ${card("NOW ON THE TD-3", app.state.devicePatterns[sid], "will be replaced")}
         <span class="ask-arrow">←</span>
         ${card("IN THE APP", pat, erase ? "empty pattern" : pat.name || "untitled")}
       </div>
       <p class="ask-note">The pattern being replaced is saved in the VAULT first, so you can get it back.
       You do not need to write to listen: PLAY already sends the pattern to the TD-3.</p>`,
      [
        ...(free && !erase ? [["free", `USE FREE SLOT ${free}`]] : []),
        ["ok", erase ? `ERASE ${sid}` : `REPLACE ${sid}`, "btn-acid"],
      ]
    );
    return choice === "free" ? free : choice === "ok" ? sid : null;
  }

  /** Put the TD-3's pattern in the app (the app's one stays one UNDO away). */
  async load(sid) {
    await this.app.pullSingleSlotFromHardware(sid);
  }

  async toggleAutoWrite() {
    const { app } = this;
    if (!app.state.autoWriteHw) {
      const ok = await this._ask(
        "TURN AUTO-WRITE ON?",
        `<p>Each edit will be written at once to the slot you are editing on the ${escapeHtml(this._name)}, without asking.</p>
         <p class="ask-note">What a slot held before the first write is saved in the VAULT. Playback starts again from step 1 after each write.</p>`,
        [["ok", "TURN ON", "btn-acid"]]
      );
      if (!ok) return;
    }
    app.state.autoWriteHw = !app.state.autoWriteHw;
    this.refresh();
  }

  /** HW 4B8: copy the pattern to slot 4B8 and let the TD-3's own sequencer play it. */
  async playOnScratch() {
    const { app } = this;
    const held = app.state.devicePatterns?.["4B8"];
    const ours = this._written["4B8"] && this._written["4B8"] === app.state.hwSignatures?.["4B8"];
    if (this.real && !ours && !isEmptyPattern(held)) {
      const ok = await this._ask(
        "REPLACE 4B8 ON THE TD-3?",
        `<p>This copies the pattern to slot 4B8, and 4B8 holds a pattern on your ${escapeHtml(this._name)}. It is saved in the VAULT first.</p>
         <p class="ask-note">Only needed to hear the TD-3's own sequencer. PLAY sends any pattern to the TD-3 without writing.</p>`,
        [["ok", "REPLACE 4B8", "btn-acid"]]
      );
      if (!ok) return;
    }
    await app.flushEdits();
    const res = await app.api("/api/hardware/audition-scratch", {
      method: "POST",
      body: JSON.stringify({ slot_id: app.state.activeSlot, scratch_slot: "4B8", start_clock: true }),
    });
    if (!res) return;
    this.adopt(res);
    this._written["4B8"] = app.state.hwSignatures["4B8"];
    app.state.status = res.status;
    app.syncTopbar();
  }

  // ---------------- The card above the patterns ----------------

  refresh() {
    const pat = this.app.getActivePattern();
    if (pat) this.app.seqView.updateSyncBar(pat);
  }

  _slotLine(sid) {
    const name = this._name;
    if (this.checking) return ["unknown", "READING…", `Reading what the ${name} holds.`];
    if (!this._status.connected) return ["off", "NO TD-3", "Connect it to see what is written on it."];
    if (this._status.simulated) return ["off", "NO TD-3", "Simulator: nothing reaches a real TD-3."];
    return {
      written: ["written", "✓ WRITTEN", `This pattern is on the ${name}: ${slotWords(sid)}.`],
      differs: ["dirty", "NOT WRITTEN", `The ${name} holds another pattern in ${sid}.`],
      empty: ["dirty", "NOT WRITTEN", `${sid} is free on the ${name}: writing replaces nothing.`],
      only: ["only", "ONLY ON THE TD-3", `${sid} is empty in the app. The ${name} holds a pattern there.`],
      blank: ["unknown", "EMPTY", `${sid} is empty in the app and on the ${name}.`],
      unknown: ["unknown", "UNKNOWN", `The app cannot read this ${name}: no MIDI input.`],
    }[this.slotState(sid)];
  }

  /** [text, warning?, button id, button label] */
  _playLine() {
    const mode = this._status.output_mode || "both";
    if (mode === "hw_scratch") {
      const usb = this._status.config?.clock_source === 2;
      return [`starts the TD-3's own sequencer. On the TD-3, select ${slotWords("4B8")}.${usb ? "" : " Its clock must be set to USB."}`, !usb, "live", "BACK TO LIVE NOTES"];
    }
    if (!this.real) {
      return mode === "midi"
        ? ["would be silent: the sound is set to TD-3 and none is connected.", true, "synth", "HEAR IT IN THE APP"]
        : ["is heard in the app only.", false, null, null];
    }
    if (mode === "synth") return [`is heard in the app only: the ${this._name} gets nothing.`, true, "midi", "PLAY ON THE TD-3"];
    return [`sends this pattern live to the ${this._name}${mode === "both" ? " and to the app's synth" : ""}. No need to write it first.`, false, null, null];
  }

  cardHTML(sid) {
    const st = this._status;
    const [cls, label, text] = this._slotLine(sid);
    const [play, warn, playAct, playLabel] = this._playLine();
    const state = this.real && !this.checking ? this.slotState(sid) : "unknown";
    const held = this.app.state.devicePatterns?.[sid];
    const src = st.config?.clock_source ?? 0;
    const btn = (act, text, title, extra = "") => `<button class="btn-mini ${extra}" data-link="${act}" title="${escapeHtml(title)}">${escapeHtml(text)}</button>`;

    let buttons = "";
    if (!this.real) {
      buttons = btn("connect", "CONNECT MY TD-3", "Look for a TD-3 on USB and connect to it. Nothing is written to it.", "btn-acid");
    } else {
      if (state === "differs" || state === "empty" || state === "unknown") {
        buttons += btn("write", `↑ WRITE ${sid}`, "Store this pattern in the TD-3's memory, to play it there without the computer. Asks before replacing another pattern.", "btn-acid");
      }
      if (state === "only") {
        buttons += btn("load", "↓ LOAD IT IN THE APP", "Copy the TD-3's pattern to the app, to see, edit and save it.", "btn-acid");
        buttons += btn("write", `ERASE ${sid} ON THE TD-3`, "Make this slot empty on the TD-3 too. Asks first.");
      }
      if (state === "differs") buttons += btn("load", "↓ LOAD THE TD-3'S", "Replace the app's pattern with the one the TD-3 holds in this slot (UNDO puts yours back).");
      buttons += btn("check", "↻", "Read the TD-3 again, for example after editing a pattern on the machine itself. Nothing is written.");
      buttons += btn("auto", `AUTO-WRITE: ${this.app.state.autoWriteHw ? "ON" : "OFF"}`, "When ON, every edit is written at once to the TD-3.", this.app.state.autoWriteHw ? "active" : "");
    }

    return `
      <div class="link-row">
        <strong class="link-slot">${sid}</strong>
        <span class="sync-pill ${cls}" id="sync-status-pill">${label}</span>
        <span class="link-text">${escapeHtml(text)}</span>
        ${state === "differs" || state === "only" ? `<span class="link-held" title="What the TD-3 holds in ${sid} now">ON THE TD-3 ${renderPatternSparklineSVG(held, 110, 24)}</span>` : ""}
        <span class="link-actions">${buttons}</span>
      </div>
      <div class="link-row link-play ${warn ? "warn" : ""}">
        <span class="link-text"><b>▶ PLAY</b> ${escapeHtml(play)}</span>
        ${playAct ? btn(playAct, playLabel, "Change where PLAY is heard") : ""}
        ${
          this.real && src !== 0 && st.output_mode !== "hw_scratch"
            ? `<span class="link-clock">The TD-3's own START button waits for a clock from ${CLOCK_NAMES[src]}. ${btn("clock", "USE ITS OWN CLOCK", "Set the TD-3's clock to internal, so that it plays on its own. This setting is written to the TD-3.")}</span>`
            : ""
        }
      </div>`;
  }

  /** A click on a [data-link] button of the card. */
  async onAction(act) {
    const sid = this.app.state.activeSlot;
    if (act === "write") return this.write(sid);
    if (act === "load") return this.load(sid);
    if (act === "check") return this.check();
    if (act === "auto") return this.toggleAutoWrite();
    if (act === "clock") return this.app.setClockSource(0);
    if (act === "live") return this.setOutput("both");
    if (act === "midi" || act === "synth") return this.setOutput(act);
    if (act === "connect" && !(await this.connect())) this.app.hwDrawer.open();
  }

  // ---------------- Dialog ----------------

  /** Dialog with CANCEL and the given [value, label, class] buttons. Resolves to a value or null. */
  _ask(title, bodyHtml, buttons) {
    return new Promise((resolve) => {
      const root = document.getElementById("modal-root");
      root.classList.remove("hidden");
      root.innerHTML = `
        <div class="modal-box ask-box">
          <div class="modal-title">${escapeHtml(title)}</div>
          <div class="ask-body">${bodyHtml}</div>
          <div class="row" style="justify-content:flex-end;margin-top:6px">
            <button data-ask="">CANCEL</button>
            ${buttons.map(([value, label, cls = ""]) => `<button data-ask="${value}" class="${cls}">${escapeHtml(label)}</button>`).join("")}
          </div>
        </div>`;
      const finish = (value) => {
        root.classList.add("hidden");
        root.innerHTML = "";
        resolve(value || null);
      };
      root.querySelectorAll("[data-ask]").forEach((b) => b.addEventListener("click", () => finish(b.dataset.ask)));
      this.app._closeOnEscape(() => finish(null));
    });
  }
}
