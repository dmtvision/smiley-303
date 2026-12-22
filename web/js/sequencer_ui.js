/**
 * Sequencer View:
 * - Slot quick-switcher (Group 1-4, A/B, 1-8), Length 1-16, Triplet, A/B Compare, Undo/Redo, 4 Scratchpads
 * - Researched Acid Generator strip with collapsible TUNE drawer + 8x Variation Arc
 * - Interactive 16-step Piano Roll Canvas (click-drag pitch painting, right-click rest, cyan Slide arcs, yellow Accents)
 * - Per-step tactile control matrix (Note, Gate/Tie/Rest, ACC, SLD, LOCK)
 * - Transforms, Independent Lane Rotation, Polyrhythm Unroll & Live Pattern Chain bar
 * - Collapsible Right-Hand Drawer: TD-3-MO CC 74 Filter Cutoff + Synced LFO + Interactive Analog Patch Recall Sheet
 */

import { MAX_PITCH, MIN_PITCH, NOTE_NAMES, escapeHtml, isBlackKey, pitchToName, renderKnobSVG } from "./sparkline.js";

export class SequencerView {
  constructor(container, app) {
    this.container = container;
    this.app = app;

    this.sideOpen = true;
    this.tuneOpen = false;
    this.compareActive = false;
    this.originalSnapshot = null; // For A/B compare
    this.scratchpads = [null, null, null, null];

    // Generator UI state
    this.genState = {
      genre: "acid_house",
      root_note: "A",
      scale: "pentatonic_minor",
      chaos: 35,
      density: null,
      accent_density: null,
      slide_density: null,
      octave_jump: null,
      root_anchor: null,
      euclidean_hits: 0,
    };

    // Piano roll interaction state
    this.painting = false;
    this.paintMode = "note"; // 'note' | 'rest'
    this.lastPaintedStep = -1;
    this.hoverStep = -1;
    this.playingStep = -1;

    this._built = false;
  }

  render() {
    const pat = this.app.getActivePattern();
    if (!pat) return;

    if (!this._built) {
      this._buildSkeleton();
      this._built = true;
    }
    this._syncHeader(pat);
    this.updateSyncBar(pat);
    this._syncGeneratorUI();
    this._renderStepControls(pat);
    this._renderChainBar();
    this._renderSideDrawer(pat);
    this.drawPianoRoll();
  }

  renderFast(pat, includeSide = false) {
    if (!this._built || !pat) return;
    this.updateSyncBar(pat);
    this._renderStepControls(pat);
    this.drawPianoRoll();
    if (includeSide) this._renderSideDrawer(pat);
  }

  updateSyncBar(pat) {
    if (!this._built || !pat) return;
    const bar = this.container.querySelector("#seq-sync-bar");
    const loc = this.container.querySelector("#sync-slot-location");
    const pill = this.container.querySelector("#sync-status-pill");
    const writeBtn = this.container.querySelector("#btn-write-slot-now");
    const autoBtn = this.container.querySelector("#btn-auto-write-hw");
    if (!bar || !loc || !pill) return;

    const sec = pat.pattern < 8 ? "A" : "B";
    const num = (pat.pattern % 8) + 1;
    const dev = this.app.state.status?.device_model || "TD-3";
    loc.textContent = `EDITING ${pat.slot_id} · Group ${pat.group + 1} · Section ${sec} · Pattern ${num}`;

    const hwSig = (this.app.state.hwSignatures || {})[pat.slot_id];
    const isSynced = Boolean(hwSig && pat.signature && hwSig === pat.signature);
    const isUnknown = !hwSig;

    bar.classList.toggle("dirty", !isSynced && !isUnknown);
    pill.className = "sync-pill " + (isSynced ? "synced" : isUnknown ? "unknown" : "dirty");
    pill.textContent = isSynced
      ? `● SYNCED WITH ${dev}`
      : isUnknown
        ? `○ LOCAL DRAFT (CLICK READ/WRITE TO SYNC ${dev})`
        : `● EDITED LOCALLY — NOT WRITTEN TO ${dev} YET`;

    if (writeBtn) writeBtn.textContent = `↑ WRITE ${pat.slot_id} TO ${dev}`;
    if (autoBtn) {
      autoBtn.classList.toggle("active", Boolean(this.app.state.autoWriteHw));
      autoBtn.textContent = this.app.state.autoWriteHw ? "AUTO-WRITE: ON" : "AUTO-WRITE: OFF";
    }
  }

  setPlayingStep(stepIdx) {
    this.playingStep = stepIdx;
    const cols = this.container.querySelectorAll(".step-col");
    cols.forEach((el, idx) => {
      el.classList.toggle("playing-step", idx === stepIdx);
    });
    this.drawPianoRoll();
  }

  setOriginalForCompare(pat) {
    this.originalSnapshot = JSON.parse(JSON.stringify(pat));
    this.compareActive = false;
  }

  toggleABCompare() {
    const pat = this.app.getActivePattern();
    if (!pat || !this.originalSnapshot) {
      this.app.toast("Edit or generate first to compare against original.");
      return;
    }
    if (!this.compareActive) {
      this._workingBeforeCompare = JSON.parse(JSON.stringify(pat));
      this.compareActive = true;
      this.app.commitPatternEdit(this.originalSnapshot, { skipHistory: true, keepCompare: true });
      this.app.toast("A/B Compare: ORIGINAL");
    } else {
      this.compareActive = false;
      if (this._workingBeforeCompare) {
        this.app.commitPatternEdit(this._workingBeforeCompare, { skipHistory: true, keepCompare: true });
      }
      this.app.toast("A/B Compare: WORKING EDIT");
    }
  }

