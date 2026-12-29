/**
 * Pure Client-Side Behringer TD-3 & TD-3-MO SysEx, SynthTribe .seq, raw .syx, and SMF .mid codec.
 * 100% byte-compatible with the SMILEY-303 desktop Python engine.
 * Includes strict bounds checking & file-size limits for safe static web hosting.
 */

export const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export const MIN_PITCH = 0x0c; // 12 -> C1
export const MAX_PITCH = 0x30; // 48 -> C4
export const DEFAULT_PITCH = 0x18; // 24 -> C2
export const TD3_DEFAULT_MODEL_ID = 0x0a;

export const CMD_ACK = 0x01; // reply to a write: 00 00 = done, 00 01 = refused
export const CMD_GET_PRODUCT_NAME = 0x06;
export const CMD_PRODUCT_NAME_RESP = 0x07;
export const CMD_GET_FIRMWARE = 0x08;
export const CMD_FIRMWARE_RESP = 0x09;
export const CMD_SET_MIDI_CHANNELS = 0x0e;
export const CMD_SET_TRANSPOSE = 0x0f;
export const CMD_SET_PITCH_BEND = 0x11;
export const CMD_SET_KEY_PRIORITY = 0x12;
export const CMD_SET_MULTI_TRIGGER = 0x14;
export const CMD_SET_CLOCK_POLARITY = 0x19;
export const CMD_SET_CLOCK_RATE = 0x1a;
export const CMD_SET_CLOCK_SOURCE = 0x1b;
export const CMD_SET_ACCENT_VEL = 0x1c;
export const CMD_GET_CONFIG = 0x75;
export const CMD_CONFIG_RESP = 0x76;
export const CMD_GET_PATTERN = 0x77;
export const CMD_PUT_PATTERN = 0x78;

export const SEQ_MAGIC = [0x23, 0x98, 0x54, 0x76];
export const PATTERN_PAYLOAD_LEN = 110;
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB safety cap

export function clampPitch(p) {
  return Math.max(MIN_PITCH, Math.min(MAX_PITCH, Math.round(Number(p) || DEFAULT_PITCH)));
}

export function slotIdFromGP(group, pattern) {
  const g = Math.max(0, Math.min(3, Math.trunc(Number(group) || 0)));
  const p = Math.max(0, Math.min(15, Math.trunc(Number(pattern) || 0)));
  return `${g + 1}${p < 8 ? "A" : "B"}${(p % 8) + 1}`;
}

export function gpFromSlotId(slotId) {
  const s = String(slotId || "").trim().toUpperCase();
  if (!/^[1-4][AB][1-8]$/.test(s)) throw new Error(`Invalid slot ID: ${slotId}`);
  const group = Number(s[0]) - 1;
  const pattern = (s[1] === "A" ? 0 : 8) + (Number(s[2]) - 1);
  return [group, pattern];
}

export function allSlotIds() {
  const out = [];
  for (let g = 0; g < 4; g++) {
    for (let p = 0; p < 16; p++) out.push(slotIdFromGP(g, p));
  }
  return out;
}

export function defaultAnalogPatch(overrides = null) {
  const base = {
    waveform: "saw",
    tuning: 50,
    cutoff: 42,
    resonance: 65,
    env_mod: 58,
    decay: 45,
    accent: 70,
    distortion_on: false,
    distortion_drive: 35,
    distortion_tone: 55,
    sub_osc_on: false,
    sub_osc_level: 50,
    overdrive: 30,
    muffler: "off",
    filter_fm: 0,
    accent_sweep: "normal",
    sweep_speed: "normal",
    soft_attack: 0,
    filter_tracking: 50,
    notes: "",
  };
  if (!overrides || typeof overrides !== "object") return base;
  const clamp100 = (v, d) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : d;
  };
  return {
    waveform: overrides.waveform === "square" ? "square" : "saw",
    tuning: clamp100(overrides.tuning, base.tuning),
    cutoff: clamp100(overrides.cutoff, base.cutoff),
    resonance: clamp100(overrides.resonance, base.resonance),
    env_mod: clamp100(overrides.env_mod, base.env_mod),
    decay: clamp100(overrides.decay, base.decay),
    accent: clamp100(overrides.accent, base.accent),
    distortion_on: Boolean(overrides.distortion_on),
    distortion_drive: clamp100(overrides.distortion_drive, base.distortion_drive),
    distortion_tone: clamp100(overrides.distortion_tone, base.distortion_tone),
    sub_osc_on: Boolean(overrides.sub_osc_on),
    sub_osc_level: clamp100(overrides.sub_osc_level, base.sub_osc_level),
    overdrive: clamp100(overrides.overdrive, base.overdrive),
    muffler: ["off", "soft", "hard"].includes(overrides.muffler) ? overrides.muffler : "off",
    filter_fm: clamp100(overrides.filter_fm, base.filter_fm),
    accent_sweep: ["normal", "high", "low"].includes(overrides.accent_sweep) ? overrides.accent_sweep : "normal",
    sweep_speed: ["normal", "fast", "slow"].includes(overrides.sweep_speed) ? overrides.sweep_speed : "normal",
    soft_attack: clamp100(overrides.soft_attack, base.soft_attack),
    filter_tracking: clamp100(overrides.filter_tracking, base.filter_tracking),
    notes: String(overrides.notes ?? "").slice(0, 240),
  };
}

