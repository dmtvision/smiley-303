/**
 * Help text (tooltips) for every control of the SMILEY-303 interface.
 *
 * One place to read what each button, slider and menu does. The text is applied as the
 * element's `title` (hover tooltip) and `aria-label`-free accessible description, and is
 * re-applied automatically whenever a view re-renders (see installHelpText()).
 *
 * Keys are CSS selectors. A tooltip already written in the HTML template is kept as is.
 * This file is shared verbatim by the desktop edition (frontend/) and the web edition (web/).
 */

export const HELP_TEXT = {
  // ---- Top bar --------------------------------------------------------------
  '.nav-tab[data-view="sequencer"]': "Edit one pattern: piano roll, 16-step grid, acid generator and transforms.",
  '.nav-tab[data-view="bank"]': "Overview of all 64 pattern slots (Groups 1-4 × Sections A/B × Patterns 1-8). Copy, import, pull from and push to the TD-3.",
  '.nav-tab[data-view="vault"]': "Backup history: every pull, push, import and manual backup is kept here. Compare and restore.",
  "#input-bpm": "Tempo in BPM (40-240). Type a value and press Enter.",
  '#output-mode-seg [data-mode="synth"]': "Hear the pattern on the app's own 303 synth only (computer speakers).",
  '#output-mode-seg [data-mode="midi"]': "Hear the pattern on the TD-3 only: the app sends it the notes live over USB, whether the pattern is written on it or not.",
  '#output-mode-seg [data-mode="both"]': "Hear the pattern on the app's own synth and on the TD-3 at the same time.",
  "#select-drums": "Built-in 909 drum loop played along with the pattern (software only, never sent to the TD-3).",
  "#drum-vol": "Volume of the built-in 909 drum loop.",
  "#btn-quick-backup": "Save a snapshot of all 64 patterns to the Vault now. The number shows how many slots changed since the last backup.",
  "#btn-cancel-transfer": "Stop the transfer that is running. A cancelled pull changes nothing; with a push, slots already written stay written.",
  "#btn-dismiss-banner": "Hide this message.",
  "#btn-help": "Quick guide and keyboard shortcuts (?).",
  "#link-github": "Source code, documentation and bug reports on GitHub (opens a new tab).",

  // ---- Sequencer: slot selection & pattern header -----------------------------
  "#seq-pat-name": "Name of this pattern (stored in the app and in backups; the TD-3 itself has no pattern names).",
  "#seq-len-select": "Pattern length in steps (1-16).",
  "#seq-export-select": "Download this pattern as a file: .seq (Behringer SynthTribe), .syx (raw SysEx) or .mid (standard MIDI file).",

  // ---- Acid generator ----------------------------------------------------------
  "#gen-root button": "Root note (key) of the generated line. Also used by QUANT and MUTATE.",
  "#gen-chaos": "How far the generator strays from the genre's typical line: low = tight and repetitive, high = wild.",
  "#btn-gen-tune": "Show or hide fine controls (density, accents, slides, octave jumps...) that override the genre defaults.",
  "#tr-density": "Share of steps that play a note (the rest are rests).",
  "#tr-accent": "Share of notes that get an accent.",
  "#tr-slide": "Share of notes that slide (glide) into the next one.",
  "#tr-oct": "How often notes jump up or down an octave.",
  "#tr-root": "How often the line comes back to the root note.",
  "#tr-euclid": "Spread this many notes evenly over the pattern (Euclidean rhythm). OFF = use the genre's rhythm.",
  "#btn-tune-reset": "Put the fine controls back to the selected genre's defaults (AUTO).",

  // ---- Step grid (per step) ----------------------------------------------------
  ".lock-btn": "Lock this step: GENERATE, MUTATE and CLEAR will not change it.",
  ".gate-btn": "Click to cycle NOTE (play) → TIE (hold the previous note) → REST (silence).",
  '.led-btn[data-act="accent"]': "Accent: play this step louder and brighter.",
  '.led-btn[data-act="slide"]': "Slide: glide from this note into the next one.",

  // ---- Transforms ----------------------------------------------------------------
  '[data-tx="transpose"][data-semi="-12"]': "Transpose the whole pattern down one octave (Shift+↓).",
  '[data-tx="transpose"][data-semi="12"]': "Transpose the whole pattern up one octave (Shift+↑).",
  '[data-tx="reverse"]': "Reverse: play the pattern backwards.",
  '[data-tx="invert"]': "Invert: mirror the melody (high notes become low and vice versa).",
  '[data-tx="quantize"]': "Quantize: move every note to the nearest note of the generator's key and scale.",
  '[data-tx="mutate"]': "Mutate: randomly change about 25% of the unlocked steps, staying in the generator's key and scale.",
  "#tx-lane-select button": "Which part of the pattern ROT and RND act on: pitch, gate (note/tie/rest), accent, slide or octave.",
  "#btn-clear-pat": "Turn every unlocked step into a rest (undo with Ctrl+Z).",

  // ---- Live chain ----------------------------------------------------------------
  "#btn-chain-add": "Add the slot being edited to the live chain (patterns played one after the other).",
  "#btn-chain-add-sec": "Add the 8 patterns of the current section to the live chain.",
  "#btn-chain-clear": "Empty the live chain: playback loops on the slot being edited again.",

  // ---- Side drawer: LIVE MOD & analog patch notes ----------------------------------
  "#cc74-slider": "Filter cutoff (CC 74): on the hardware, TD-3-MO only, added to its Cutoff knob (set that one low for the widest sweep). A cutoff LFO moves around this value.",
  '[data-lfo="0"] .mod-power': "Switch LFO 1 on or off (L).",
  '[data-lfo="1"] .mod-power': "Switch LFO 2 on or off (Shift+L).",
  ".mod-hold": "Switch this LFO only while you hold the button (on, or off if it was on).",
  ".mod-slider": "How strong the movement is.",
  '#patch-wave-seg [data-wave="saw"]': "Note for this pattern: sawtooth waveform. Also sets the software synth.",
  '#patch-wave-seg [data-wave="square"]': "Note for this pattern: square waveform. Also sets the software synth.",
  "#btn-patch-sub": "Note for this pattern: sub-oscillator on/off (modded units). Also sets the software synth.",
  "#btn-patch-dist": "Note for this pattern: distortion on/off. Also sets the software synth.",
  "#patch-muffler button": "Note for this pattern: muffler setting (modded units).",
  "#patch-asweep button": "Note for this pattern: accent sweep setting (modded units).",
  "#patch-notes": "Free notes for this pattern (knob positions, performance tips). Saved in backups.",

  // ---- Bank 64 -------------------------------------------------------------------
  "#bank-group-seg [data-gf]": "Show all 64 slots or only one group.",
  "#bank-pill-seg [data-pf]": "Show only some slots: used, modified since the last backup, not written on the TD-3, with accents, or in triplet mode.",
  "#bank-search": "Show only slots whose ID, name or genre contains this text.",
  "#btn-bank-push-sel": "Write the selected slots to the TD-3 (Ctrl/Shift+click cards to select). What the TD-3 held there is backed up first.",
  "#btn-bank-export-syx": "Download all 64 patterns as one .syx file.",
  "#btn-bank-clear-sel": "Erase the patterns in the selected slots (in the app only; nothing is written to the TD-3).",
  "[data-push-group]": "Write the 16 slots of this group to the TD-3. What it held there is backed up first.",
  ".slot-card": "Click: edit this slot · Ctrl/Shift+click: select · Double-click: open in Sequencer · Drag onto another slot: copy (hold Shift: swap).",

  // ---- Vault -----------------------------------------------------------------------
  "#btn-vault-new": "Save a snapshot of all 64 patterns now, with a name of your choice.",
  "#vault-edit-label": "Name of this backup.",
  "#vault-edit-notes": "Notes about this backup.",
  "#btn-vault-save-meta": "Save the name and notes of this backup.",
  "#btn-vault-dl-snap": "Download this backup as a .303bak file (works in both the desktop and web editions).",
  "#btn-vault-del-snap": "Delete this backup from the Vault (asks for confirmation).",
  "#btn-restore-picked": "Copy the picked slots from this backup into the app (click slots in the grid below to pick them). Nothing is written to the TD-3.",
  "#vault-restore-group": "Copy one whole group (16 slots) from this backup into the app. Nothing is written to the TD-3.",
  "#btn-restore-full-local": "Replace all 64 slots in the app with this backup. Nothing is written to the TD-3.",
  "[data-aud-slot]": "Listen to this slot from the backup without changing your current patterns.",

  // ---- Hardware drawer ---------------------------------------------------------------
  "#btn-hw-close": "Close this panel.",
  "#btn-hw-refresh-ports": "Look again for MIDI ports (after plugging in the TD-3).",
  "#hw-model": "Which machine you have. TD-3-MO adds the CC 74 filter control.",
  "#hw-mode": "Real Hardware talks to the TD-3 over USB. Virtual Simulator lets you try everything without a TD-3.",
  "#hw-in-port": "MIDI port the TD-3 answers on. Leave on Auto-detect unless you have several.",
  "#hw-out-port": "MIDI port used to send to the TD-3. Leave on Auto-detect unless you have several.",
  "#btn-hw-connect": "Connect with the settings above (or switch to the simulator).",
  "#btn-cfg-read": "Read the TD-3's global settings below from the machine.",
  "#btn-cfg-write": "Write the global settings below to the TD-3 (they are stored in the machine).",
  "#cfg-in-ch": "MIDI channel the TD-3 listens on.",
  "#cfg-out-ch": "MIDI channel the TD-3 sends on.",
  "#cfg-clk-src": "Where the TD-3 takes its tempo from: its own clock, MIDI DIN, USB, or the analog trigger input.",
  "#cfg-clk-rate": "Clock pulses per step/quarter for the trigger/sync input.",
  "#cfg-clk-pol": "Which edge of the trigger pulse advances the sequencer.",
  "#cfg-acc-vel": "Incoming MIDI notes with a velocity above this value are played accented.",
  "#cfg-key-prio": "Which note sounds when several MIDI keys are held.",
  "#cfg-multi-trig": "Single: legato notes slide like a real 303. Multi: every note retriggers the envelope.",
  "#cfg-pb": "Pitch-bend range in semitones.",
  "#cfg-trans": "Transpose incoming MIDI notes by this many semitones.",
  "#eng-swing": "Swing for live playback from the app (50% = straight). Not stored in the TD-3.",
  "#eng-pacing": "Pause between SysEx messages when writing patterns. Raise it if transfers fail.",
  "#eng-offset": "Octave shift applied to notes sent live over MIDI, so they match the TD-3's own pitch.",
  "#eng-clock-tx": "Send MIDI clock and start/stop with playback. Needed for HW 4B8 audition; keep OFF for live MIDI notes.",
  "#btn-eng-apply": "Apply the timing settings above (app only, nothing is written to the TD-3).",
};

