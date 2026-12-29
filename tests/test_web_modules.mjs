/**
 * Automated Node.js unit tests for the Standalone Static Web Edition (web/js/*):
 * - Verifies TD-3 / TD-3-MO SysEx bitmasks, 123-byte frames, 146-byte .seq, .syx, and .mid roundtrips
 * - Verifies all 12 acid genres, 8-variation arc, locked steps, and lane rotation
 * - Verifies Vault diffing & prototype-pollution resistance on untrusted .303bak imports
 */

import assert from "node:assert/strict";
import {
  GENRES,
  generatePattern,
  generateVariationArc,
  invertPatternPitch,
  rotateLane,
} from "../web/js/acid_gen.js";
import {
  buildPutPattern,
  decodeNibbleBitmask,
  decodeSeqFile,
  decodeSyxPatterns,
  encodeNibbleBitmask,
  encodeSeqFile,
  emptyPattern,
  encodeSyxPatterns,
  exportPatternToMidi,
  importPatternFromMidi,
  parsePatternSysEx,
  sanitizePattern,
  allSlotIds,
} from "../web/js/sysex_codec.js";
import { LocalWebBackend } from "../web/js/local_backend.js";
import { WebBackupVault, diffBanks } from "../web/js/web_vault.js";
import { WebMidiEngine, buildStarterBank } from "../web/js/webmidi_engine.js";
import { Td3Link } from "../web/js/td3_link.js";
import { drumHits } from "../web/js/audio_engine.js";
import { applyToStep, continuousMods, wave } from "../web/js/mod_core.js";
import { HELP_TEXT, SHORTCUTS } from "../web/js/help_text.js";
import { readFileSync, readdirSync } from "node:fs";

// 1. Bitmask verification against 303patterns.com examples
assert.deepEqual(encodeNibbleBitmask(new Array(16).fill(true)), [0x0f, 0x0f, 0x0f, 0x0f]);
const b1 = new Array(16).fill(true);
b1[0] = false;
assert.deepEqual(encodeNibbleBitmask(b1), [0x0f, 0x0e, 0x0f, 0x0f]);
assert.deepEqual(decodeNibbleBitmask([0x0f, 0x0e, 0x0f, 0x0f]), b1);

const b2 = new Array(16).fill(true);
b2[0] = false;
for (const idx of [12, 13, 14, 15]) b2[idx] = false;
assert.deepEqual(encodeNibbleBitmask(b2), [0x0f, 0x0e, 0x00, 0x0f]);

// 2. SysEx 123-byte roundtrip + 146-byte .seq + .syx + .mid
const pat = generatePattern({ genre: "acid_techno", root_note: "F", seed: 1234, group: 2, pattern_idx: 10 });
const frame = buildPutPattern(pat);
assert.equal(frame.length, 123);
assert.equal(frame[0], 0xf0);
assert.equal(frame[122], 0xf7);
const decoded = parsePatternSysEx(frame);
assert.ok(decoded);
assert.equal(decoded.signature, pat.signature);

const seqTd3 = encodeSeqFile(pat, "TD-3", "1.3.7");
assert.equal(seqTd3.length, 146);
assert.equal(decodeSeqFile(seqTd3, 2, 10).signature, pat.signature);

const syxBlob = encodeSyxPatterns([pat]);
assert.equal(decodeSyxPatterns(syxBlob).length, 1);

const midBytes = exportPatternToMidi(pat, 138, 12, 115, 78);
assert.equal(midBytes[0], 0x4d); // 'M'
const midIn = importPatternFromMidi(midBytes, 2, 10, 12, 96);
assert.equal(midIn.empty, false);

// 3. All 12 genres + Psytrance kick pocket + 8-variation arc + transforms
assert.equal(Object.keys(GENRES).length, 12);
for (const key of Object.keys(GENRES)) {
  const gp = generatePattern({ genre: key, seed: 42 });
  assert.equal(gp.empty, false, `Genre ${key} must not be empty`);
}
const psy = generatePattern({ genre: "psytrance_rolling", length: 16, seed: 99 });
for (const s of [0, 4, 8, 12]) assert.equal(psy.steps[s].gate, "rest");

const arc = generateVariationArc({ genre: "acid_house", root_note: "A", group: 0, section: "A", seed: 77 });
assert.equal(arc.length, 8);
assert.ok(new Set(arc.map((p) => p.signature)).size >= 5);