export function defaultConfig(overrides = null) {
  const o = overrides && typeof overrides === "object" ? overrides : {};
  const rate = Number(o.clock_rate);
  return {
    midi_out_channel: Math.max(0, Math.min(15, Math.trunc(Number(o.midi_out_channel) || 0))),
    midi_in_channel: Math.max(0, Math.min(15, Math.trunc(Number(o.midi_in_channel) || 0))),
    midi_transpose: Math.max(-12, Math.min(12, Math.trunc(Number(o.midi_transpose) || 0))),
    pitch_bend_range: Math.max(0, Math.min(12, Math.trunc(Number(o.pitch_bend_range ?? 2)))),
    key_priority: Math.max(0, Math.min(2, Math.trunc(Number(o.key_priority ?? 2)))),
    multi_trigger: Boolean(o.multi_trigger),
    clock_polarity: Math.max(0, Math.min(1, Math.trunc(Number(o.clock_polarity ?? 1)))),
    clock_rate: [0, 1, 2, 8].includes(rate) ? rate : 2,
    clock_source: Math.max(0, Math.min(3, Math.trunc(Number(o.clock_source ?? 0)))),
    accent_velocity: Math.max(0, Math.min(127, Math.trunc(Number(o.accent_velocity ?? 96)))),
  };
}

export function normalizeStep(s) {
  const gate = s && ["note", "tie", "rest"].includes(s.gate) ? s.gate : "rest";
  return {
    pitch: clampPitch(s?.pitch ?? DEFAULT_PITCH),
    gate,
    accent: Boolean(s?.accent) && gate === "note",
    slide: Boolean(s?.slide) && gate !== "rest",
    locked: Boolean(s?.locked),
  };
}

/**
 * The pattern as the TD-3 stores it: 16 time values ("note", "tie", "rest"), and for each step
 * that starts a note its { pitch, accent, slide }.
 * A tie with nothing to hold becomes a note. The slide of a tied note is the one of its last step,
 * where the glide into the next note starts.
 */
export function hardwareNotes(pat) {
  const length = Math.max(1, Math.min(16, Math.trunc(Number(pat.length) || 16)));
  const steps = Array.from({ length: 16 }, (_, i) => pat.steps[i] || { pitch: DEFAULT_PITCH, gate: "rest" });
  const kinds = [];
  for (const st of steps) {
    const held = kinds.length > 0 && kinds[kinds.length - 1] !== "rest";
    kinds.push(st.gate === "tie" && !held ? "note" : st.gate);
  }
  const notes = new Map();
  kinds.forEach((kind, i) => {
    if (kind !== "note") return;
    let last = i;
    while (last + 1 < 16 && last + 1 !== length && kinds[last + 1] === "tie") last++;
    const st = steps[i];
    notes.set(i, { pitch: clampPitch(st.pitch), accent: Boolean(st.accent) && st.gate === "note", slide: Boolean(steps[last].slide) });
  });
  return { length, kinds, notes };
}

/** 48-bit hash of what the TD-3 plays (active steps only): same signature = same pattern. */
export function computeHardwareSignature(pat) {
  const { length, kinds, notes } = hardwareNotes(pat);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const feed = (v) => {
    h1 = Math.imul(h1 ^ (v & 0xff), 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ((v + 17) & 0xff), 0x85ebca6b) >>> 0;
  };
  feed(length);
  feed(pat.triplet ? 1 : 0);
  for (let i = 0; i < length; i++) {
    const n = notes.get(i);
    feed({ rest: 0, note: 1, tie: 2 }[kinds[i]]);
    feed(n ? n.pitch : 0);
    feed(n?.accent ? 1 : 0);
    feed(n?.slide ? 1 : 0);
  }
  return h1.toString(16).padStart(8, "0") + (h2 >>> 16).toString(16).padStart(4, "0");
}