/** Set the tooltip of every known control under `root` that does not already have one. */
export function applyHelpText(root = document) {
  for (const [selector, text] of Object.entries(HELP_TEXT)) {
    root.querySelectorAll(selector).forEach((el) => {
      if (!el.hasAttribute("title")) el.setAttribute("title", text);
    });
  }
}

/** Apply the help text now and again whenever the interface re-renders. */
export function installHelpText(root = document.body) {
  applyHelpText(root);
  let pending = false;
  const observer = new MutationObserver(() => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      applyHelpText(root);
    });
  });
  observer.observe(root, { childList: true, subtree: true });
  return observer;
}

/** Short guide shown by the "?" button. Plain text lines; rendered escaped. */
export const QUICK_GUIDE = [
  ["SEQUENCER", "Edit one pattern. Click or drag in the piano roll to place notes, right-click for a rest. Use ACID GEN to create a line, TRANSFORM to reshape it. All 64 patterns are at the top: click one to switch, Shift+click to queue it in the live chain."],
  ["LIVE MOD", "Two LFOs in time with the tempo (right-hand panel). Pick a preset, or choose what moves, the shape, the speed and the depth. HOLD plays the effect only while you press. Each target says where you hear it: TD-3, or only the app's own synth."],
  ["PLAY or WRITE?", "PLAY sends the notes to the TD-3 live: you hear any pattern without writing it, as long as the sound is set to TD-3 or BOTH. WRITE stores the pattern in the TD-3's memory, to play it later on the machine without the computer. A green dot means the slot is on the TD-3, a yellow one that it is not."],
  ["BANK 64", "All 64 slots of the TD-3. Pull them from the machine, rearrange them, then push them back."],
  ["VAULT", "Every pull, push and import is backed up automatically. Pick an old backup to compare, listen and restore."],
  ["Device pill (top left)", "The app connects to the TD-3 by itself when it is plugged in over USB. Here you can choose the ports or the simulator, and change the machine settings."],
  ["Safety", "Nothing is written to the TD-3 unless you press a PUSH / WRITE button (or turn AUTO-WRITE on). WRITE shows you what would be replaced first. What the TD-3 held in a slot is saved to the VAULT before the app replaces it, and every write is read back to check it."],
  ["Source code", "https://github.com/dmtvision/smiley-303 (documentation, updates, bug reports)."],
];

export const SHORTCUTS = [
  ["Space", "Play / Stop"],
  ["G", "Generate a new acid line (locked steps are kept)"],
  ["A", "A/B compare: original vs. your edit"],
  ["L / Shift+L", "Switch LFO 1 / LFO 2 on or off"],
  ["Ctrl+Z / Ctrl+Y", "Undo / Redo (Ctrl+Shift+Z also redoes)"],
  ["← / →", "Shift the pattern one step left / right"],
  ["↑ / ↓", "Transpose ±1 semitone (Shift: ±1 octave)"],
  ["1 - 8", "Select pattern 1-8 in the current group and section"],
  ["?", "Show this guide"],
  ["Esc", "Close a dialog"],
];
