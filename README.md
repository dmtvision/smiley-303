# SMILEY-303 — Behringer TD-3 & TD-3-MO Studio Controller

An editor, librarian and backup tool for the **Behringer TD-3** and **TD-3-MO** acid bass synthesizers:

- **SEQUENCER** — edit a pattern in a piano roll and a 16-step grid, generate acid lines in 12 styles, reshape them (shift, transpose, reverse, mutate...), and listen through a built-in software 303 or the TD-3 itself.
- **BANK 64** — see all 64 pattern slots at once, rearrange them, and read/write them from/to the TD-3 over USB.
- **VAULT** — a backup is saved automatically before patterns are replaced (pull, push, import, restore); compare any backup with your current patterns and restore all or part of it.

It also works **without a TD-3** (built-in simulator), so you can try everything first.

**▶ Try it online: https://dmtvision.github.io/smiley-303/** (web edition, nothing to install — use Chrome, Edge or Opera to control a TD-3 over USB).

> Not affiliated with or endorsed by Behringer / Music Tribe. "TD-3", "TD-3-MO" and "SynthTribe" are their trademarks, used here only to name the hardware this tool talks to.

Available in **two 100% file-compatible editions**:
1. **Desktop Edition (`acid303/` + `frontend/`)**: Python FastAPI + native 1 ms-precision USB MIDI/SysEx engine (`mido` / `python-rtmidi`) + local SQLite Backup Vault.
2. **Standalone Static Web Edition (`web/`)**: Zero-backend, privacy-hardened static HTML/CSS/ES-Module app using **WebMIDI SysEx**, **WebAudio TB-303/TR-909**, and **IndexedDB Vault** — upload `web/` directly to GitHub Pages, Cloudflare Pages, Netlify, or any static HTTPS host.

---

## Quick Start

### Option A — Static Web Edition (`web/`)
No installation required. Open **https://dmtvision.github.io/smiley-303/** (published automatically from `web/` on every push to `main`), or host it yourself:
- Host the `web/` directory on **GitHub Pages**, **Cloudflare Pages**, **Netlify**, or any HTTPS static server (see [`web/README.txt`](web/README.txt)).
- Open in **Chrome, Edge, or Opera** over HTTPS (or `http://localhost`) for direct USB **WebMIDI SysEx** control of your TD-3 / TD-3-MO, or use the built-in **Web Simulator** in any modern browser. Allow MIDI when the browser asks: a TD-3 that is plugged in is then connected and read automatically, now or when you plug it in later.
- Every backup and snapshot remains 100% private inside your browser (`IndexedDB`) with strict CSP `connect-src 'none'`.

### Option B — Windows Desktop Edition
1. Install Python 3.10+ and dependencies:
   ```powershell
   pip install -r requirements.txt
   ```
2. Connect your **Behringer TD-3** or **TD-3-MO** via **USB** *(close Behringer SynthTribe or any DAW holding the TD-3 USB MIDI port on Windows)*.
3. Double-click **`SMILEY-303.bat`** (it checks Python, installs missing packages, starts the server and opens the app window).
   Or run it yourself and open `http://127.0.0.1:3030`:
   ```powershell
   python -m acid303.server
   ```
4. If a TD-3 is plugged in, the app connects to it automatically. Otherwise click the **device pill** (top-left) → **Real Hardware (USB MIDI)** → **CONNECT / APPLY**.

Server options (`python -m acid303.server --help`):

| Option | Meaning |
|---|---|
| `--simulate` | Do not connect to a TD-3 at start-up (use the simulator). Also works with `SMILEY-303.bat --simulate`. |
| `--port 3030` | HTTP port (or the `SMILEY303_PORT` environment variable). |
| `--vault PATH` | Backup database to use (default `data/vault.db`, or `SMILEY303_VAULT`). |
| `--host 127.0.0.1` | Interface to listen on. Keep the default: the app has no login and is meant for this computer only. |

### Finding your way around