export function sanitizePattern(raw, groupOverride = null, patOverride = null) {
  let g = groupOverride !== null ? groupOverride : Math.trunc(Number(raw?.group) || 0);
  let p = patOverride !== null ? patOverride : Math.trunc(Number(raw?.pattern) || 0);
  if (groupOverride === null && raw?.slot_id && raw?.group === undefined) {
    try {
      [g, p] = gpFromSlotId(raw.slot_id);
    } catch {}
  }
  g = Math.max(0, Math.min(3, g));
  p = Math.max(0, Math.min(15, p));
  const length = Math.max(1, Math.min(16, Math.trunc(Number(raw?.length ?? 16))));
  const triplet = Boolean(raw?.triplet);
  const steps = [];
  const srcSteps = Array.isArray(raw?.steps) ? raw.steps : [];
  for (let i = 0; i < 16; i++) {
    steps.push(normalizeStep(srcSteps[i] || { pitch: DEFAULT_PITCH, gate: "rest" }));
  }
  // Hardware edge-case guard: no Tie on step 0 or after Rest
  for (let i = 0; i < length; i++) {
    if (steps[i].gate === "tie" && (i === 0 || steps[i - 1].gate === "rest")) {
      steps[i].gate = "note";
    }
  }
  const pat = {
    slot_id: slotIdFromGP(g, p),
    group: g,
    pattern: p,
    length,
    triplet,
    steps,
    name: String(raw?.name ?? "").slice(0, 64),
    genre: String(raw?.genre ?? "").slice(0, 40),
    tags: Array.isArray(raw?.tags) ? raw.tags.slice(0, 8).map((t) => String(t).slice(0, 24)) : [],
    color: String(raw?.color ?? "").slice(0, 16),
    patch: defaultAnalogPatch(raw?.patch),
  };
  pat.empty = pat.steps.slice(0, pat.length).every((s) => s.gate === "rest");
  pat.signature = computeHardwareSignature(pat);
  return pat;
}

export function emptyPattern(group = 0, pattern = 0) {
  return sanitizePattern({
    group,
    pattern,
    length: 16,
    triplet: false,
    steps: Array.from({ length: 16 }, () => ({ pitch: DEFAULT_PITCH, gate: "rest", accent: false, slide: false, locked: false })),
  });
}

// ---------------- Nibble Bitmasks & 110-byte Payload ----------------

export function encodeNibbleBitmask(bits16) {
  const pack4 = (start) => {
    let val = 0;
    for (let b = 0; b < 4; b++) {
      if (bits16[start + b]) val |= 1 << b;
    }
    return val & 0x0f;
  };
  return [pack4(4), pack4(0), pack4(12), pack4(8)];
}

export function decodeNibbleBitmask(four) {
  const [b0, b1, b2, b3] = [four[0] & 0x0f, four[1] & 0x0f, four[2] & 0x0f, four[3] & 0x0f];
  const out = new Array(16).fill(false);
  for (let b = 0; b < 4; b++) {
    out[0 + b] = Boolean((b1 >> b) & 1);
    out[4 + b] = Boolean((b0 >> b) & 1);
    out[8 + b] = Boolean((b3 >> b) & 1);
    out[12 + b] = Boolean((b2 >> b) & 1);
  }
  return out;
}

/**
 * 110-byte pattern data block shared by SysEx 0x78 and .seq files.
 * Like the TB-303, the TD-3 does not store pitch, accent and slide per step: they are three lists
 * with one entry per *note*, in playing order. Ties and rests take no entry. The time values
 * (note / tie / rest) are stored per step, as two bit masks.
 */
