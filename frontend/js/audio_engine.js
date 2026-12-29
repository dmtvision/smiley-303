/**
 * SMILEY-303 WebAudio Engine:
 * 1) Authentic TB-303 / TD-3-MO Acid Synth (Saw/Square + Sub Osc, cascaded resonant
 *    diode-ladder filter approximation, Accent Capacitor leaky integrator,
 *    60ms RC exponential Slide glide, soft-clipping Overdrive/Distortion).
 * 2) Minimal TR-909 Drum Accompaniment (Kick, Clap, Closed/Open Hats) across
 *    5 classic electronic grooves so 303 syncopation is immediately audible in context.
 */

/**
 * 909 grooves over one bar: 16 steps (4 per beat), or 12 steps (3 per beat) for triplet patterns,
 * where the off-beat falls on the last triplet of the beat, as in a shuffle.
 */
const KICKS = {
  straight: { kick: [0, 4, 8, 12], house: [0, 4, 8, 12], techno: [0, 4, 8, 12], electro: [0, 6, 10], break: [0, 6, 10, 14] },
  triplet: { kick: [0, 3, 6, 9], house: [0, 3, 6, 9], techno: [0, 3, 6, 9], electro: [0, 5, 8], break: [0, 5, 8, 11] },
};

/** What the 909 plays on a step: { kick, clap, hat: null | { open, level } }. */
export function drumHits(mode, stepIdx, triplet = false) {
  const perBeat = triplet ? 3 : 4;
  const s = stepIdx % (4 * perBeat);
  const inBeat = s % perBeat;
  const offBeat = inBeat === 2;
  const kick = ((triplet ? KICKS.triplet : KICKS.straight)[mode] || []).includes(s);
  const clap = ["house", "techno", "electro", "break"].includes(mode) && (s === perBeat || s === 3 * perBeat);

  let hat = null;
  if (mode === "house") {
    if (offBeat) hat = { open: true, level: 0.7 };
    else if (inBeat !== 0) hat = { open: false, level: 0.7 };
  } else if (mode === "techno") {
    hat = offBeat ? { open: true, level: 0.7 } : { open: false, level: inBeat === 0 ? 0.25 : 0.55 };
  } else if (mode === "electro" || mode === "break") {
    const beat = Math.floor(s / perBeat);
    if (inBeat === 0 || offBeat) hat = { open: offBeat && beat === 3, level: 0.7 };
    else if (inBeat === perBeat - (triplet ? 2 : 1) && beat % 2 === 1) hat = { open: false, level: 0.6 };
  }
  return { kick, clap, hat };
}