- Press **`?`** (or the **?** button in the top bar) for a one-page guide and the keyboard shortcuts.
- **Hover any button, slider or menu** to see what it does.
- **PLAY** sends the pattern to the TD-3 live, note by note: you hear it without writing anything (output `TD-3` or `BOTH`). **WRITE** stores it in the TD-3's memory, to play it there without the computer.
- The bar above the patterns says, for the slot you are editing, whether it is **✓ WRITTEN**, **NOT WRITTEN** or **ONLY ON THE TD-3**, what the TD-3 holds there instead, and what PLAY will do. In the pattern rack, a green dot means written and a yellow one not written.
- **Nothing is written to the TD-3** unless you press a **PUSH / WRITE** button, `HW 4B8`, click the **CLK** pill, change the machine settings, or turn **AUTO-WRITE** on. WRITE first shows the pattern it would replace and offers a free slot instead. What the TD-3 held is saved in the Vault before it is replaced, and every pattern written is read back to check it.

---

## Key Features

### 1. Visual Bank 64 Explorer (`BANK 64`)
- Complete 64-slot hardware map organized into **Groups 1–4 × Section A / B × Patterns 1–8** (`1A1`–`4B8`).
- Every pattern cell renders an SVG sparkline showing **pitch contour**, **yellow Accents (`#FFE600`)**, **cyan Slide arcs (`#00E5FF`)**, step length (`16` / `12T`), and a **diff dot** when modified since your latest backup.
- **Drag & Drop**: Drag any slot onto another slot to **Copy** (hold `Shift` while dropping to **Swap**). Drop `.seq`, `.syx`, or `.mid` files straight onto the grid to batch-import.
- **Safe Hardware Sync**: Pull all 64 patterns + config (`↓ PULL ALL 64`) or Push selected / group / all 64 slots (`↑ PUSH`). Every Push first saves your bank and the TD-3's own patterns it would overwrite; if the TD-3 does not answer, nothing is written. A cancelled Pull changes nothing. Copy, erase, import and `FILL 8×` can be undone with the **UNDO** button of their message.

### 2. Tactile Step Sequencer & Live Playback (`SEQUENCER`)
- Interactive **Piano Roll** (click-and-drag to paint notes, right-click for Rest) + **16-Step Matrix** (Note `C1–C4`, 3-state `NOTE / TIE / REST`, `ACC`, `SLD`, and step `🔒 LOCK`).
- **Variable Length (1–16 steps)** + **Triplet Mode**.
- **Output Modes**:
  - `APP`: Built-in WebAudio TB-303 Acid Synth (Saw/Square, Sub Osc, cascaded resonant diode-ladder filter, 303 Accent Capacitor leaky integrator, 60 ms RC Slide glide, Overdrive).
  - `TD-3`: Live hardware playback over USB MIDI with strict Slide overlap (Note-On ~10 ms before Note-Off), seamless Tie sustain, dynamic Accent velocity computed from hardware threshold (`0x11`), and stuck-note protection.
  - `BOTH`: Audition software + hardware simultaneously.
  - `HW 4B8` (**Hardware Scratch-Slot Audition**): Auto-backs up, writes the active pattern to scratch slot `4B8`, and drives the TD-3's own sequencer via MIDI Clock. The TD-3 must be set to `4B8` by hand and its clock to USB: no MIDI message can select a pattern on the machine.
- **Built-in 909 Drum Accompaniment** (`OFF | KICK | HOUSE | TECHNO | ELECTRO | BREAK`) right in the transport bar.
- **Pattern Transforms & Performance**: Shift Left/Right, Independent Lane Rotation (Pitch / Gate / Accent / Slide), Polyrhythm Unroll (`5/4`), Reverse, Invert, Transpose, Quantize, Mutate 25%, Lane Randomize, A/B Compare, Undo/Redo, 4 Quick Scratchpad Stash slots (`S1–S4`), and **Live Pattern Chain** queue.
- **Pattern Rack**: all 64 slots as thumbnails above the piano roll. Click to switch, `Shift` + click to queue in the live chain; the rack shows what is empty, playing, queued, written or not written on the TD-3.
- **Analog Patch Sheet**: per-pattern knob positions and notes, heard live on the WebAudio 303 synth.