export function encodePatternPayload(pat) {
  const { length, kinds, notes } = hardwareNotes(pat);
  const entries = [...notes.values()];
  while (entries.length < 16) entries.push({ pitch: DEFAULT_PITCH, accent: false, slide: false });
  const out = [];
  for (const { pitch } of entries) out.push((pitch >> 4) & 0x0f, pitch & 0x0f);
  for (const { accent } of entries) out.push(0x00, accent ? 0x01 : 0x00);
  for (const { slide } of entries) out.push(0x00, slide ? 0x01 : 0x00);
  out.push(0x00, pat.triplet ? 0x01 : 0x00);
  out.push((length >> 4) & 0x0f, length & 0x0f);
  out.push(0x00, 0x00);
  // (gate, rest) per step: note = (1, 0), tie = (0, 0), rest = (1, 1)
  out.push(...encodeNibbleBitmask(kinds.map((k) => k !== "tie")));
  out.push(...encodeNibbleBitmask(kinds.map((k) => k === "rest")));
  return out;
}

/** Decode the 110-byte pattern data block (see encodePatternPayload). */
export function decodePatternPayload(payload, group = 0, patternIdx = 0) {
  if (!payload || payload.length < PATTERN_PAYLOAD_LEN) {
    throw new Error("Pattern payload too short");
  }
  // The top bit of a pitch only says that it was entered with the high C key.
  const pitches = Array.from({ length: 16 }, (_, i) => clampPitch(((payload[i * 2] << 4) | (payload[i * 2 + 1] & 0x0f)) & 0x7f));
  const accents = Array.from({ length: 16 }, (_, i) => Boolean(payload[32 + i * 2 + 1] & 0x01));
  const slides = Array.from({ length: 16 }, (_, i) => Boolean(payload[64 + i * 2 + 1] & 0x01));
  let length = ((payload[98] & 0x0f) << 4) | (payload[99] & 0x0f);
  if (length < 1 || length > 16) length = 16;
  const gateBits = decodeNibbleBitmask(payload.slice(102, 106));
  const restBits = decodeNibbleBitmask(payload.slice(106, 110));

  const steps = [];
  let entry = -1; // list entry of the note being played
  for (let i = 0; i < 16; i++) {
    if (gateBits[i] && !restBits[i]) {
      entry++;
      steps.push({ pitch: pitches[entry], gate: "note", accent: accents[entry], slide: slides[entry], locked: false });
    } else if (!gateBits[i] && !restBits[i] && i > 0 && steps[i - 1].gate !== "rest") {
      steps.push({ pitch: pitches[entry], gate: "tie", accent: false, slide: slides[entry], locked: false });
    } else {
      // A rest, or a tie with no note to hold (the TD-3 is silent there).
      steps.push({ pitch: DEFAULT_PITCH, gate: "rest", accent: false, slide: false, locked: false });
    }
  }
  // In the app, the slide of a tied note is on its last step.
  for (let i = 0; i < 15; i++) {
    if (steps[i + 1].gate === "tie" && i + 1 !== length) steps[i].slide = false;
  }
  return sanitizePattern({ group, pattern: patternIdx, length, triplet: Boolean(payload[97] & 0x01), steps });
}

// ---------------- Framed SysEx Builders & Parsers (Include F0..F7 for WebMIDI) ----------------

export function sysexHeader(modelId = TD3_DEFAULT_MODEL_ID) {
  return [0xf0, 0x00, 0x20, 0x32, 0x00, 0x01, modelId & 0x7f];
}

export function buildGetProductName(modelId = TD3_DEFAULT_MODEL_ID) {
  return new Uint8Array([...sysexHeader(modelId), CMD_GET_PRODUCT_NAME, 0xf7]);
}

export function buildGetFirmware(modelId = TD3_DEFAULT_MODEL_ID) {
  return new Uint8Array([...sysexHeader(modelId), CMD_GET_FIRMWARE, 0x00, 0xf7]);
}

export function buildGetConfig(modelId = TD3_DEFAULT_MODEL_ID) {
  return new Uint8Array([...sysexHeader(modelId), CMD_GET_CONFIG, 0xf7]);
}

export function buildGetPattern(group, pattern, modelId = TD3_DEFAULT_MODEL_ID) {
  return new Uint8Array([...sysexHeader(modelId), CMD_GET_PATTERN, group & 0x03, pattern & 0x0f, 0xf7]);
}

export function buildPutPattern(pat, modelId = TD3_DEFAULT_MODEL_ID) {
  return new Uint8Array([
    ...sysexHeader(modelId),
    CMD_PUT_PATTERN,
    pat.group & 0x03,
    pat.pattern & 0x0f,
    0x00,
    0x01,
    ...encodePatternPayload(pat),
    0xf7,
  ]);
}