  _buildSkeleton() {
    const genres = this.app.state.genres || [];
    const scales = this.app.state.scales || [];

    this.container.innerHTML = `
      <div class="seq-layout">
        <div class="seq-main">
          <!-- 0. Unmistakable Active Slot & Hardware Write/Sync Status Bar -->
          <div class="sync-bar" id="seq-sync-bar">
            <div class="row" style="gap:10px">
              <strong id="sync-slot-location" style="font-family:var(--font-mono);font-size:12px">EDITING 1A1</strong>
              <span class="sync-pill unknown" id="sync-status-pill">○ LOCAL DRAFT</span>
            </div>
            <div class="row" style="gap:6px">
              <button class="btn-mini" id="btn-read-slot-now" title="Read this slot directly from your TD-3 hardware">↓ READ SLOT</button>
              <button class="btn-mini btn-acid" id="btn-write-slot-now" title="Write this slot immediately to your TD-3 flash memory">↑ WRITE TO TD-3</button>
              <button class="btn-mini" id="btn-auto-write-hw" title="When ON, every edit automatically writes this slot to your TD-3">AUTO-WRITE: OFF</button>
            </div>
          </div>

          <!-- 1. Slot & Pattern Control Header -->
          <div class="panel row-between" id="seq-header-panel">
            <div class="row">
              <span class="slot-badge" id="seq-slot-badge">1A1</span>
              <div class="quick-slot-strip" id="seq-group-strip">
                ${[0, 1, 2, 3].map((g) => `<button class="qs-btn" data-g="${g}">G${g + 1}</button>`).join("")}
              </div>
              <div class="quick-slot-strip" id="seq-sec-strip">
                <button class="qs-btn" data-sec="A">A</button>
                <button class="qs-btn" data-sec="B">B</button>
              </div>
              <div class="quick-slot-strip" id="seq-num-strip">
                ${[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `<button class="qs-btn" data-num="${n}">${n}</button>`).join("")}
              </div>
              <input type="text" class="pattern-name-input" id="seq-pat-name" placeholder="Pattern name..." />
            </div>

            <div class="row">
              <label class="row" style="gap:4px;font-family:var(--font-mono);font-size:11px;color:var(--text-dim)">
                LEN
                <select id="seq-len-select" style="width:52px;font-family:var(--font-mono)">
                  ${Array.from({ length: 16 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("")}
                </select>
              </label>
              <button class="btn-mini" id="btn-triplet" title="Toggle 303 Triplet Mode">TRIPLET</button>
              <button class="btn-mini" id="btn-ab-compare" title="Toggle Original vs Working Edit (A)">A/B</button>
              <button class="btn-mini" id="btn-undo" title="Undo (Ctrl+Z)">↶</button>
              <button class="btn-mini" id="btn-redo" title="Redo (Ctrl+Y)">↷</button>
              <div class="quick-slot-strip" title="Scratchpad Stash: Click to recall, Shift+Click to stash current pattern">
                ${[0, 1, 2, 3].map((i) => `<button class="qs-btn" data-stash="${i}">S${i + 1}</button>`).join("")}
              </div>
              <button class="btn-mini btn-acid" id="btn-push-slot" title="Write this pattern to TD-3 hardware">PUSH SLOT</button>
              <button class="btn-mini btn-cyan" id="btn-hw-scratch" title="Push to safe scratch slot 4B8 and play on TD-3 internal sequencer">HW 4B8</button>
              <select id="seq-export-select" style="font-family:var(--font-mono);font-size:11px;padding:3px 6px">
                <option value="">EXPORT ▾</option>
                <option value="seq">SynthTribe .seq</option>
                <option value="syx">Raw SysEx .syx</option>
                <option value="mid">Standard MIDI .mid</option>
              </select>
              <button class="btn-mini" id="btn-toggle-side" title="Toggle TD-3-MO CC74 & Analog Patch Drawer">MO / PATCH ▸</button>
            </div>
          </div>

          <!-- 2. Acid Sequence Generator Bar (Progressive Disclosure) -->
          <div class="panel gen-bar">
            <div class="row-between">
              <div class="row">
                <span class="gen-label">ACID GEN</span>
                <select id="gen-genre" style="min-width:170px">
                  ${genres.map((g) => `<option value="${g.key}">${g.name} (${g.era})</option>`).join("")}
                </select>
                <select id="gen-root" style="width:58px;font-family:var(--font-mono)">
                  ${NOTE_NAMES.map((n) => `<option value="${n}">${n}</option>`).join("")}
                </select>
                <select id="gen-scale" style="min-width:155px">
                  ${scales.map((s) => `<option value="${s.key}">${s.name}</option>`).join("")}
                </select>
                <label class="row" style="gap:5px;font-family:var(--font-mono);font-size:11px;color:var(--text-dim)">
                  CHAOS
                  <input type="range" id="gen-chaos" min="0" max="100" value="35" style="width:74px;accent-color:var(--acid)" />
                  <span id="gen-chaos-val" style="width:28px;color:var(--acid)">35%</span>
                </label>
              </div>
              <div class="row">
                <button class="btn-mini" id="btn-gen-tune">TUNE ▾</button>
                <button class="btn-acid" id="btn-generate" title="Generate new acid line (G) — locked steps are preserved">⚡ GENERATE</button>
                <button class="btn-mini btn-cyan" id="btn-generate-arc" title="Generate a cohesive 8-variation performance arc (Intro -> Climax) across this section">⚡ FILL 8× ARC</button>
              </div>
            </div>
            <div id="gen-genre-desc" style="font-size:11.5px;color:var(--text-dim)"></div>
            <div class="gen-tune-grid hidden" id="gen-tune-panel">
              <div class="tune-ctrl">
                <label><span>DENSITY</span><span id="tv-density">AUTO</span></label>
                <input type="range" id="tr-density" min="15" max="100" value="65" />
              </div>
              <div class="tune-ctrl">
                <label><span>ACCENTS</span><span id="tv-accent">AUTO</span></label>
                <input type="range" id="tr-accent" min="0" max="85" value="34" />
              </div>
              <div class="tune-ctrl">
                <label><span>SLIDES</span><span id="tv-slide">AUTO</span></label>
                <input type="range" id="tr-slide" min="0" max="80" value="35" />
              </div>
              <div class="tune-ctrl">
                <label><span>OCTAVE JUMP</span><span id="tv-oct">AUTO</span></label>
                <input type="range" id="tr-oct" min="0" max="85" value="35" />
              </div>
              <div class="tune-ctrl">
                <label><span>ROOT ANCHOR</span><span id="tv-root">AUTO</span></label>
                <input type="range" id="tr-root" min="15" max="90" value="50" />
              </div>
              <div class="tune-ctrl">
                <label><span>EUCLIDEAN HITS</span><span id="tv-euclid">OFF</span></label>
                <input type="range" id="tr-euclid" min="0" max="16" value="0" />
              </div>
              <div class="tune-ctrl" style="justify-content:flex-end">
                <button class="btn-mini" id="btn-tune-reset">RESET TO GENRE</button>
              </div>
            </div>
          </div>

          <!-- 3. Tactile Piano Roll + 16-Step Matrix -->
          <div class="panel matrix-panel">
            <div class="row-between" style="font-family:var(--font-mono);font-size:10.5px;color:var(--text-dim)">
              <span>PIANO ROLL · Drag to paint notes · Right-click for Rest · <span style="color:var(--acid)">■ ACCENT</span> · <span style="color:var(--slide)">━ SLIDE</span></span>
              <span id="seq-hover-readout">C1 – C4 (37 semitones · TD-3 hardware range)</span>
            </div>
            <div class="piano-roll-wrap">
              <div class="piano-keys-col"><canvas id="piano-keys-canvas" style="width:100%;height:100%;display:block"></canvas></div>
              <div class="piano-canvas-wrap"><canvas id="piano-canvas"></canvas></div>
            </div>
            <div class="step-controls-grid" id="step-controls-grid"></div>
          </div>

          <!-- 4. Pattern Transforms, Lane Rotation & Live Chain Bar -->
          <div class="panel" style="display:flex;flex-direction:column;gap:8px">
            <div class="row-between">
              <div class="row">
                <span class="gen-label">TRANSFORM</span>
                <button class="btn-mini" data-tx="shift" data-delta="-1" title="Shift the pattern one step left (←)">◀ SHIFT</button>
                <button class="btn-mini" data-tx="shift" data-delta="1" title="Shift the pattern one step right (→)">SHIFT ▶</button>
                <button class="btn-mini" data-tx="transpose" data-semi="-12">OCT -</button>
                <button class="btn-mini" data-tx="transpose" data-semi="12">OCT +</button>
                <button class="btn-mini" data-tx="transpose" data-semi="-1" title="Transpose Down (↓)">-1</button>
                <button class="btn-mini" data-tx="transpose" data-semi="1" title="Transpose Up (↑)">+1</button>
                <button class="btn-mini" data-tx="reverse">REV</button>
                <button class="btn-mini" data-tx="invert">INV</button>
                <button class="btn-mini" data-tx="quantize">QUANT</button>
                <button class="btn-mini" data-tx="polyrhythm" title="Unroll 5-step pitch motif across 4-step rhythm">POLY 5/4</button>
                <button class="btn-mini btn-acid" data-tx="mutate">MUTATE 25%</button>
              </div>
              <div class="row">
                <select id="tx-lane-select" style="font-family:var(--font-mono);font-size:11px;padding:3px 5px">
                  <option value="pitch">PITCH LANE</option>
                  <option value="gate">GATE LANE</option>
                  <option value="accent">ACCENT LANE</option>
                  <option value="slide">SLIDE LANE</option>
                  <option value="octave">OCTAVE LANE</option>
                </select>
                <button class="btn-mini" id="btn-rot-lane-l" title="Rotate selected lane left">◀ ROT</button>
                <button class="btn-mini" id="btn-rot-lane-r" title="Rotate selected lane right">ROT ▶</button>
                <button class="btn-mini" id="btn-rnd-lane" title="Randomize only selected lane">RND</button>
                <button class="btn-mini danger" id="btn-clear-pat">CLEAR</button>
              </div>
            </div>

            <div class="row-between" style="border-top:1px solid var(--border);padding-top:7px">
              <div class="chain-strip" id="live-chain-strip"></div>
              <div class="row">
                <button class="btn-mini" id="btn-chain-add">+ ADD SLOT</button>
                <button class="btn-mini" id="btn-chain-add-sec">+ SECTION (8)</button>
                <button class="btn-mini" id="btn-chain-clear">CLEAR CHAIN</button>
              </div>
            </div>
          </div>
        </div>

        <!-- Collapsible Right-Hand Drawer: TD-3-MO CC 74 / LFO + Analog Patch Recall -->
        <aside class="seq-side" id="seq-side-drawer"></aside>
      </div>
    `;

    this._bindStaticEvents();
    this._bindPianoRollEvents();
    window.addEventListener("resize", () => this.drawPianoRoll());
  }

