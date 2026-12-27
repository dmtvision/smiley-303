/**
 * LIVE MOD rack (top of the sequencer's right-hand drawer): two LFO cards with every option in
 * sight (target, shape, speed, depth), one-click presets, the TD-3-MO cutoff slider, and the
 * waves moving live. The maths is in mod_core.js; the playback engine does the modulating.
 */

import { SHAPES, STEP_TARGETS, TARGETS, cleanLfo, defaultLfos, depthRange, effectiveRate, wave } from "./mod_core.js";

/** label, what the top / bottom of the wave does, tooltip */
const TARGET_INFO = {
  cutoff: ["CUTOFF", "OPEN", "CLOSED", "Filter cutoff. On the hardware: TD-3-MO only (CC 74), added to the Cutoff knob."],
  pitch: ["PITCH", "UP", "DOWN", "Vibrato or siren (MIDI pitch bend). The TD-3 is limited to its own bend range, see the device pill."],
  accent: ["ACCENT", "ACCENT ON", "ACCENT OFF", "Adds accents at the top of the wave and removes them at the bottom."],
  gate: ["LENGTH", "LONG", "SHORT", "Note length, from very short to almost tied."],
  octave: ["OCTAVE", "+1 OCT", "-1 OCT", "Notes jump one octave up at the top of the wave, one down at the bottom."],
  resonance: ["RESO", "MORE", "LESS", "Resonance of the app's synth. The TD-3 has no MIDI control for it: turn its knob by hand."],
  env_mod: ["ENV MOD", "MORE", "LESS", "Envelope amount of the app's synth. The TD-3 has no MIDI control for it."],
  decay: ["DECAY", "LONG", "SHORT", "Decay of the app's synth. The TD-3 has no MIDI control for it."],
};

const RATES = [[1 / 16, "1/16"], [1 / 8, "1/8"], [1 / 4, "1/4"], [1 / 2, "1/2"], [1, "1"], [2, "2"], [4, "4"], [8, "8"]];

const lfo = (target, shape, rate, depth) => ({ on: true, target, shape, rate, depth });
/** One click sets both LFOs. */
const PRESETS = [
  ["ALL OFF", "Stop both LFOs.", null, null],
  ["WOBBLE", "Fast filter wobble.", lfo("cutoff", "sine", 1 / 4, 60), null],
  ["BUILD-UP", "Over 8 bars, the filter opens and accents come in.", lfo("cutoff", "ramp", 8, 85), lfo("accent", "ramp", 8, 70)],
  ["VIBRATO", "Light, fast pitch vibrato.", lfo("pitch", "sine", 1 / 16, 16), null],
  ["SIREN", "Slow, wide pitch sweep.", lfo("pitch", "triangle", 1, 60), null],
  ["ACCENTS", "Accents come and go.", lfo("accent", "sine", 1 / 2, 70), null],
  ["SHORT/LONG", "Notes go from very short to almost tied.", lfo("gate", "triangle", 2, 100), null],
  ["OCTAVES", "Random octave jumps.", lfo("octave", "random", 1 / 8, 45), null],
  ["SQUELCH", "Resonance and envelope of the app's synth.", lfo("resonance", "sine", 2, 80), lfo("env_mod", "triangle", 1 / 2, 60)],
];

const near = (a, b) => Math.abs(a - b) < 1e-6;

/** SVG path of a wave over `cycles` cycles from `from`, in a w × h box. */
function wavePath(shape, seed, from, cycles, amp, w, h) {
  const n = 120;
  let d = "";
  for (let i = 0; i <= n; i++) {
    const y = h / 2 - wave(shape, from + (Math.min(i, n - 0.01) / n) * cycles, seed) * amp * (h / 2 - 1.5);
    d += `${i ? "L" : "M"}${((i / n) * w).toFixed(1)} ${y.toFixed(1)}`;
  }
  return d;
}

const waveIcon = (shape, w = 26, h = 12) =>
  `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><path d="${wavePath(shape, 3, 0, shape === "random" ? 5 : 1.5, 1, w, h)}"/></svg>`;