export function buildConfigSetMessages(cfg, modelId = TD3_DEFAULT_MODEL_ID) {
  const h = sysexHeader(modelId);
  const c = defaultConfig(cfg);
  return [
    new Uint8Array([...h, CMD_SET_MIDI_CHANNELS, 0x01, c.midi_out_channel, c.midi_in_channel, 0xf7]),
    new Uint8Array([...h, CMD_SET_TRANSPOSE, Math.max(0, Math.min(24, c.midi_transpose + 12)), 0xf7]),
    new Uint8Array([...h, CMD_SET_PITCH_BEND, c.pitch_bend_range, 0x00, 0xf7]),
    new Uint8Array([...h, CMD_SET_KEY_PRIORITY, c.key_priority, 0xf7]),
    new Uint8Array([...h, CMD_SET_MULTI_TRIGGER, c.multi_trigger ? 1 : 0, 0x00, 0xf7]),
    new Uint8Array([...h, CMD_SET_CLOCK_POLARITY, c.clock_polarity, 0xf7]),
    new Uint8Array([...h, CMD_SET_CLOCK_RATE, c.clock_rate === 8 ? 3 : c.clock_rate, 0xf7]),
    new Uint8Array([...h, CMD_SET_CLOCK_SOURCE, c.clock_source, 0xf7]),
    new Uint8Array([...h, CMD_SET_ACCENT_VEL, c.accent_velocity, 0xf7]),
  ];
}

export function isTD3SysEx(bytes) {
  if (!bytes || bytes.length < 9) return false;
  const off = bytes[0] === 0xf0 ? 1 : 0;
  return (
    bytes[off] === 0x00 &&
    bytes[off + 1] === 0x20 &&
    bytes[off + 2] === 0x32 &&
    bytes[off + 3] === 0x00 &&
    bytes[off + 4] === 0x01
  );
}

export function parsePatternSysEx(bytes) {
  if (!isTD3SysEx(bytes)) return null;
  const off = bytes[0] === 0xf0 ? 1 : 0;
  if (bytes.length < off + 121 || bytes[off + 6] !== CMD_PUT_PATTERN) return null;
  const group = bytes[off + 7] & 0x03;
  const patIdx = bytes[off + 8] & 0x0f;
  return decodePatternPayload(bytes.slice(off + 11, off + 11 + PATTERN_PAYLOAD_LEN), group, patIdx);
}

export function parseConfigSysEx(bytes) {
  if (!isTD3SysEx(bytes)) return null;
  const off = bytes[0] === 0xf0 ? 1 : 0;
  if (bytes.length < off + 17 || bytes[off + 6] !== CMD_CONFIG_RESP) return null;
  return defaultConfig({
    midi_out_channel: bytes[off + 7] & 0x0f,
    midi_in_channel: bytes[off + 8] & 0x0f,
    midi_transpose: bytes[off + 9] - 12,
    pitch_bend_range: bytes[off + 10],
    key_priority: bytes[off + 11],
    multi_trigger: Boolean(bytes[off + 12]),
    clock_polarity: bytes[off + 13],
    clock_rate: bytes[off + 14] === 3 ? 8 : bytes[off + 14], // 48 PPQ reads as 3 or 8
    clock_source: bytes[off + 15],
    accent_velocity: bytes[off + 16],
  });
}

export function parseProductNameSysEx(bytes) {
  if (!isTD3SysEx(bytes)) return null;
  const off = bytes[0] === 0xf0 ? 1 : 0;
  if (bytes[off + 6] !== CMD_PRODUCT_NAME_RESP) return null;
  const end = bytes[bytes.length - 1] === 0xf7 ? bytes.length - 1 : bytes.length;
  let out = "";
  for (let i = off + 7; i < end; i++) {
    if (bytes[i] >= 32 && bytes[i] <= 126) out += String.fromCharCode(bytes[i]);
  }
  return out.trim() || null;
}

export function parseFirmwareSysEx(bytes) {
  if (!isTD3SysEx(bytes)) return null;
  const off = bytes[0] === 0xf0 ? 1 : 0;
  if (bytes[off + 6] !== CMD_FIRMWARE_RESP) return null;
  const end = bytes[bytes.length - 1] === 0xf7 ? bytes.length - 1 : bytes.length;
  const body = Array.from(bytes.slice(off + 7, end));
  if (body.some((b) => b >= 48 && b <= 57) && body.every((b) => (b >= 32 && b <= 126) || b === 0)) {
    return body.filter((b) => b >= 32 && b <= 126).map((b) => String.fromCharCode(b)).join("").trim();
  }
  if (body.length >= 4 && body[0] === 0) return body.slice(1, 4).join(".");
  return body.slice(0, 3).join(".");
}