  _bindStaticEvents() {
    const q = (sel) => this.container.querySelector(sel);

    // Group / Section / Pattern quick selectors
    q("#seq-group-strip").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-g]");
      if (!btn) return;
      const g = Number(btn.dataset.g);
      const cur = this.app.getActivePattern();
      const sec = cur.pattern < 8 ? "A" : "B";
      const num = (cur.pattern % 8) + 1;
      this.app.selectActiveSlot(`${g + 1}${sec}${num}`);
    });
    q("#seq-sec-strip").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-sec]");
      if (!btn) return;
      const cur = this.app.getActivePattern();
      const num = (cur.pattern % 8) + 1;
      this.app.selectActiveSlot(`${cur.group + 1}${btn.dataset.sec}${num}`);
    });
    q("#seq-num-strip").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-num]");
      if (!btn) return;
      const cur = this.app.getActivePattern();
      const sec = cur.pattern < 8 ? "A" : "B";
      this.app.selectActiveSlot(`${cur.group + 1}${sec}${btn.dataset.num}`);
    });

    // Pattern name, length, triplet
    q("#seq-pat-name").addEventListener("change", (e) => {
      const p = JSON.parse(JSON.stringify(this.app.getActivePattern()));
      p.name = e.target.value;
      this.app.commitPatternEdit(p);
    });
    q("#seq-len-select").addEventListener("change", (e) => {
      const p = JSON.parse(JSON.stringify(this.app.getActivePattern()));
      p.length = Number(e.target.value);
      this.app.commitPatternEdit(p);
    });
    q("#btn-triplet").addEventListener("click", () => {
      const p = JSON.parse(JSON.stringify(this.app.getActivePattern()));
      p.triplet = !p.triplet;
      this.app.commitPatternEdit(p);
    });

    q("#btn-ab-compare").addEventListener("click", () => this.toggleABCompare());
    q("#btn-undo").addEventListener("click", () => this.app.undo());
    q("#btn-redo").addEventListener("click", () => this.app.redo());

    // Scratchpad stash buttons
    this.container.querySelectorAll("[data-stash]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        const idx = Number(btn.dataset.stash);
        if (e.shiftKey || !this.scratchpads[idx]) {
          this.scratchpads[idx] = JSON.parse(JSON.stringify(this.app.getActivePattern()));
          btn.classList.add("has-data");
          this.app.toast(`Stashed current pattern to S${idx + 1} (Click to recall, Shift+Click to overwrite)`);
        } else {
          const cur = this.app.getActivePattern();
          const recalled = JSON.parse(JSON.stringify(this.scratchpads[idx]));
          recalled.group = cur.group;
          recalled.pattern = cur.pattern;
          recalled.slot_id = cur.slot_id;
          this.app.commitPatternEdit(recalled);
          this.app.toast(`Recalled scratchpad S${idx + 1}`);
        }
      });
    });

    q("#btn-read-slot-now").addEventListener("click", () => {
      this.app.pullSingleSlotFromHardware(this.app.state.activeSlot);
    });
    q("#btn-write-slot-now").addEventListener("click", () => {
      this.app.writeSingleSlotToHardware(this.app.state.activeSlot);
    });
    q("#btn-auto-write-hw").addEventListener("click", () => {
      this.app.state.autoWriteHw = !this.app.state.autoWriteHw;
      this.updateSyncBar(this.app.getActivePattern());
      this.app.toast(
        this.app.state.autoWriteHw
          ? "AUTO-WRITE ON: Every step edit will automatically sync to your TD-3 slot."
          : "AUTO-WRITE OFF: Edits stay local until you click WRITE TO TD-3."
      );
    });

    q("#btn-push-slot").addEventListener("click", () => {
      this.app.writeSingleSlotToHardware(this.app.state.activeSlot);
    });

    q("#btn-hw-scratch").addEventListener("click", async () => {
      await this.app.flushEdits();
      const res = await this.app.api("/api/hardware/audition-scratch", {
        method: "POST",
        body: JSON.stringify({ slot_id: this.app.state.activeSlot, scratch_slot: "4B8", start_clock: true }),
      });
      if (res) {
        this.app.state.status = res.status;
        this.app.syncTopbar();
        this.app.toast(res.message);
      }
    });

    q("#seq-export-select").addEventListener("change", (e) => {
      const fmt = e.target.value;
      if (!fmt) return;
      e.target.value = "";
      this.app.downloadExport("slot", { slotId: this.app.state.activeSlot, fmt });
    });

    q("#btn-toggle-side").addEventListener("click", () => {
      this.sideOpen = !this.sideOpen;
      q("#seq-side-drawer").classList.toggle("collapsed", !this.sideOpen);
      q("#btn-toggle-side").textContent = this.sideOpen ? "MO / PATCH ▸" : "◂ MO / PATCH";
      setTimeout(() => this.drawPianoRoll(), 30);
    });

    // Generator controls
    q("#gen-genre").addEventListener("change", (e) => {
      const key = e.target.value;
      this.genState.genre = key;
      const g = (this.app.state.genres || []).find((x) => x.key === key);
      if (g) {
        this.genState.root_note = g.default_root;
        this.genState.scale = g.default_scale;
        this.genState.density = null;
        this.genState.accent_density = null;
        this.genState.slide_density = null;
        this.genState.octave_jump = null;
        this.genState.root_anchor = null;
        q("#gen-root").value = g.default_root;
        q("#gen-scale").value = g.default_scale;
      }
      this._syncGeneratorUI();
    });
    q("#gen-root").addEventListener("change", (e) => (this.genState.root_note = e.target.value));
    q("#gen-scale").addEventListener("change", (e) => (this.genState.scale = e.target.value));
    q("#gen-chaos").addEventListener("input", (e) => {
      this.genState.chaos = Number(e.target.value);
      q("#gen-chaos-val").textContent = `${this.genState.chaos}%`;
    });
    q("#btn-gen-tune").addEventListener("click", () => {
      this.tuneOpen = !this.tuneOpen;
      q("#gen-tune-panel").classList.toggle("hidden", !this.tuneOpen);
      q("#btn-gen-tune").textContent = this.tuneOpen ? "TUNE ▴" : "TUNE ▾";
    });

    const tuneMap = [
      ["#tr-density", "#tv-density", "density", 100],
      ["#tr-accent", "#tv-accent", "accent_density", 100],
      ["#tr-slide", "#tv-slide", "slide_density", 100],
      ["#tr-oct", "#tv-oct", "octave_jump", 100],
      ["#tr-root", "#tv-root", "root_anchor", 100],
    ];
    for (const [inp, lbl, prop, div] of tuneMap) {
      q(inp).addEventListener("input", (e) => {
        const v = Number(e.target.value);
        this.genState[prop] = v / div;
        q(lbl).textContent = `${v}%`;
      });
    }
    q("#tr-euclid").addEventListener("input", (e) => {
      const v = Number(e.target.value);
      this.genState.euclidean_hits = v;
      q("#tv-euclid").textContent = v > 0 ? `${v} HITS` : "OFF";
    });
    q("#btn-tune-reset").addEventListener("click", () => {
      this.genState.density = null;
      this.genState.accent_density = null;
      this.genState.slide_density = null;
      this.genState.octave_jump = null;
      this.genState.root_anchor = null;
      this.genState.euclidean_hits = 0;
      this._syncGeneratorUI();
    });

    q("#btn-generate").addEventListener("click", () => this.runGenerate());
    q("#btn-generate-arc").addEventListener("click", () => this.runGenerateArc());

    // Transform buttons
    this.container.querySelectorAll("[data-tx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const op = btn.dataset.tx;
        this.runTransform({
          op,
          delta: Number(btn.dataset.delta || 0),
          semitones: Number(btn.dataset.semi || 0),
          root_note: this.genState.root_note,
          scale: this.genState.scale,
          amount: 0.25,
          pitch_cycle: 5,
          rhythm_cycle: 4,
        });
      });
    });

    q("#btn-rot-lane-l").addEventListener("click", () => {
      const lane = q("#tx-lane-select").value;
      if (lane === "octave") return this.app.toast("Use Pitch, Gate, Accent, or Slide for rotation.");
      this.runTransform({ op: "rotate_lane", lane, delta: -1 });
    });
    q("#btn-rot-lane-r").addEventListener("click", () => {
      const lane = q("#tx-lane-select").value;
      if (lane === "octave") return this.app.toast("Use Pitch, Gate, Accent, or Slide for rotation.");
      this.runTransform({ op: "rotate_lane", lane, delta: 1 });
    });
    q("#btn-rnd-lane").addEventListener("click", () => {
      const lane = q("#tx-lane-select").value;
      this.runTransform({
        op: "randomize_lane",
        lane,
        root_note: this.genState.root_note,
        scale: this.genState.scale,
      });
    });
    q("#btn-clear-pat").addEventListener("click", () => {
      const cur = this.app.getActivePattern();
      const cleared = JSON.parse(JSON.stringify(cur));
      cleared.steps = cleared.steps.map((s) => (s.locked ? s : { pitch: 24, gate: "rest", accent: false, slide: false, locked: false }));
      this.app.commitPatternEdit(cleared);
    });

    // Live Pattern Chain controls
    q("#btn-chain-add").addEventListener("click", () => {
      this.app.addToChain([this.app.state.activeSlot]);
    });
    q("#btn-chain-add-sec").addEventListener("click", () => {
      const cur = this.app.getActivePattern();
      const sec = cur.pattern < 8 ? "A" : "B";
      const ids = Array.from({ length: 8 }, (_, i) => `${cur.group + 1}${sec}${i + 1}`);
      this.app.addToChain(ids);
    });
    q("#btn-chain-clear").addEventListener("click", () => {
      this.app.setChain([]);
    });
  }

  async runGenerate() {
    await this.app.flushEdits();
    const body = {
      slot_id: this.app.state.activeSlot,
      genre: this.genState.genre,
      root_note: this.genState.root_note,
      scale: this.genState.scale,
      chaos: this.genState.chaos / 100,
      density: this.genState.density,
      accent_density: this.genState.accent_density,
      slide_density: this.genState.slide_density,
      octave_jump: this.genState.octave_jump,
      root_anchor: this.genState.root_anchor,
      euclidean_hits: this.genState.euclidean_hits > 0 ? this.genState.euclidean_hits : null,
      preserve_locked: true,
      commit: true,
    };
    const res = await this.app.api("/api/generate", { method: "POST", body: JSON.stringify(body) });
    if (res && res.pattern) {
      this.app.pushUndoSnapshot();
      this.app.state.bank.patterns[res.pattern.slot_id] = res.pattern;
      this.app.state.diffVsLatest = res.diff_vs_latest;
      this.app.audio.updatePatch(res.pattern.patch);
      this.app.renderAll();
      this.app.scheduleAutoWrite(res.pattern.slot_id);
      this.app.toast(`Generated ${res.pattern.name} (${res.pattern.length} steps${res.pattern.triplet ? " · Triplet" : ""})`);
    }
  }

  async runGenerateArc() {
    const cur = this.app.getActivePattern();
    const sec = cur.pattern < 8 ? "A" : "B";
    const ids = Array.from({ length: 8 }, (_, i) => `${cur.group + 1}${sec}${i + 1}`);
    const used = ids.filter((sid) => !this.app.state.bank.patterns[sid].empty);
    if (used.length) {
      const ok = await this.app.confirmModal(
        "FILL 8× ARC",
        `This replaces the 8 patterns of Group ${cur.group + 1} Section ${sec} (${ids[0]}-${ids[7]}), ${used.length} of them already in use.\n\nOnly the app changes, not the TD-3.`,
        "⚡ REPLACE 8 PATTERNS"
      );
      if (!ok) return;
    }
    await this.app.flushEdits();
    const undo = this.app.rememberSlots(ids);
    const body = {
      group: cur.group,
      section: sec,
      genre: this.genState.genre,
      root_note: this.genState.root_note,
      scale: this.genState.scale,
      chaos: this.genState.chaos / 100,
    };
    const res = await this.app.api("/api/generate-arc", { method: "POST", body: JSON.stringify(body) });
    if (res && res.bank) {
      this.app.state.bank = res.bank;
      this.app.state.diffVsLatest = res.diff_vs_latest;
      this.app.audio.updatePatch(this.app.getActivePattern().patch);
      this.app.renderAll();
      this.app.toast(`Generated 8-variation performance arc across Group ${cur.group + 1} Section ${sec} (Intro → Climax)`, false, undo);
    }
  }

  async runTransform(params) {
    await this.app.flushEdits();
    const res = await this.app.api("/api/transform", {
      method: "POST",
      body: JSON.stringify({ slot_id: this.app.state.activeSlot, ...params }),
    });
    if (res && res.pattern) {
      this.app.pushUndoSnapshot();
      this.app.state.bank.patterns[res.pattern.slot_id] = res.pattern;
      this.app.state.diffVsLatest = res.diff_vs_latest;
      this.app.renderAll();
      this.app.scheduleAutoWrite(res.pattern.slot_id);
    }
  }

  _syncHeader(pat) {
    const q = (sel) => this.container.querySelector(sel);
    q("#seq-slot-badge").textContent = pat.slot_id;
    q("#seq-pat-name").value = pat.name || "";
    q("#seq-len-select").value = String(pat.length);
    q("#btn-triplet").classList.toggle("active", Boolean(pat.triplet));
    q("#btn-ab-compare").classList.toggle("active", this.compareActive);

    const sec = pat.pattern < 8 ? "A" : "B";
    const num = (pat.pattern % 8) + 1;
    this.container.querySelectorAll("#seq-group-strip .qs-btn").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.g) === pat.group);
    });
    this.container.querySelectorAll("#seq-sec-strip .qs-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.sec === sec);
    });
    this.container.querySelectorAll("#seq-num-strip .qs-btn").forEach((b) => {
      const n = Number(b.dataset.num);
      const sid = `${pat.group + 1}${sec}${n}`;
      const p = this.app.state.bank.patterns[sid];
      b.classList.toggle("active", n === num);
      b.classList.toggle("has-data", Boolean(p && !p.empty));
    });
  }

  _syncGeneratorUI() {
    const q = (sel) => this.container.querySelector(sel);
    const g = (this.app.state.genres || []).find((x) => x.key === this.genState.genre);
    if (!g) return;
    q("#gen-genre").value = g.key;
    q("#gen-root").value = this.genState.root_note;
    q("#gen-scale").value = this.genState.scale;
    q("#gen-genre-desc").textContent = `${g.description} · Suggested tempo: ${g.bpm} BPM`;

    const setT = (inp, lbl, cur, def) => {
      const pct = Math.round((cur !== null ? cur : def) * 100);
      q(inp).value = String(pct);
      q(lbl).textContent = cur !== null ? `${pct}%` : `AUTO (${pct}%)`;
    };
    setT("#tr-density", "#tv-density", this.genState.density, g.density);
    setT("#tr-accent", "#tv-accent", this.genState.accent_density, g.accent_density);
    setT("#tr-slide", "#tv-slide", this.genState.slide_density, g.slide_density);
    setT("#tr-oct", "#tv-oct", this.genState.octave_jump, g.octave_jump);
    setT("#tr-root", "#tv-root", this.genState.root_anchor, g.root_anchor);
    q("#tr-euclid").value = String(this.genState.euclidean_hits);
    q("#tv-euclid").textContent = this.genState.euclidean_hits > 0 ? `${this.genState.euclidean_hits} HITS` : "OFF";
  }

  _renderStepControls(pat) {
    const grid = this.container.querySelector("#step-controls-grid");
    const len = pat.length || 16;

    let html = `<div class="lane-title" style="display:flex;flex-direction:column;gap:8px;justify-content:center">
      <span>STEP</span><span>NOTE</span><span>GATE</span><span>A / S</span>
    </div>`;

    for (let i = 0; i < 16; i++) {
      const st = pat.steps[i];
      const inactive = i >= len ? "inactive-len" : "";
      const beat = i % 4 === 0 ? "beat-start" : "";
      const playing = i === this.playingStep ? "playing-step" : "";
      const noteText = st.gate === "rest" ? "—" : st.gate === "tie" ? "TIE" : pitchToName(st.pitch);
      const gateText = st.gate === "note" ? "NOTE" : st.gate === "tie" ? "TIE" : "REST";

      html += `
        <div class="step-col ${beat} ${inactive} ${playing}" data-step="${i}">
          <div class="step-num-row">
            <span>${i + 1}</span>
            <button class="lock-btn ${st.locked ? "on" : ""}" data-act="lock" title="Lock step against Generator/Mutator">${st.locked ? "🔒" : "○"}</button>
          </div>
          <div class="pitch-pill ${st.gate === "rest" ? "rest" : ""}" data-act="pitch" title="Click to audition · Drag vertically or scroll to change pitch">${noteText}</div>
          <button class="gate-btn ${st.gate}" data-act="gate" title="Cycle NOTE → TIE → REST">${gateText}</button>
          <div class="led-row">
            <button class="led-btn ${st.accent ? "acc-on" : ""}" data-act="accent" title="Toggle Accent">A</button>
            <button class="led-btn ${st.slide ? "sld-on" : ""}" data-act="slide" title="Toggle Slide">S</button>
          </div>
        </div>
      `;
    }
    grid.innerHTML = html;

    // Bind step actions
    grid.querySelectorAll(".step-col").forEach((col) => {
      const idx = Number(col.dataset.step);

      col.addEventListener("click", (e) => {
        const actEl = e.target.closest("[data-act]");
        if (!actEl) return;
        const act = actEl.dataset.act;
        const p = JSON.parse(JSON.stringify(this.app.getActivePattern()));
        const st = p.steps[idx];

        if (act === "gate") {
          const cycle = { note: "tie", tie: "rest", rest: "note" };
          st.gate = cycle[st.gate] || "note";
          if (st.gate === "tie" && idx === 0) st.gate = "rest";
          if (st.gate === "rest") {
            st.accent = false;
            st.slide = false;
          }
          this.app.commitPatternEdit(p);
        } else if (act === "accent") {
          if (st.gate === "rest") st.gate = "note";
          st.accent = !st.accent;
          this.app.commitPatternEdit(p);
        } else if (act === "slide") {
          if (st.gate === "rest") st.gate = "note";
          st.slide = !st.slide;
          this.app.commitPatternEdit(p);
        } else if (act === "lock") {
          st.locked = !st.locked;
          this.app.commitPatternEdit(p);
        } else if (act === "pitch") {
          if (st.gate !== "rest") this.app.previewSingleNote(st.pitch, st.accent);
        }
      });

      // Scroll wheel pitch adjustment on pitch pill
      const pill = col.querySelector("[data-act='pitch']");
      pill.addEventListener("wheel", (e) => {
        e.preventDefault();
        const p = JSON.parse(JSON.stringify(this.app.getActivePattern()));
        const st = p.steps[idx];
        const delta = e.deltaY < 0 ? 1 : -1;
        if (st.gate === "rest") st.gate = "note";
        st.pitch = Math.max(MIN_PITCH, Math.min(MAX_PITCH, st.pitch + delta));
        this.app.commitPatternEdit(p);
        this.app.previewSingleNote(st.pitch, st.accent);
      }, { passive: false });
    });
  }

  _renderChainBar() {
    const strip = this.container.querySelector("#live-chain-strip");
    const chain = this.app.state.chain || [];
    const activeIdx = this.app.state.activeChainIndex;
    if (chain.length === 0) {
      strip.innerHTML = `<span class="gen-label">LIVE CHAIN</span><span style="font-size:11px;color:var(--text-muted)">Empty — playing active slot in loop. Add slots to queue an arrangement.</span>`;
      return;
    }
    strip.innerHTML =
      `<span class="gen-label">LIVE CHAIN (${chain.length})</span>` +
      chain
        .map(
          (sid, idx) =>
            `<span class="chain-chip ${idx === activeIdx ? "active" : ""}">
              ${sid}
              <button data-rm-chain="${idx}" title="Remove">×</button>
            </span>`
        )
        .join("");
    strip.querySelectorAll("[data-rm-chain]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.rmChain);
        const next = chain.filter((_, i) => i !== idx);
        this.app.setChain(next);
      });
    });
  }

  // ---------------- Interactive Piano Roll Canvas ----------------

  _bindPianoRollEvents() {
    const canvas = this.container.querySelector("#piano-canvas");
    const applyPointer = (e, isFirst) => {
      const rect = canvas.getBoundingClientRect();
      const x = Math.max(0, Math.min(rect.width - 1, e.clientX - rect.left));
      const y = Math.max(0, Math.min(rect.height - 1, e.clientY - rect.top));
      const pat = this.app.getActivePattern();
      if (!pat) return;
      const stepIdx = Math.floor((x / rect.width) * 16);
      const totalNotes = MAX_PITCH - MIN_PITCH + 1;
      const rowFromTop = Math.floor((y / rect.height) * totalNotes);
      const pitch = Math.max(MIN_PITCH, Math.min(MAX_PITCH, MAX_PITCH - rowFromTop));

      const readout = this.container.querySelector("#seq-hover-readout");
      if (readout) readout.textContent = `Step ${stepIdx + 1} · ${pitchToName(pitch)}`;

      if (!this.painting) return;
      if (!isFirst && stepIdx === this.lastPaintedStep && pat.steps[stepIdx].pitch === pitch && pat.steps[stepIdx].gate === this.paintMode) {
        return;
      }
      this.lastPaintedStep = stepIdx;

      const next = JSON.parse(JSON.stringify(pat));
      const st = next.steps[stepIdx];
      if (this.paintMode === "rest") {
        st.gate = "rest";
        st.accent = false;
        st.slide = false;
      } else {
        st.gate = "note";
        st.pitch = pitch;
      }
      this.app.commitPatternEdit(next, { skipHistory: !isFirst });
      if (this.paintMode === "note") {
        this.app.previewSingleNote(pitch, st.accent);
      }
    };

    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    canvas.addEventListener("pointerdown", (e) => {
      canvas.setPointerCapture(e.pointerId);
      this.painting = true;
      this.paintMode = e.button === 2 ? "rest" : "note";
      this.lastPaintedStep = -1;
      applyPointer(e, true);
    });
    canvas.addEventListener("pointermove", (e) => applyPointer(e, false));
    canvas.addEventListener("pointerup", () => {
      this.painting = false;
      this.lastPaintedStep = -1;
    });
  }

  drawPianoRoll() {
    const canvas = this.container.querySelector("#piano-canvas");
    const keysCanvas = this.container.querySelector("#piano-keys-canvas");
    if (!canvas || !keysCanvas) return;

    const pat = this.app.getActivePattern();
    if (!pat) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;

    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const ctx = canvas.getContext("2d");
    ctx.scale(dpr, dpr);

    const kRect = keysCanvas.getBoundingClientRect();
    keysCanvas.width = Math.round(kRect.width * dpr);
    keysCanvas.height = Math.round(kRect.height * dpr);
    const kctx = keysCanvas.getContext("2d");
    kctx.scale(dpr, dpr);

    const W = rect.width;
    const H = rect.height;
    const totalNotes = MAX_PITCH - MIN_PITCH + 1; // 37 rows
    const rowH = H / totalNotes;
    const colW = W / 16;

    // 1. Background pitch rows + left keyboard strip
    for (let p = MAX_PITCH; p >= MIN_PITCH; p--) {
      const row = MAX_PITCH - p;
      const y = row * rowH;
      const black = isBlackKey(p);
      const isC = p % 12 === 0;

      ctx.fillStyle = black ? "#0e0e11" : "#131317";
      ctx.fillRect(0, y, W, rowH);
      if (isC) {
        ctx.strokeStyle = "#2b2b34";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, y + rowH);
        ctx.lineTo(W, y + rowH);
        ctx.stroke();
      }

      // Keyboard key
      kctx.fillStyle = black ? "#141418" : "#222229";
      kctx.fillRect(0, y, kRect.width, rowH - 0.5);
      if (isC) {
        kctx.fillStyle = "#FFE600";
        kctx.font = "bold 9px monospace";
        kctx.fillText(pitchToName(p), 5, y + rowH * 0.8);
      }
    }

    // 2. Vertical step grid + inactive length shade + active playhead glow
    for (let i = 0; i < 16; i++) {
      const x = i * colW;
      if (i >= pat.length) {
        ctx.fillStyle = "rgba(0, 0, 0, 0.52)";
        ctx.fillRect(x, 0, colW, H);
      }
      if (i === this.playingStep) {
        ctx.fillStyle = "rgba(255, 230, 0, 0.14)";
        ctx.fillRect(x, 0, colW, H);
      }
      ctx.strokeStyle = i % 4 === 0 ? "#2e2e38" : "#1c1c22";
      ctx.lineWidth = i % 4 === 0 ? 1.2 : 0.8;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
      ctx.stroke();
    }

    const yCenter = (p) => (MAX_PITCH - p + 0.5) * rowH;

    // 3. Electric Cyan Slide Arcs
    ctx.strokeStyle = "#00E5FF";
    ctx.lineWidth = 2.2;
    for (let i = 0; i < pat.length; i++) {
      const st = pat.steps[i];
      if (st.gate === "rest" || !st.slide) continue;
      const nxtIdx = (i + 1) % pat.length;
      const nxt = pat.steps[nxtIdx];
      if (nxt.gate === "rest") continue;
      if (nxtIdx > i) {
        const x1 = (i + 0.72) * colW;
        const y1 = yCenter(st.pitch);
        const x2 = (nxtIdx + 0.28) * colW;
        const y2 = yCenter(nxt.pitch);
        const cx = (x1 + x2) / 2;
        const cy = Math.min(y1, y2) - 8;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.quadraticCurveTo(cx, cy, x2, y2);
        ctx.stroke();
      }
    }

    // 4. Note / Tie blocks
    for (let i = 0; i < pat.length; i++) {
      const st = pat.steps[i];
      if (st.gate === "rest") continue;
      const x = i * colW + 2;
      const w = Math.max(4, colW - 4);
      const y = (MAX_PITCH - st.pitch) * rowH;
      const h = Math.max(5, rowH + 2);

      if (st.gate === "tie") {
        ctx.fillStyle = "rgba(220, 220, 232, 0.32)";
        ctx.fillRect(x - 2, y + 1, w + 2, h - 2);
      } else {
        ctx.fillStyle = st.accent ? "#FFE600" : "#ECECF2";
        ctx.fillRect(x, y, w, h);
        if (st.slide) {
          ctx.fillStyle = "#00E5FF";
          ctx.fillRect(x + w - 4, y, 4, h);
        }
      }
    }
  }

  // ---------------- Right Drawer: TD-3-MO CC74 & Analog Patch Recall ----------------

  _renderSideDrawer(pat) {
    const drawer = this.container.querySelector("#seq-side-drawer");
    drawer.classList.toggle("collapsed", !this.sideOpen);
    const status = this.app.state.status || {};
    const isMO = status.device_model === "TD-3-MO";
    const mo = status.mo_cc74 || { value: 64, lfo_enabled: false, lfo_shape: "sine", lfo_rate_bars: 2, lfo_depth: 38, lfo_center: 64 };
    const patch = pat.patch || {};

    const coreKnobs = [
      ["cutoff", "Cutoff"],
      ["resonance", "Resonance"],
      ["env_mod", "Env Mod"],
      ["decay", "Decay"],
      ["accent", "Accent"],
      ["tuning", "Tuning"],
    ];
    const moKnobs = [
      ["overdrive", "Overdrive"],
      ["sub_osc_level", "Sub Osc"],
      ["filter_fm", "Filter FM"],
      ["soft_attack", "Soft Atk"],
      ["filter_tracking", "Flt Track"],
      ["distortion_drive", "Dist Drive"],
    ];

    drawer.innerHTML = `
      <div>
        <div class="side-section-title">
          <span>TD-3-MO FILTER (CC 74)</span>
          <span style="color:${isMO ? "var(--ok)" : "var(--text-muted)"}">${isMO ? "ACTIVE" : "TD-3-MO ONLY"}</span>
        </div>
        <div class="cc74-slider-wrap" style="opacity:${isMO ? 1 : 0.45}">
          <div class="row-between" style="font-family:var(--font-mono);font-size:11px">
            <span>CUTOFF MOD</span>
            <span id="cc74-val-label" style="color:var(--acid);font-weight:800">${mo.value}</span>
          </div>
          <input type="range" id="cc74-slider" min="0" max="127" value="${mo.value}" ${isMO ? "" : "disabled"} />
          <div class="row-between" style="margin-top:4px">
            <button class="btn-mini ${mo.lfo_enabled ? "active" : ""}" id="btn-lfo-toggle" ${isMO ? "" : "disabled"}>LFO ${mo.lfo_enabled ? "ON" : "OFF"}</button>
            <select id="lfo-shape" style="font-size:11px;padding:2px 4px" ${isMO ? "" : "disabled"}>
              ${["sine", "triangle", "saw", "square", "random"].map((s) => `<option value="${s}" ${mo.lfo_shape === s ? "selected" : ""}>${s.toUpperCase()}</option>`).join("")}
            </select>
            <select id="lfo-bars" style="font-size:11px;padding:2px 4px" ${isMO ? "" : "disabled"}>
              ${[0.25, 0.5, 1, 2, 4, 8].map((b) => `<option value="${b}" ${Number(mo.lfo_rate_bars) === b ? "selected" : ""}>${b} BAR</option>`).join("")}
            </select>
          </div>
          <div class="row-between" style="font-family:var(--font-mono);font-size:10.5px;color:var(--text-dim)">
            <span>LFO DEPTH</span>
            <input type="range" id="lfo-depth" min="0" max="64" value="${mo.lfo_depth}" style="width:140px" ${isMO ? "" : "disabled"} />
            <span>${mo.lfo_depth}</span>
          </div>
          <div class="tip-note">
            CC 74 is additive with the physical Cutoff knob on TD-3-MO. Set physical Cutoff low (~9 o'clock) for maximum sweep range.
          </div>
        </div>
      </div>

      <div>
        <div class="side-section-title">
          <span>ANALOG PATCH RECALL</span>
          <span style="color:var(--text-dim);font-size:10px">LIVE SYNTH + SHEET</span>
        </div>

        <div class="row-between" style="margin-bottom:8px">
          <div class="segmented" id="patch-wave-seg">
            <button class="seg-btn ${patch.waveform !== "square" ? "active" : ""}" data-wave="saw">SAW</button>
            <button class="seg-btn ${patch.waveform === "square" ? "active" : ""}" data-wave="square">SQR</button>
          </div>
          <button class="btn-mini ${patch.sub_osc_on ? "active" : ""}" id="btn-patch-sub">SUB OSC</button>
          <button class="btn-mini ${patch.distortion_on ? "active" : ""}" id="btn-patch-dist">DIST</button>
        </div>

        <div class="knob-grid">
          ${coreKnobs.map(([k, lbl]) => `
            <div class="knob-cell" data-knob="${k}" title="Drag up/down or scroll to adjust ${lbl}">
              ${renderKnobSVG(patch[k] ?? 50, 34, "#FFE600")}
              <span class="knob-label">${lbl}</span>
              <span class="knob-val">${patch[k] ?? 50}</span>
            </div>
          `).join("")}
        </div>

        <div class="side-section-title" style="margin-top:12px">
          <span>MODDED OUT / EXTENDED</span>
        </div>

        <div class="knob-grid">
          ${moKnobs.map(([k, lbl]) => `
            <div class="knob-cell" data-knob="${k}" title="Drag up/down or scroll to adjust ${lbl}">
              ${renderKnobSVG(patch[k] ?? 0, 32, "#00E5FF")}
              <span class="knob-label">${lbl}</span>
              <span class="knob-val">${patch[k] ?? 0}</span>
            </div>
          `).join("")}
        </div>

        <div class="cfg-grid" style="margin-top:8px">
          <div class="field">
            <label>MUFFLER</label>
            <select id="patch-muffler">
              ${["off", "soft", "hard"].map((v) => `<option value="${v}" ${patch.muffler === v ? "selected" : ""}>${v.toUpperCase()}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label>ACCENT SWEEP</label>
            <select id="patch-asweep">
              ${["normal", "high", "low"].map((v) => `<option value="${v}" ${patch.accent_sweep === v ? "selected" : ""}>${v.toUpperCase()}</option>`).join("")}
            </select>
          </div>
        </div>

        <div class="field" style="margin-top:8px">
          <label>STAGE / PATCH NOTES</label>
          <textarea id="patch-notes" rows="2" placeholder="e.g. Open cutoff at bar 16, Sub ON for drop...">${escapeHtml(patch.notes || "")}</textarea>
        </div>
      </div>
    `;

    // Bind CC74 & LFO
    const ccSlider = drawer.querySelector("#cc74-slider");
    ccSlider?.addEventListener("input", (e) => {
      const val = Number(e.target.value);
      drawer.querySelector("#cc74-val-label").textContent = String(val);
      this.app.sendCC74Fast(val);
    });
    const sendLfo = async (patchObj) => {
      const res = await this.app.api("/api/hardware/lfo", { method: "POST", body: JSON.stringify(patchObj) });
      if (res && res.mo_cc74) {
        this.app.state.status.mo_cc74 = res.mo_cc74;
        this._renderSideDrawer(this.app.getActivePattern());
      }
    };
    drawer.querySelector("#btn-lfo-toggle")?.addEventListener("click", () => sendLfo({ enabled: !mo.lfo_enabled }));
    drawer.querySelector("#lfo-shape")?.addEventListener("change", (e) => sendLfo({ shape: e.target.value }));
    drawer.querySelector("#lfo-bars")?.addEventListener("change", (e) => sendLfo({ rate_bars: Number(e.target.value) }));
    drawer.querySelector("#lfo-depth")?.addEventListener("change", (e) => sendLfo({ depth: Number(e.target.value) }));

    // Bind Patch switches & rotary knobs
    const updatePatchKey = (k, v, commitNow = true) => {
      const cur = JSON.parse(JSON.stringify(this.app.getActivePattern()));
      cur.patch = { ...(cur.patch || {}), [k]: v };
      this.app.audio.updatePatch(cur.patch);
      if (commitNow) {
        this.app.commitPatternEdit(cur, { skipHistory: true, patchChanged: true, skipAutoWrite: true });
      }
    };

    drawer.querySelectorAll("[data-wave]").forEach((btn) => {
      btn.addEventListener("click", () => updatePatchKey("waveform", btn.dataset.wave));
    });
    drawer.querySelector("#btn-patch-sub")?.addEventListener("click", () => updatePatchKey("sub_osc_on", !patch.sub_osc_on));
    drawer.querySelector("#btn-patch-dist")?.addEventListener("click", () => updatePatchKey("distortion_on", !patch.distortion_on));
    drawer.querySelector("#patch-muffler")?.addEventListener("change", (e) => updatePatchKey("muffler", e.target.value));
    drawer.querySelector("#patch-asweep")?.addEventListener("change", (e) => updatePatchKey("accent_sweep", e.target.value));
    drawer.querySelector("#patch-notes")?.addEventListener("change", (e) => updatePatchKey("notes", e.target.value));

    drawer.querySelectorAll("[data-knob]").forEach((cell) => {
      const k = cell.dataset.knob;
      cell.addEventListener("wheel", (e) => {
        e.preventDefault();
        const curVal = Number((this.app.getActivePattern().patch || {})[k] ?? 50);
        const nextVal = Math.max(0, Math.min(100, curVal + (e.deltaY < 0 ? 3 : -3)));
        updatePatchKey(k, nextVal);
      }, { passive: false });

      cell.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        const startY = e.clientY;
        const startVal = Number((this.app.getActivePattern().patch || {})[k] ?? 50);
        let latest = startVal;
        const onMove = (ev) => {
          latest = Math.max(0, Math.min(100, Math.round(startVal + (startY - ev.clientY) * 0.6)));
          this.app.audio.updatePatch({ [k]: latest });
          cell.querySelector(".knob-val").textContent = String(latest);
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          updatePatchKey(k, latest, true);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      });
    });
  }
}