const testPat = sanitizePattern({
  length: 8,
  steps: Array.from({ length: 16 }, (_, i) => ({
    pitch: 24 + (i % 8),
    gate: i < 8 ? "note" : "rest",
    accent: i === 0,
    slide: false,
    locked: false,
  })),
});
assert.equal(invertPatternPitch(testPat).steps[0].pitch, 31);
assert.equal(rotateLane(testPat, "accent", 2).steps[2].accent, true);
assert.equal(rotateLane(testPat, "accent", 2).steps[0].pitch, 24);

// 4. Vault diffing + prototype-pollution safety on .303bak import
const vault = new WebBackupVault();
const bank = buildStarterBank();
const snap = await vault.createSnapshot(bank, { label: "Test Snap" });
assert.ok(snap.id);

const maliciousJson = JSON.stringify({
  format: "SMILEY-303-BACKUP",
  version: 1,
  label: "Untrusted <script>alert(1)</script>",
  __proto__: { polluted: true },
  bank: bank,
});
const imported = vault.import303BakText(maliciousJson);
assert.equal(({}).polluted, undefined, "Prototype must not be polluted!");
assert.equal(diffBanks(bank, imported.bank).total_changed, 0);

// Every "#id" tooltip in help_text.js must point at a control that exists in the UI templates.
const uiSource = ["web/index.html", ...readdirSync("web/js").filter((f) => f.endsWith(".js")).map((f) => `web/js/${f}`)]
  .map((f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8"))
  .join("\n");
for (const selector of Object.keys(HELP_TEXT)) {
  for (const id of selector.match(/#[\w-]+/g) || []) {
    assert.ok(uiSource.includes(`id="${id.slice(1)}"`), `help_text.js: no element with ${id}`);
  }
}
assert.ok(SHORTCUTS.length >= 5);

// Live MIDI: never send a Note On for a note that is already held, and release everything on stop
// (a note left held on the TD-3 made it go silent: every following note became a legato slide).
function checkBalanced(sent, label) {
  const held = new Map();
  for (const [status, note, vel] of sent) {
    const kind = status & 0xf0;
    if (kind === 0x90 && vel > 0) {
      assert.ok(!held.get(note), `${label}: Note On ${note} sent while already held`);
      held.set(note, true);
    } else if (kind === 0x80 || kind === 0x90) {
      held.set(note, false);
    }
  }
  assert.ok(![...held.values()].some(Boolean), `${label}: notes left held after stop`);
}
for (const genre of ["acid_techno", "acid_house", "psytrance_rolling"]) {
  for (let seed = 0; seed < 40; seed++) {
    const eng = new WebMidiEngine(() => {});
    clearInterval(eng._modTimer);
    const sent = [];
    eng.outPort = { send: (bytes) => sent.push(bytes) };
    eng.simulated = false;
    eng.outputMode = "midi";
    const p = generatePattern({ genre, root_note: "A", seed });
    eng.playing = true;
    for (let loop = 0; loop < 2; loop++) {
      for (let i = 0; i < p.length; i++) eng._fireStep(p, i, 110, 0);
    }
    eng.stop();
    checkBalanced(sent, `${genre} seed ${seed}`);
  }
}

// LIVE MOD: same values as the desktop edition (tests/test_modulation.py reads the same file).
const near = (a, b, label) => assert.ok(Math.abs(a - b) < 1e-4, `${label}: ${a} instead of ${b}`);
const modValues = JSON.parse(readFileSync(new URL("./modulation_values.json", import.meta.url), "utf8"));
for (const [shape, cycles, seed, want] of modValues.waves) near(wave(shape, cycles, seed), want, `${shape} at ${cycles}`);
for (const [lfos, bars, want] of modValues.continuous) {
  const got = continuousMods(lfos, bars);
  assert.deepEqual(Object.keys(got), Object.keys(want));
  for (const k of Object.keys(want)) near(got[k], want[k], k);
}
for (const [lfos, bars, pitch, accent, [wantPitch, wantAccent, wantGate]] of modValues.steps) {
  const got = applyToStep(lfos, bars, pitch, accent);
  assert.deepEqual([got.pitch, got.accent], [wantPitch, wantAccent]);
  near(got.gate, wantGate, "gate");
}

// LFOs on octave and note length leave no stuck note; pitch and cutoff go back when they stop.
{
  const eng = new WebMidiEngine(() => {});
  clearInterval(eng._modTimer);
  const sent = [];
  eng.outPort = { send: (bytes) => sent.push(bytes) };
  eng.simulated = false;
  const tick = () => {
    eng._modLastTick = 0;
    eng._modTime = performance.now() - 50;
    eng._tickMod();
  };
  tick();
  assert.equal(sent.length, 0, "nothing is sent before modulation is used");
  eng.setMod([{ on: true, target: "octave", shape: "random", rate: 1 / 16, depth: 100 }, { on: true, target: "gate", depth: 100 }]);
  eng.playing = true;
  const p = generatePattern({ genre: "acid_techno", root_note: "A", seed: 5 });
  for (let i = 0; i < p.length * 8; i++) {
    eng._modBars = i / 16;
    eng._fireStep(p, i % p.length, 110, 0);
  }
  eng.stop();
  checkBalanced(sent, "LFO on octave and length");
  eng.setCC74(80);
  eng.setMod([{ target: "pitch", rate: 0.25 }, { target: "cutoff", rate: 0.5, depth: 50 }]);
  for (let i = 0; i < 40; i++) tick();
  const bends = sent.filter((b) => b[0] === 0xe0).map((b) => b[1] + b[2] * 128 - 8192);
  assert.ok(Math.min(...bends) === -8191 && Math.max(...bends) === 8191);
  eng.setMod([{ on: false }, { on: false }]);
  tick();
  assert.deepEqual(sent.filter((b) => b[0] === 0xe0).at(-1), [0xe0, 0, 64]);
  assert.equal(sent.filter((b) => b[0] === 0xb0 && b[1] === 74).at(-1)[2], 80);
}

// 909 drums, one bar as text: K kick, C clap, o open hat, x closed hat. Triplets have 3 steps per beat.
const bar = (mode, triplet) => Array.from({ length: triplet ? 12 : 16 }, (_, i) => {
  const { kick, clap, hat } = drumHits(mode, i, triplet);
  return (kick ? "K" : "") + (clap ? "C" : "") + (hat ? (hat.open ? "o" : "x") : "") || "-";
}).join(" ");
assert.equal(bar("kick", false), "K - - - K - - - K - - - K - - -");
assert.equal(bar("house", false), "K x o x KC x o x K x o x KC x o x");
assert.equal(bar("techno", false), "Kx x o x KCx x o x Kx x o x KCx x o x");
assert.equal(bar("electro", false), "Kx - x - Cx - Kx x x - Kx - Cx - o x");
assert.equal(bar("break", false), "Kx - x - Cx - Kx x x - Kx - Cx - Ko x");
assert.equal(bar("kick", true), "K - - K - - K - - K - -");
assert.equal(bar("house", true), "K x o KC x o K x o KC x o");
assert.equal(bar("techno", true), "Kx x o KCx x o Kx x o KCx x o");
assert.equal(bar("electro", true), "Kx - x Cx x Kx x - Kx Cx x o");
assert.equal(bar("break", true), "Kx - x Cx x Kx x - Kx Cx x Ko");
assert.equal(bar("off", true), "- - - - - - - - - - - -");

// MIDI clock is always 24 pulses per beat, whatever the pattern: a triplet step lasts 8 of them.
for (const [triplet, stepsPerBeat] of [[false, 4], [true, 3]]) {
  const eng = new WebMidiEngine(() => {});
  clearInterval(eng._modTimer);
  const clocks = [];
  eng.outPort = { send: (bytes, when) => bytes[0] === 0xf8 && clocks.push(when) };
  Object.assign(eng, { simulated: false, outputMode: "synth", sendMidiClock: true, playing: true, bpm: 120 });
  eng.livePattern = sanitizePattern({ length: 12, triplet, steps: testPat.steps });
  eng._nextStepTime = performance.now();
  eng._schedulerTick();
  assert.equal(clocks.length, 24 / stepsPerBeat);
  near(clocks[1] - clocks[0], 500 / 24, "time between two clock pulses");
}

// Nothing the user made may be lost silently (same rules as tests/test_safety.py).
const backend = new LocalWebBackend(() => {});
await backend.init();
const call = (path, body, method = "POST") => backend.handle(path, { method, body: JSON.stringify(body) });
const sigs = () => JSON.stringify(allSlotIds().map((s) => backend.bank.patterns[s].signature));

// A cancelled pull changes nothing.
const sigsBefore = sigs();
const cancelledPull = backend.handle("/api/hardware/pull-all", { method: "POST" });
setTimeout(() => backend.engine.cancelTransfer(), 40);
await assert.rejects(cancelledPull, /not changed/);
assert.equal(sigs(), sigsBefore);

// A push first saves what the TD-3 held, but not again for content this app wrote itself.
const deviceRiff = sanitizePattern({ ...testPat }, 0, 0);
backend.engine.simBank.patterns["1A1"] = deviceRiff;
let pushRes = await call("/api/hardware/push-slots", { slot_ids: ["1A1"], auto_snapshot: false, backup_device: true });
const savedDevice = await backend.vault.getSnapshot(pushRes.device_snapshot.id);
assert.equal(savedDevice.bank.patterns["1A1"].signature, deviceRiff.signature);
await call("/api/transform", { slot_id: "1A1", op: "transpose", semitones: 1 });
pushRes = await call("/api/hardware/push-slots", { slot_ids: ["1A1"], auto_snapshot: false, backup_device: true });
assert.equal(pushRes.device_snapshot, null);

// Edits are heard in a running chain; several slots can be put back at once.
await call("/api/transport", { chain: ["1A1", "1A2"] });
const old2 = structuredClone(backend.bank.patterns["1A2"]);
await call("/api/transform", { slot_id: "1A2", op: "transpose", semitones: 3 });
assert.equal(backend.engine.patternChain[1].signature, backend.bank.patterns["1A2"].signature);
await call("/api/bank/slots", { patterns: [old2] }, "PUT");
assert.equal(backend.bank.patterns["1A2"].signature, old2.signature);

// Unplugging the TD-3: status and push both say so, and it reconnects when plugged back in.
const unplugEvents = [];
backend.engine.onEvent = (ev) => unplugEvents.push(ev);
const tdOut = { id: "o1", name: "TD-3-MO", type: "output", state: "connected", send() {} };
Object.assign(backend.engine, { simulated: false, connected: true, outPort: tdOut, outPortName: "TD-3-MO", sysexPacingMs: 20 });
tdOut.send = (bytes) => { if (bytes[0] === 0xf0) tdOut.state = "disconnected"; }; // cable pulled right after the first write
await assert.rejects(call("/api/hardware/push-slots", { slot_ids: ["1A1", "1A2"] }), /1 of 2 slot/);
backend.engine._onPortChange(tdOut);
assert.equal(backend.engine.getStatus().connected, false);
assert.ok(unplugEvents.some((ev) => ev.type === "notice" && ev.error));
let reconnectedTo = null;
backend.engine.connect = async (want) => ((reconnectedTo = want.out_port), { connected: true, device_model: "TD-3-MO" });
backend.engine._onPortChange({ ...tdOut, id: "o2", state: "connected" });
await new Promise((r) => setTimeout(r, 800));
assert.equal(reconnectedTo, "TD-3-MO");

// The TD-3 stores notes one after the other: ties and rests take no entry in the pitch list.
{
  const steps = [["rest"], ["note", 30, true], ["tie"], ["tie", 24, false, true], ["note", 41], ["rest"]].map(
    ([gate, pitch = 24, accent = false, slide = false]) => ({ gate, pitch, accent, slide })
  );
  const packed = sanitizePattern({ length: 6, steps });
  const data = [...buildPutPattern(packed)].slice(12, 122);
  assert.deepEqual(Array.from({ length: 3 }, (_, i) => data[i * 2] * 16 + data[i * 2 + 1]), [30, 41, 24]);
  assert.deepEqual([data[33], data[35], data[65], data[67]], [1, 0, 1, 0]); // accent and slide of the first note
  const back = parsePatternSysEx(buildPutPattern(packed));
  assert.deepEqual(back.steps.slice(0, 6).map((st) => st.gate), ["rest", "note", "tie", "tie", "note", "rest"]);
  assert.equal(back.signature, packed.signature);
}

// A TD-3 on USB: what the screen says is what the machine holds, and PLAY reaches it.
{
  const memory = new Map();
  const notes = [];
  let refuse = false;
  const input = { id: "i", name: "TD-3-MO", type: "input", state: "connected", onmidimessage: null };
  const output = { id: "o", name: "TD-3-MO", type: "output", state: "connected" };
  const head = [0xf0, 0, 0x20, 0x32, 0, 1, 0x0a];
  output.send = (bytes) => {
    if ((bytes[0] & 0xf0) === 0x90) notes.push(bytes[1]);
    if (bytes[0] !== 0xf0) return;
    const key = `${bytes[8]},${bytes[9]}`;
    let reply = null;
    if (bytes[7] === 0x06) reply = [...head, 0x07, 0x54, 0x44, 0x2d, 0x33, 0, 0xf7];
    if (bytes[7] === 0x08) reply = [...head, 0x09, 0, 2, 0, 1, 0xf7];
    if (bytes[7] === 0x75) reply = [...head, 0x76, 0, 0, 0x0c, 2, 2, 0, 1, 1, 1, 0x60, 0xf7];
    if (bytes[7] === 0x77) reply = memory.get(key) || buildPutPattern(emptyPattern(bytes[8], bytes[9]));
    if (bytes[7] === 0x78) {
      if (!refuse) memory.set(key, bytes);
      reply = [...head, 0x01, 0, refuse ? 1 : 0, 0xf7];
    }
    if (reply) queueMicrotask(() => input.onmidimessage({ data: Uint8Array.from(reply) }));
  };
  const access = { inputs: new Map([["i", input]]), outputs: new Map([["o", output]]) };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { requestMIDIAccess: async () => access } });

  const web = new LocalWebBackend(() => {});
  await web.init();
  const api = async (path, opts = {}) => web.handle(path, opts);
  const boot = await api("/api/bootstrap");
  const toasts = [];
  const app = {
    state: { status: boot.status, ports: boot.ports, bank: boot.bank, activeSlot: "1A1", chain: [] },
    api, audio: { silence() {} }, seqView: { updateSyncBar() {} }, hwDrawer: { open() {} },
    getActivePattern: () => app.state.bank.patterns["1A1"], flushEdits: async () => {}, renderAll() {},
    toast: (m) => toasts.push(m), syncTopbar: () => app.link.watch(), togglePlay: async () => {},
  };
  app.link = new Td3Link(app);
  app.link.adopt(boot);
  app.syncTopbar();
  assert.match(app.link.cardHTML("1A1"), /NO TD-3/); // the simulator must not look like a machine

  await app.link.autoConnect();
  while (app.link.checking) await new Promise((r) => setTimeout(r, 5));
  assert.equal(app.state.status.simulated, false);
  assert.equal(app.state.status.firmware, "2.0.1");
  assert.equal(app.link.slotState("1A1"), "empty"); // nothing is on this machine yet
  assert.match(app.link.cardHTML("1A1"), /NOT WRITTEN/);

  assert.equal(await app.link.readyToPlay(), true);
  await api("/api/transport", { method: "POST", body: JSON.stringify({ action: "play", output_mode: "midi" }) });
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(notes.length > 0, "PLAY sends notes to the TD-3");
  assert.equal(memory.size, 0, "PLAY writes nothing");
  await api("/api/transport", { method: "POST", body: JSON.stringify({ action: "stop" }) });

  await app.link.write("1A1");
  assert.equal(app.link.slotState("1A1"), "written");
  assert.equal(memory.size, 1);

  // Someone else's pattern in 1A2: writing asks first, and CANCEL changes nothing.
  memory.set("0,1", buildPutPattern(sanitizePattern({ ...testPat }, 0, 1)));
  await app.link.check();
  assert.equal(app.link.slotState("1A2"), "differs");
  app.link._ask = async (title) => (toasts.push(title), null);
  await app.link.write("1A2");
  assert.match(toasts.at(-1), /REPLACE 1A2/);
  assert.equal(app.link.slotState("1A2"), "differs");
  app.link._ask = async () => "ok";
  await app.link.write("1A2");
  assert.equal(app.link.slotState("1A2"), "written");

  // Empty in the app, a pattern on the TD-3: never shown as something of yours that is not written.
  const free = Object.keys(app.state.bank.patterns).sort().find((sid) => app.link.slotState(sid) === "blank");
  memory.set(`${Number(free[0]) - 1},${(free[1] === "B" ? 8 : 0) + Number(free[2]) - 1}`, buildPutPattern(sanitizePattern({ ...testPat }, Number(free[0]) - 1, (free[1] === "B" ? 8 : 0) + Number(free[2]) - 1)));
  await app.link.check();
  assert.equal(app.link.slotState(free), "only");
  assert.equal(app.link.isUnsent(free), false);
  assert.match(app.link.cardHTML(free), /ONLY ON THE TD-3.*LOAD IT IN THE APP/s);

  refuse = true;
  await assert.rejects(api("/api/hardware/push-slots", { method: "POST", body: JSON.stringify({ slot_ids: ["1A3"] }) }), /refused/);
  assert.equal(app.link.slotState("1A3"), "empty");

  // Without a TD-3, PLAY set to the TD-3 explains instead of staying silent.
  access.outputs.clear();
  access.inputs.clear();
  await app.link.connect();
  app.link._ask = async () => "app";
  assert.equal(app.state.status.output_mode, "midi");
  assert.equal(await app.link.readyToPlay(), true);
  assert.equal(app.state.status.output_mode, "synth");
  clearInterval(web.engine._modTimer);
}

// After a long freeze, playback goes on from now instead of firing every missed step at once.
const late = new WebMidiEngine(() => {});
clearInterval(late._modTimer);
clearInterval(backend.engine._modTimer);
let fired = 0;
late._fireStep = () => fired++;
late.playing = true;
late._nextStepTime = performance.now() - 60000;
late._schedulerTick();
assert.ok(fired <= 2, `${fired} steps fired at once`);

console.log("ALL WEB MODULE TESTS PASSED!");