// ---------------- SynthTribe .seq & Raw .syx File Codecs ----------------

function encodeUtf16BE(str) {
  const out = [];
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    out.push((code >> 8) & 0xff, code & 0xff);
  }
  return out;
}

function uint32BE(n) {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

export function encodeSeqFile(pat, deviceModel = "TD-3", version = "1.3.7") {
  const devBytes = encodeUtf16BE(deviceModel);
  const verBytes = encodeUtf16BE(version + "\x00");
  const verLenField = version.length * 2;
  const payload = encodePatternPayload(pat);
  return new Uint8Array([
    ...SEQ_MAGIC,
    ...uint32BE(devBytes.length),
    ...devBytes,
    ...uint32BE(verLenField),
    ...verBytes,
    0x00, 0x70, 0x00, 0x00,
    ...payload,
  ]);
}

export function decodeSeqFile(bytes, group = 0, patternIdx = 0) {
  if (!bytes || bytes.length < PATTERN_PAYLOAD_LEN + 8) {
    throw new Error("Invalid .seq file (too small)");
  }
  const payload = bytes.slice(bytes.length - PATTERN_PAYLOAD_LEN);
  return decodePatternPayload(payload, group, patternIdx);
}

export function encodeSyxPatterns(patterns, modelId = TD3_DEFAULT_MODEL_ID) {
  const frames = patterns.map((p) => buildPutPattern(p, modelId));
  const total = frames.reduce((s, f) => s + f.length, 0);
  const merged = new Uint8Array(total);
  let pos = 0;
  for (const f of frames) {
    merged.set(f, pos);
    pos += f.length;
  }
  return merged;
}

export function decodeSyxPatterns(bytes) {
  const out = [];
  let i = 0;
  while (i < bytes.length) {
    if (bytes[i] === 0xf0) {
      let end = i + 1;
      while (end < bytes.length && bytes[end] !== 0xf7) end++;
      if (end >= bytes.length) break;
      const parsed = parsePatternSysEx(bytes.slice(i, end + 1));
      if (parsed) out.push(parsed);
      i = end + 1;
    } else {
      i++;
    }
  }
  return out;
}

// ---------------- Standard MIDI File (.mid) Export / Import ----------------

function encodeVLQ(val) {
  let v = Math.max(0, Math.trunc(val));
  const bytes = [v & 0x7f];
  v >>>= 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  return bytes;
}

export function exportPatternToMidi(pat, bpm = 128, midiOffset = 12, accVel = 115, normVel = 80) {
  const tpb = 480;
  const stepTicks = pat.triplet ? 160 : 120;
  const events = [];
  const len = pat.length || 16;

  let i = 0;
  while (i < len) {
    const st = pat.steps[i];
    if (st.gate === "rest" || (st.gate === "tie" && i > 0)) {
      i++;
      continue;
    }
    let span = 1;
    let hasSlide = st.slide;
    while (i + span < len && pat.steps[i + span].gate === "tie") {
      if (pat.steps[i + span].slide) hasSlide = true;
      span++;
    }
    const note = Math.max(0, Math.min(127, st.pitch + midiOffset));
    const vel = st.accent ? accVel : normVel;
    const startTick = i * stepTicks;
    const durTicks = hasSlide
      ? Math.round(span * stepTicks + Math.max(10, stepTicks * 0.15))
      : Math.round((span - 1) * stepTicks + Math.max(20, stepTicks * 0.55));
    events.push({ tick: startTick, order: 1, bytes: [0x90, note, vel] });
    events.push({ tick: startTick + durTicks, order: 0, bytes: [0x80, note, 0] });
    i += span;
  }
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);

  const track = [];
  const mpq = Math.round(60000000 / Math.max(40, Math.min(240, bpm)));
  track.push(0x00, 0xff, 0x51, 0x03, (mpq >> 16) & 0xff, (mpq >> 8) & 0xff, mpq & 0xff);

  let prev = 0;
  for (const ev of events) {
    track.push(...encodeVLQ(Math.max(0, ev.tick - prev)), ...ev.bytes);
    prev = ev.tick;
  }
  track.push(0x00, 0xff, 0x2f, 0x00);

  const header = [
    0x4d, 0x54, 0x68, 0x64, ...uint32BE(6),
    0x00, 0x00, 0x00, 0x01, (tpb >> 8) & 0xff, tpb & 0xff,
    0x4d, 0x54, 0x72, 0x6b, ...uint32BE(track.length),
  ];
  return new Uint8Array([...header, ...track]);
}