export class ModRack {
  constructor(container, app) {
    this.container = container;
    this.app = app;
    this.mod = { cutoff: 64, lfos: defaultLfos() };
    this._window = [0, 0]; // first cycle shown by each wave
    this._pending = null;
    this._sending = false;
    this._build();
    this.sync();
  }

  _build() {
    const card = (i) => `
      <div class="mod-card" data-lfo="${i}">
        <div class="mod-head">
          <button class="mod-power" data-act="power">LFO ${i + 1}</button>
          <span class="mod-readout"></span>
          <button class="btn-mini mod-hold" data-act="hold">HOLD</button>
        </div>
        <div class="mod-wave">
          <svg viewBox="0 0 200 44" preserveAspectRatio="none" aria-hidden="true">
            <rect class="mod-band" x="0" y="0" width="200"/><rect class="mod-band" x="0" width="200"/>
            <line x1="0" x2="200" y1="22" y2="22"/><path/>
          </svg>
          <span class="mod-top"></span><span class="mod-bottom"></span>
          <i class="mod-dot"></i>
        </div>
        <div class="mod-targets">
          ${TARGETS.map((t) => `<button data-target="${t}">${TARGET_INFO[t][0]}<small></small></button>`).join("")}
        </div>
        <div class="mod-shapes">
          ${SHAPES.map((s) => `<button data-shape="${s}" title="${s[0].toUpperCase() + s.slice(1)}" aria-label="${s}">${waveIcon(s)}</button>`).join("")}
        </div>
        <div class="mod-rates">
          ${RATES.map(([r, label]) => `<button data-rate="${r}">${label}</button>`).join("")}
        </div>
        <label class="mod-slider"><span>DEPTH</span><input type="range" data-act="depth" min="0" max="100" /><b class="mod-depth-val"></b></label>
      </div>`;

    this.container.innerHTML = `
      <div class="side-section-title"><span>LIVE MOD</span><span class="mod-count"></span></div>
      <div class="mod-presets" id="mod-presets">
        ${PRESETS.map(([name, tip, a], i) => `<button data-preset="${i}" data-tip="${tip}">${a ? waveIcon(a.shape, 30, 10) : ""}<span>${name}</span></button>`).join("")}
      </div>
      <label class="mod-slider mod-cutoff"><span>CUTOFF</span><input type="range" id="cc74-slider" min="0" max="127" /><b id="cc74-val-label"></b></label>
      ${card(0)}${card(1)}
    `;

    this.cards = [...this.container.querySelectorAll(".mod-card")].map((el) => ({
      el,
      readout: el.querySelector(".mod-readout"),
      path: el.querySelector("path"),
      bands: el.querySelectorAll(".mod-band"),
      dot: el.querySelector(".mod-dot"),
      depth: el.querySelector("[data-act=depth]"),
    }));

    this.container.addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      if (btn.dataset.preset) return this.applyPreset(Number(btn.dataset.preset));
      const i = Number(btn.closest(".mod-card").dataset.lfo);
      if (btn.dataset.act === "power") this.toggle(i);
      else if (btn.dataset.target) this.change(i, { target: btn.dataset.target });
      else if (btn.dataset.shape) this.change(i, { shape: btn.dataset.shape });
      else if (btn.dataset.rate) this.change(i, { rate: Number(btn.dataset.rate) });
    });
    this.cards.forEach((c, i) => {
      c.depth.addEventListener("input", () => this.change(i, { depth: Number(c.depth.value) }));
      this._bindHold(c.el.querySelector("[data-act=hold]"), i);
    });

    const slider = this.container.querySelector("#cc74-slider");
    slider.addEventListener("input", () => {
      this.mod.cutoff = Number(slider.value);
      this.container.querySelector("#cc74-val-label").textContent = slider.value;
      this.app.sendCC74Fast(this.mod.cutoff);
    });
    // The fast path skips values while dragging: always send the last one.
    slider.addEventListener("change", () => {
      this.app.api("/api/hardware/cc74", { method: "POST", body: JSON.stringify({ value: this.mod.cutoff }) });
    });
  }

  /** HOLD: the LFO is switched (on, or off if it was on) only while the button is held. */
  _bindHold(btn, i) {
    let before = null;
    const press = () => {
      if (before !== null) return;
      before = this.mod.lfos[i].on;
      btn.classList.add("held");
      this.change(i, { on: !before });
    };
    const release = () => {
      if (before === null) return;
      this.change(i, { on: before });
      before = null;
      btn.classList.remove("held");
    };
    btn.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      btn.setPointerCapture(e.pointerId);
      press();
    });
    for (const ev of ["pointerup", "pointercancel", "lostpointercapture", "blur"]) btn.addEventListener(ev, release);
    btn.addEventListener("keydown", (e) => e.key === "Enter" && press());
    btn.addEventListener("keyup", (e) => e.key === "Enter" && release());
    btn.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  toggle(i) {
    this.change(i, { on: !this.mod.lfos[i].on });
  }

  applyPreset(idx) {
    const [, , a, b] = PRESETS[idx];
    this.changeAll([a || { on: false }, b || { on: false }]);
  }

  change(i, patch) {
    this.changeAll(i === 0 ? [patch, {}] : [{}, patch]);
  }

  /** Show the change at once and send it; quick changes are grouped and always sent in order. */
  async changeAll(patches) {
    this.mod.lfos = this.mod.lfos.map((l, i) => cleanLfo(patches[i], l));
    this.sync();
    this._pending = (this._pending || [{}, {}]).map((p, i) => ({ ...p, ...patches[i] }));
    if (this._sending) return;
    this._sending = true;
    while (this._pending) {
      const body = JSON.stringify({ lfos: this._pending });
      this._pending = null;
      await this.app.api("/api/mod", { method: "POST", body });
    }
    this._sending = false;
  }

  /** Where a target can be heard with the current machine and output mode. */
  _reach(target) {
    const st = this.app.state.status || {};
    const mode = st.output_mode || "both";
    const synth = mode === "synth" || mode === "both";
    let td3 = Boolean(st.connected) && mode !== "synth";
    if (target === "cutoff") td3 = td3 && st.device_model === "TD-3-MO";
    else if (target === "pitch") td3 = td3 && (st.config?.pitch_bend_range ?? 2) > 0;
    else if (STEP_TARGETS.includes(target)) td3 = td3 && mode !== "hw_scratch"; // the TD-3 plays its own notes there
    else td3 = false;
    return { synth, td3 };
  }

  /** Take over the engine's state (after a status message), unless a change is on its way. */
  adopt(mod) {
    if (mod && !this._sending) this.mod = { cutoff: mod.cutoff, lfos: mod.lfos.map((l) => ({ ...l })) };
    this.sync();
  }

  sync() {
    const { lfos, cutoff } = this.mod;
    const reach = Object.fromEntries(TARGETS.map((t) => [t, this._reach(t)]));
    const works = (t) => reach[t].synth || reach[t].td3;
    const onCount = lfos.filter((l) => l.on).length;
    const count = this.container.querySelector(".mod-count");
    count.textContent = onCount ? `${onCount} ON` : "OFF";
    count.classList.toggle("on", onCount > 0);

    const slider = this.container.querySelector("#cc74-slider");
    if (document.activeElement !== slider) slider.value = String(cutoff);
    slider.disabled = !works("cutoff");
    this.container.querySelector("#cc74-val-label").textContent = String(cutoff);

    this.container.querySelectorAll("[data-preset]").forEach((btn) => {
      const [, tip, a, b] = PRESETS[Number(btn.dataset.preset)];
      const same = (want, l) => (want ? Object.keys(want).every((k) => (k === "rate" ? near(want[k], l[k]) : want[k] === l[k])) : !l.on);
      const usable = !a || works(a.target);
      btn.classList.toggle("active", same(a, lfos[0]) && same(b, lfos[1]));
      btn.disabled = !usable;
      btn.title = usable ? tip : `${tip} No effect with this output mode and machine.`;
    });

    this.cards.forEach((c, i) => {
      const l = lfos[i];
      const step = STEP_TARGETS.includes(l.target);
      const [label, top, bottom] = TARGET_INFO[l.target];
      c.el.classList.toggle("on", l.on);
      c.el.classList.toggle("no-effect", !works(l.target));
      const amount = depthRange(l.target, l.depth);
      const span = step ? `${l.depth}%` : l.target === "pitch" ? `±${amount.toFixed(1)} st` : `±${Math.round(amount)}`;
      const bendMax = this.app.state.status?.config?.pitch_bend_range ?? 2;
      const limited = l.target === "pitch" && reach.pitch.td3 && amount > bendMax ? ` (TD-3 ±${bendMax})` : "";
      c.readout.textContent = works(l.target) ? `${label} ${span}${limited}` : `${label}: NO EFFECT HERE`;
      c.el.querySelector(".mod-depth-val").textContent = span;
      c.el.querySelector(".mod-top").textContent = top;
      c.el.querySelector(".mod-bottom").textContent = bottom;
      if (document.activeElement !== c.depth) c.depth.value = String(l.depth);

      c.el.querySelectorAll("[data-target]").forEach((btn) => {
        const t = btn.dataset.target;
        const r = reach[t];
        btn.classList.toggle("active", t === l.target);
        btn.disabled = !works(t);
        btn.querySelector("small").textContent = r.td3 && r.synth ? "TD-3 + APP" : r.td3 ? "TD-3" : r.synth ? "APP ONLY" : "NO EFFECT";
        btn.title = TARGET_INFO[t][3];
      });
      c.el.querySelectorAll("[data-shape]").forEach((btn) => btn.classList.toggle("active", btn.dataset.shape === l.shape));
      c.el.querySelectorAll("[data-rate]").forEach((btn) => {
        const r = Number(btn.dataset.rate);
        btn.classList.toggle("active", near(r, effectiveRate(l)));
        btn.disabled = effectiveRate({ ...l, rate: r }) > r;
        btn.title = btn.disabled
          ? "Too fast for one value per note (only the random shape can)."
          : `One cycle lasts ${btn.textContent} bar${r > 1 ? "s" : ""}.`;
      });

      // Accent and octave act beyond a threshold: show those zones instead of a smaller wave.
      const zones = l.target === "accent" || l.target === "octave";
      const h = zones ? (22 * l.depth) / 100 : 0;
      c.bands[0].setAttribute("height", h);
      c.bands[1].setAttribute("height", h);
      c.bands[1].setAttribute("y", 44 - h);
      c.amp = zones ? 1 : l.depth / 100;
      this._drawWave(i);
      if (!l.on) c.dot.style.display = "none";
    });

    // Knobs of the patch sheet that an LFO is moving right now.
    const moving = new Set(lfos.filter((l) => l.on).map((l) => l.target));
    document.querySelectorAll("#patch-sheet [data-knob]").forEach((el) => el.classList.toggle("modulated", moving.has(el.dataset.knob)));
  }

  _drawWave(i) {
    const l = this.mod.lfos[i];
    this.cards[i].path.setAttribute("d", wavePath(l.shape, i, this._window[i], 2, this.cards[i].amp, 200, 44));
  }

  /** Live position from the engine: move the dots along the waves. */
  onMod(msg) {
    this.mod.lfos.forEach((l, i) => {
      const { dot, amp } = this.cards[i];
      dot.style.display = l.on ? "block" : "none";
      if (!l.on) return;
      const cycles = msg.bars / effectiveRate(l);
      const first = Math.floor(cycles / 2) * 2;
      if (first !== this._window[i]) {
        this._window[i] = first;
        if (l.shape === "random") this._drawWave(i);
      }
      dot.style.left = `${((cycles - first) / 2) * 100}%`;
      dot.style.top = `${50 - wave(l.shape, cycles, i) * amp * 46}%`;
    });
  }
}