### 3. Live Modulation (`LIVE MOD`)
Two LFOs in time with the tempo, for live playing. Every choice is a button, the waves move on screen, and nine presets (`WOBBLE`, `BUILD-UP`, `SIREN`, `OCTAVES`...) set everything in one click. `HOLD` plays the effect only while you press it.
- **6 shapes** (sine, triangle, ramp, saw, square, random), **8 speeds** (1/16 of a bar to 8 bars) and a depth slider.
- **8 targets**. Each button says where you hear it with the current machine and output mode:

| Target | TD-3-MO | TD-3 | Built-in synth |
|---|---|---|---|
| Cutoff (CC 74) | yes | no | yes |
| Pitch (pitch bend, within the bend range set in the TD-3) | yes | yes | yes |
| Accent, note length, octave (`TD-3` / `BOTH` output) | yes | yes | yes |
| Resonance, env mod, decay | no | no | yes |

The TD-3 has no MIDI control for resonance, envelope or decay: turn those knobs by hand. Pitch bend has been tested with the simulator only, not yet on a real unit.

### 4. Researched Acid Sequence Generator (`ACID GEN`)
- **12 Authentic Genre Presets**: Acid House (87 Chicago), Acid Techno (90s London), Deep / Hypnotic Techno (polymetric odd lengths 7–15), Psytrance Rolling (`K-b-b-b` kick pocket), Goa / Forest Acid, Detroit Electro, Hard Techno / Schranz, Minimal / Microhouse, Acid Trance, Rave / Breakbeat Acid, Dub Techno, and EBM / Industrial.
- **14 Curated Scales** + constrained 3–5 note motif pooling + root anchoring + 303 Accent Capacitor pairing + Octave Whip & Liquid Dive slide micro-motifs + Euclidean rhythm seeding + Locked-Step preservation.
- **`⚡ FILL 8× ARC`**: Generates 8 cohesive live-set variations (`Intro → Core → Accent Lift → Liquid Slides → Octave Peak → Rotated Twist → Tension Break → Climax Fill`) from a single musical seed across an entire section (`A1–A8` or `B1–B8`).

### 5. Full Machine Backup & Snapshot Vault (`VAULT`)
- Automatically archives every Hardware Dump, Pre-Push, Pre-Restore, and Manual Snapshot.
- **Portable `.303bak` Files**: Interchange full-machine backups (64 patterns + hardware SysEx config + analog patch recall notes) seamlessly between the Desktop Edition and the Static Web Edition.
- **64-Slot Visual Diff & Direct Audition**: Inspect any historical backup, see exactly which slots changed vs current memory, **audition patterns directly from an old backup** without overwriting your bank, and selectively restore **Picked Slots**, **a Single Group**, or perform a **Full Machine Rollback + Hardware Push**.

---

## Keyboard Shortcuts

| Key | Action |
|---|---|
| `Space` | Play / Stop |
| `G` | Generate Acid Pattern (honors locked steps) |
| `A` | Toggle A/B Compare (Original vs Working Edit) |
| `L` / `Shift + L` | Switch LFO 1 / LFO 2 on or off |
| `Ctrl + Z` / `Ctrl + Y` | Undo / Redo (`Ctrl + Shift + Z` also redoes) |
| `←` / `→` (or `[` / `]`) | Shift pattern Left / Right |
| `↑` / `↓` | Transpose ±1 semitone (`Shift + ↑/↓` = ±1 octave) |
| `1` – `8` | Select Pattern 1–8 in current Group & Section (no Shift needed on AZERTY) |
| `?` | Quick guide & shortcuts |
| `Esc` | Close a dialog |

---

## Behringer TD-3 / TD-3-MO SysEx Reference