export function importPatternFromMidi(bytes, group = 0, patternIdx = 0, midiOffset = 12, accThresh = 96) {
  if (!bytes || bytes.length < 18 || bytes[0] !== 0x4d || bytes[1] !== 0x54) {
    throw new Error("Invalid Standard MIDI file");
  }
  const tpb = Math.max(1, (bytes[12] << 8) | bytes[13]);
  const stepTicks = tpb / 4;
  const active = new Map();
  const notes = [];

  let pos = 14;
  while (pos + 8 <= bytes.length) {
    const isTrk = bytes[pos] === 0x4d && bytes[pos + 1] === 0x54 && bytes[pos + 2] === 0x72 && bytes[pos + 3] === 0x6b;
    const trkLen = ((bytes[pos + 4] << 24) | (bytes[pos + 5] << 16) | (bytes[pos + 6] << 8) | bytes[pos + 7]) >>> 0;
    pos += 8;
    const end = Math.min(bytes.length, pos + trkLen);
    if (!isTrk) {
      pos = end;
      continue;
    }
    let tick = 0;
    let running = 0;
    while (pos < end) {
      let delta = 0;
      while (pos < end) {
        const b = bytes[pos++];
        delta = (delta << 7) | (b & 0x7f);
        if ((b & 0x80) === 0) break;
      }
      tick += delta;
      if (pos >= end) break;
      let status = bytes[pos];
      if (status & 0x80) {
        pos++;
        if (status < 0xf0) running = status;
      } else {
        status = running;
      }
      const hi = status & 0xf0;
      if (status === 0xff) {
        pos++; // meta type
        let ml = 0;
        while (pos < end) {
          const b = bytes[pos++];
          ml = (ml << 7) | (b & 0x7f);
          if ((b & 0x80) === 0) break;
        }
        pos += ml;
      } else if (status === 0xf0 || status === 0xf7) {
        let sl = 0;
        while (pos < end) {
          const b = bytes[pos++];
          sl = (sl << 7) | (b & 0x7f);
          if ((b & 0x80) === 0) break;
        }
        pos += sl;
      } else if (hi === 0x90 || hi === 0x80) {
        const note = bytes[pos++] ?? 0;
        const vel = bytes[pos++] ?? 0;
        if (hi === 0x90 && vel > 0) {
          active.set(note, { start: tick, vel });
        } else if (active.has(note)) {
          const rec = active.get(note);
          active.delete(note);
          notes.push({ start: rec.start, end: Math.max(rec.start + 1, tick), note, vel: rec.vel });
        }
      } else if (hi === 0xc0 || hi === 0xd0) {
        pos += 1;
      } else {
        pos += 2;
      }
    }
    pos = end;
  }

  if (notes.length === 0) return emptyPattern(group, patternIdx);
  notes.sort((a, b) => a.start - b.start);
  const firstBar = Math.floor(notes[0].start / (tpb * 4)) * (tpb * 4);
  const steps = Array.from({ length: 16 }, () => ({ pitch: DEFAULT_PITCH, gate: "rest", accent: false, slide: false, locked: false }));

  for (let idx = 0; idx < notes.length; idx++) {
    const n = notes[idx];
    const si = Math.round((n.start - firstBar) / stepTicks);
    if (si < 0 || si >= 16) continue;
    const pitch = clampPitch(n.note - midiOffset);
    const durSteps = (n.end - n.start) / stepTicks;
    const accent = n.vel >= accThresh;
    const slide = idx + 1 < notes.length && n.end > notes[idx + 1].start + 2;
    steps[si] = { pitch, gate: "note", accent, slide, locked: false };

    const tieSpan = Math.floor(durSteps - 0.15);
    for (let t = 1; t <= tieSpan; t++) {
      if (si + t < 16 && steps[si + t].gate === "rest") {
        steps[si + t] = { pitch, gate: "tie", accent: false, slide: false, locked: false };
      }
    }
  }
  return sanitizePattern({ group, pattern: patternIdx, length: 16, triplet: false, steps });
}
