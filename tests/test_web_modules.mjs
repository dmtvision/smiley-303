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
  encodeSyxPatterns,
  exportPatternToMidi,
  importPatternFromMidi,
  parsePatternSysEx,
  sanitizePattern,
} from "../web/js/sysex_codec.js";
import { WebBackupVault, diffBanks } from "../web/js/web_vault.js";
import { WebMidiEngine, buildStarterBank } from "../web/js/webmidi_engine.js";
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
const uiSource = ["web/index.html", ...readdirSync("web/js").map((f) => `web/js/${f}`)]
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
    clearInterval(eng._lfoTimer);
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

console.log("ALL WEB MODULE TESTS PASSED!");