export class AcidAudioEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.synthGain = null;
    this.drumGain = null;

    // Persistent monophonic 303 voice nodes (authentic legato & slide physics!)
    this.osc = null;
    this.subOsc = null;
    this.subGain = null;
    this.hpf = null;       // subtle bass-thinning at high resonance
    this.vcf1 = null;
    this.vcf2 = null;
    this.shaper = null;
    this.vca = null;

    this.accentCharge = 0; // Leaky-integrator 303 accent capacitor state
    this.lastFreq = 65.41;
    this.activeGate = false;

    // Patch parameters (synced live with AnalogPatch sheet + TD-3-MO CC 74!)
    this.patch = {
      waveform: "saw",
      tuning: 50,
      cutoff: 42,
      resonance: 65,
      env_mod: 58,
      decay: 45,
      accent: 70,
      distortion_on: false,
      distortion_drive: 35,
      sub_osc_on: false,
      sub_osc_level: 50,
      overdrive: 30,
      soft_attack: 0,
    };
    this.cc74Offset = 0; // -0.5..+0.5 normalized filter modulation
    this.mod = {}; // LIVE MOD offsets: pitch (semitones), resonance / env_mod / decay (knob points)
    this.drumMode = "kick";
    this.drumVolume = 0.55;
    this.noiseBuf = null;
  }

  ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();

      this.master = this.ctx.createGain();
      this.master.gain.value = 0.72;
      this.master.connect(this.ctx.destination);

      this.synthGain = this.ctx.createGain();
      this.synthGain.gain.value = 0.75;
      this.synthGain.connect(this.master);

      this.drumGain = this.ctx.createGain();
      this.drumGain.gain.value = this.drumVolume;
      this.drumGain.connect(this.master);

      // Build persistent 303 mono voice
      this.osc = this.ctx.createOscillator();
      this.osc.type = "sawtooth";
      this.osc.frequency.value = 65.41;

      this.subOsc = this.ctx.createOscillator();
      this.subOsc.type = "square";
      this.subOsc.frequency.value = 32.705;

      this.subGain = this.ctx.createGain();
      this.subGain.gain.value = 0.0;

      this.hpf = this.ctx.createBiquadFilter();
      this.hpf.type = "highpass";
      this.hpf.frequency.value = 32;

      // Cascaded 2-stage lowpass for 24dB/diode-ladder bite
      this.vcf1 = this.ctx.createBiquadFilter();
      this.vcf1.type = "lowpass";
      this.vcf1.frequency.value = 400;
      this.vcf1.Q.value = 6;

      this.vcf2 = this.ctx.createBiquadFilter();
      this.vcf2.type = "lowpass";
      this.vcf2.frequency.value = 400;
      this.vcf2.Q.value = 4;

      this.shaper = this.ctx.createWaveShaper();
      this.shaper.curve = this._makeDistortionCurve(25);
      this.shaper.oversample = "2x";

      this.vca = this.ctx.createGain();
      this.vca.gain.value = 0.0001;

      this.osc.connect(this.hpf);
      this.subOsc.connect(this.subGain);
      this.subGain.connect(this.hpf);
      this.hpf.connect(this.vcf1);
      this.vcf1.connect(this.vcf2);
      this.vcf2.connect(this.shaper);
      this.shaper.connect(this.vca);
      this.vca.connect(this.synthGain);

      this.osc.start();
      this.subOsc.start();

      // Shared white noise buffer for 909 hats/clap
      const len = this.ctx.sampleRate * 0.5;
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const ch = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;

      this._applyPatchParams();
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume();
    }
  }

  _makeDistortionCurve(amount) {
    const k = Math.max(1, amount * 1.4);
    const n = 512;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      curve[i] = ((3 + k) * x * 20 * (Math.PI / 180)) / (Math.PI + k * Math.abs(x));
    }
    return curve;
  }

  updatePatch(patch) {
    if (!patch) return;
    this.patch = { ...this.patch, ...patch };
    if (this.ctx) this._applyPatchParams();
  }

  setCC74(ccVal) {
    // Map 0..127 -> centered offset for filter cutoff modulation
    this.cc74Offset = (ccVal - 64) / 127;
    if (this.ctx) this._applyMod();
  }

  /** LIVE MOD: current cutoff (0..127) and offsets of the other continuous targets. */
  setMod(cutoff, offsets = {}) {
    this.cc74Offset = (cutoff - 64) / 127;
    this.mod = offsets;
    if (this.ctx) this._applyMod();
  }

  /** Knob value 0..1 with its LIVE MOD offset. */
  _knob(name, fallback) {
    return Math.max(0, Math.min(100, (this.patch[name] ?? fallback) + (this.mod[name] || 0))) / 100;
  }

  /** Everything that may move while a note sounds. Smooth and cheap: called up to 60×/s. */
  _applyMod() {
    const t = this.ctx.currentTime;
    // The filter's detune (in cents) moves the cutoff on top of the running envelope.
    // One full cutoff turn is a factor of 65 (see triggerStep).
    const cents = 1200 * Math.log2(65) * this.cc74Offset;
    this.vcf1.detune.setTargetAtTime(cents, t, 0.01);
    this.vcf2.detune.setTargetAtTime(cents, t, 0.01);
    const bend = (this.mod.pitch || 0) * 100;
    this.osc.detune.setTargetAtTime(bend, t, 0.006);
    this.subOsc.detune.setTargetAtTime(bend, t, 0.006);

    const reso = this._knob("resonance", 65);
    this.vcf1.Q.setTargetAtTime(0.9 + reso * 14.5, t, 0.015);
    this.vcf2.Q.setTargetAtTime(0.7 + reso * 6.5, t, 0.015);
    // Authentic 303 resonance bass compensation
    this.hpf.frequency.setTargetAtTime(28 + reso * 58, t, 0.02);
  }

  setDrumMode(mode) {
    this.drumMode = mode || "off";
  }

  setDrumVolume(v0to100) {
    this.drumVolume = Math.max(0, Math.min(1, v0to100 / 100));
    if (this.drumGain && this.ctx) {
      this.drumGain.gain.setTargetAtTime(this.drumVolume, this.ctx.currentTime, 0.02);
    }
  }

  _applyPatchParams() {
    const t = this.ctx.currentTime;
    this.osc.type = this.patch.waveform === "square" ? "square" : "sawtooth";
    const subAmt = this.patch.sub_osc_on ? (this.patch.sub_osc_level / 100) * 0.55 : 0.0;
    this.subGain.gain.setTargetAtTime(subAmt, t, 0.015);

    this._applyMod();

    const drive = this.patch.distortion_on
      ? Math.max(this.patch.overdrive || 0, this.patch.distortion_drive || 40)
      : (this.patch.overdrive || 15);
    this.shaper.curve = this._makeDistortionCurve(drive);
  }

  _pitchToFreq(rawPitch) {
    // Raw pitch 0x18 (24) = C2 (~65.41 Hz); apply fine tuning +/- 1 semitone
    const tuneSemi = ((this.patch.tuning ?? 50) - 50) / 50;
    const midiNote = rawPitch + 12 + tuneSemi;
    return 440 * Math.pow(2, (midiNote - 69) / 12);
  }

  silence() {
    if (!this.ctx || !this.vca) return;
    const t = this.ctx.currentTime;
    this.vca.gain.cancelScheduledValues(t);
    this.vca.gain.setTargetAtTime(0.0001, t, 0.012);
    this.activeGate = false;
    this.accentCharge = 0;
  }

  previewNote(rawPitch, accent = false, durSec = 0.18) {
    this.ensureContext();
    this.triggerStep({
      pitch: rawPitch,
      gate: "note",
      accent,
      slide: false,
      prev_slide: false,
      step_dur: durSec,
    }, true);
  }

  triggerStep(ev, synthEnabled = true) {
    this.ensureContext();
    const t = this.ctx.currentTime;

    // 1. Trigger 909 Drum Accompaniment on step index if playing
    if (typeof ev.step === "number" && this.drumMode !== "off") {
      this._trigger909(ev.step, Boolean(ev.triplet), t);
    }

    if (!synthEnabled) return;

    const gate = ev.gate || "note";
    const dur = Math.max(0.05, ev.step_dur || 0.125);

    // Decay leaky accent capacitor naturally on every step
    this.accentCharge *= 0.62;

    if (gate === "rest") {
      this.vca.gain.cancelScheduledValues(t);
      this.vca.gain.setTargetAtTime(0.0001, t, 0.012);
      this.activeGate = false;
      return;
    }

    if (gate === "tie") {
      // Sustain held gate without retriggering VCA/VCF envelopes!
      if (!ev.slide) {
        this.vca.gain.setTargetAtTime(0.0001, t + dur * 0.6, 0.012);
        this.activeGate = false;
      }
      return;
    }

    const freq = this._pitchToFreq(ev.pitch ?? 24);
    const isSlideIn = Boolean(ev.prev_slide && this.activeGate);

    // Pitch & authentic ~60ms RC Slide glide (tau = 0.02s)
    this.osc.frequency.cancelScheduledValues(t);
    this.subOsc.frequency.cancelScheduledValues(t);
    if (isSlideIn) {
      this.osc.frequency.setValueAtTime(this.lastFreq, t);
      this.osc.frequency.setTargetAtTime(freq, t, 0.022);
      this.subOsc.frequency.setValueAtTime(this.lastFreq * 0.5, t);
      this.subOsc.frequency.setTargetAtTime(freq * 0.5, t, 0.022);
    } else {
      this.osc.frequency.setValueAtTime(freq, t);
      this.subOsc.frequency.setValueAtTime(freq * 0.5, t);
    }
    this.lastFreq = freq;

    // Filter cutoff + Envelope Mod + 303 Accent Capacitor boost
    const cutoffNorm = Math.max(0.02, Math.min(0.98, (this.patch.cutoff ?? 42) / 100)); // CC 74 / LFO: see _applyMod
    const baseHz = 75 * Math.pow(65, cutoffNorm);
    const envModNorm = this._knob("env_mod", 58);
    const accKnob = (this.patch.accent ?? 70) / 100;
    const decayNorm = this._knob("decay", 45);

    if (ev.accent) {
      this.accentCharge = Math.min(1.65, this.accentCharge + 0.85 * accKnob + 0.25);
    }

    const peakBoost = 1 + envModNorm * 5.8 + (ev.accent ? this.accentCharge * 4.4 : 0);
    const peakHz = Math.min(14500, baseHz * peakBoost);
    // Authentic TB-303: accented notes snap to a shorter, punchier filter decay (~180ms)!
    const decayTime = ev.accent ? 0.14 + decayNorm * 0.12 : 0.09 + decayNorm * 0.55;
    const attackTime = 0.003 + ((this.patch.soft_attack || 0) / 100) * 0.035;

    if (!isSlideIn) {
      for (const f of [this.vcf1, this.vcf2]) {
        f.frequency.cancelScheduledValues(t);
        f.frequency.setValueAtTime(Math.max(60, baseHz), t);
        f.frequency.linearRampToValueAtTime(peakHz, t + attackTime);
        f.frequency.exponentialRampToValueAtTime(Math.max(65, baseHz), t + attackTime + decayTime);
      }

      const amp = ev.accent ? 0.92 : 0.62;
      this.vca.gain.cancelScheduledValues(t);
      this.vca.gain.setValueAtTime(0.001, t);
      this.vca.gain.linearRampToValueAtTime(amp, t + attackTime);
    }

    if (!ev.slide) {
      const gateEnd = t + dur * (ev.gate_ratio ?? (ev.accent ? 0.66 : 0.54));
      this.vca.gain.setTargetAtTime(0.0001, gateEnd, 0.015);
      this.activeGate = false;
    } else {
      this.activeGate = true;
    }
  }

  // ---------------- Synthesized TR-909 Accompaniment ----------------

  _trigger909(stepIdx, triplet, t) {
    const { kick, clap, hat } = drumHits(this.drumMode, stepIdx, triplet);
    if (kick) this._play909Kick(t);
    if (clap) this._play909Clap(t);
    if (hat) this._play909Hat(t, hat.open, hat.level);
  }

  _play909Kick(t) {
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(165, t);
    osc.frequency.exponentialRampToValueAtTime(48, t + 0.048);
    osc.frequency.exponentialRampToValueAtTime(36, t + 0.22);

    g.gain.setValueAtTime(0.95, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.28);

    osc.connect(g);
    g.connect(this.drumGain);
    osc.start(t);
    osc.stop(t + 0.30);
  }

  _play909Clap(t) {
    if (!this.noiseBuf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 1250;
    bp.Q.value = 1.6;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.45, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);

    src.connect(bp);
    bp.connect(g);
    g.connect(this.drumGain);
    src.start(t);
    src.stop(t + 0.16);
  }

  _play909Hat(t, open = false, level = 0.7) {
    if (!this.noiseBuf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const hp = this.ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 7200;
    const g = this.ctx.createGain();
    const dur = open ? 0.19 : 0.042;
    g.gain.setValueAtTime(0.28 * level, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);

    src.connect(hp);
    hp.connect(g);
    g.connect(this.drumGain);
    src.start(t);
    src.stop(t + dur + 0.01);
  }
}