All SysEx transfers run over **USB MIDI** using header `F0 00 20 32 00 01 0A ... F7`:
- `0x06` / `0x07`: Product Name Query / Response
- `0x08 00` / `0x09`: Firmware Version Query / Response
- `0x75` / `0x76`: Hardware Configuration Dump Request / Response
- `0x0E`, `0x0F`, `0x11`, `0x12`, `0x14`, `0x19`, `0x1A`, `0x1B`, `0x1C`: Individual Config Setters
- `0x77` / `0x78`: Pattern Request / 123-byte Pattern Dump & Write
- **TD-3-MO Filter Cutoff**: Standard MIDI **CC 74** (`0–127`, additive with the physical Cutoff knob)

---

## Known Limits

- **Versions up to 1.1.2 stored patterns in the wrong layout** when they contained rests or ties: such patterns, written to the TD-3 or exported as `.syx` / `.seq` with an older version, play wrong notes. Write or export them again. Patterns that an older version read from a TD-3 or from such files are wrong too: read them again. Patterns made in the app are not affected, nor are their copies in the Vault and in `.303bak` files.
- **Slides on ties**: the TD-3 stores one slide per note. For a note held by ties, only a slide on its last step counts.
- **The TD-3 cannot be told which pattern to play**: select it on the machine. Its START button only works alone when its clock is set to `INT`.
- **Pattern names, genres and analog patch notes** live only in the app and in `.303bak` backups; the TD-3 itself does not store them (`.syx` / `.seq` files do not carry them either).
- The **software 303 and 909** are approximations for auditioning ideas, not emulations of the hardware sound.
- **USB MIDI access can be exclusive on Windows**: if the TD-3 does not connect, close SynthTribe, your DAW or any browser tab using it.
- The **web edition** needs a browser with WebMIDI + SysEx (Chrome, Edge, Opera) for hardware access; other browsers can only use the simulator.
- The desktop launcher (`SMILEY-303.bat`) is Windows-only. On macOS / Linux, run `python -m acid303.server` and open `http://127.0.0.1:3030`; this is untested.
- **Without a MIDI input port** (output only), the app cannot read the TD-3, so it cannot show what is written, check a write, or save what it overwrites.
- Always keep a backup (`.303bak`) before large pushes to the hardware.

## Project Layout

| Path | What it is |
|---|---|
| `acid303/` | Desktop server (Python): FastAPI app (`server.py`), USB MIDI engine + simulator (`midi_engine.py`), LFO maths (`modulation.py`), SysEx / `.seq` / `.syx` / `.mid` codecs (`sysex.py`), pattern generator (`generator.py`), SQLite backup vault (`vault.py`), data model (`models.py`). |
| `frontend/` | Desktop user interface (HTML/CSS/JS served by the server). |
| `web/` | Standalone web edition: same interface, plus JavaScript ports of the MIDI engine, codecs, generator and vault (`local_backend.js`, `webmidi_engine.js`, `sysex_codec.js`, `acid_gen.js`, `web_vault.js`, `clock_worker.js`). |
| `frontend/js/mod_ui.js`, `mod_core.js` | LIVE MOD rack and its LFO maths (shared by both editions; `mod_core.js` is the twin of `acid303/modulation.py`). |
| `frontend/js/help_text.js` | Tooltip text for every control, quick guide and shortcuts (shared by both editions). |
| `scripts/sync_web.py` | Copies the UI files shared by both editions from `frontend/` to `web/`. |
| `tests/` | Python tests (`pytest`) and web-module tests (`node tests/test_web_modules.mjs`). |
| `SMILEY-303.bat` | Windows launcher for the desktop edition. |

## Privacy, Security & Testing

See [`SECURITY.md`](SECURITY.md) for full details on CSP, XSS escaping, prototype-pollution protection, and zero-telemetry guarantees.

Run all automated tests:

```bash
pytest -v
node tests/test_web_modules.mjs
```

## License

MIT License — see [`LICENSE`](LICENSE).
