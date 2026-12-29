/**
 * Visual Bank 64 Explorer:
 * - All 64 patterns organized cleanly across Groups 1-4 × Section A/B × Pattern 1-8
 * - Crisp SVG mini-piano-roll sparklines on every cell (pitch + yellow accents + cyan slides)
 * - HTML5 Drag-and-Drop Copy (hold Shift to Swap!) + OS file drop (.seq / .syx / .mid)
 * - Group zoom, filters (All, Non-Empty, Modified, Accented, Triplets), search, multi-select
 * - Hardware Pull All 64, Push Selected, Push All 64 with auto-snapshot safety modal
 */

import { escapeHtml, renderPatternSparklineSVG } from "./sparkline.js";

export class BankExplorerView {
  constructor(container, app) {
    this.container = container;
    this.app = app;
    this.groupFilter = "all"; // 'all' | '0' | '1' | '2' | '3'
    this.pillFilter = "all";  // 'all' | 'nonempty' | 'modified' | 'accented' | 'triplets'
    this.search = "";
    this.selectedSlots = new Set();
    this.dragSourceSlot = null;
  }

  render() {
    const bank = this.app.state.bank;
    if (!bank) return;
    const diff = this.app.state.diffVsLatest;
    const statusMap = (diff && diff.slot_status) || {};
    const activeSlot = this.app.state.activeSlot;

    const groupsToShow = this.groupFilter === "all" ? [0, 1, 2, 3] : [Number(this.groupFilter)];

    const matchesFilter = (pat) => {
      if (this.pillFilter === "nonempty" && pat.empty) return false;
      if (this.pillFilter === "unsent" && !this.app.link.isUnsent(pat.slot_id)) return false;
      if (this.pillFilter === "modified" && statusMap[pat.slot_id] === "same") return false;
      if (this.pillFilter === "accented" && !pat.steps.slice(0, pat.length).some((s) => s.accent)) return false;
      if (this.pillFilter === "triplets" && !pat.triplet) return false;
      if (this.search.trim()) {
        const q = this.search.trim().toLowerCase();
        const hay = `${pat.slot_id} ${pat.name || ""} ${pat.genre || ""} ${(pat.tags || []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    };

    const nonEmptyTotal = Object.values(bank.patterns).filter((p) => !p.empty).length;

    this.container.innerHTML = `
      <div class="bank-view-inner" id="bank-drop-zone">
        <!-- Toolbar -->
        <div class="panel bank-toolbar">
          <div class="row">
            <div class="segmented" id="bank-group-seg">
              <button class="seg-btn ${this.groupFilter === "all" ? "active" : ""}" data-gf="all">ALL 64</button>
              ${[0, 1, 2, 3].map((g) => `<button class="seg-btn ${this.groupFilter === String(g) ? "active" : ""}" data-gf="${g}">GRP ${g + 1}</button>`).join("")}
            </div>

            <div class="segmented" id="bank-pill-seg">
              ${[
                ["all", "ALL"],
                ["nonempty", `USED (${nonEmptyTotal})`],
                ["unsent", `NOT ON TD-3 (${Object.keys(bank.patterns).filter((sid) => this.app.link.isUnsent(sid)).length})`],
                ["modified", `MOD (${diff ? diff.total_changed : 0})`],
                ["accented", "ACCENTED"],
                ["triplets", "TRIPLETS"],
              ].map(([k, lbl]) => `<button class="seg-btn ${this.pillFilter === k ? "active" : ""}" data-pf="${k}">${lbl}</button>`).join("")}
            </div>

            <input type="text" id="bank-search" value="${escapeHtml(this.search)}" placeholder="Filter slot, name, genre..." style="width:170px" />
          </div>

          <div class="row">
            <button class="btn-mini" id="btn-bank-pull-all" title="Read all 64 patterns + config from TD-3 hardware">↓ PULL ALL 64</button>
            <button class="btn-mini btn-acid" id="btn-bank-push-sel" ${this.selectedSlots.size === 0 ? "disabled" : ""}>↑ PUSH SEL (${this.selectedSlots.size})</button>
            <button class="btn-mini btn-acid" id="btn-bank-push-all" title="Write all 64 patterns to TD-3 hardware (auto-backups first)">↑ PUSH ALL 64</button>
            <label class="btn-mini" style="cursor:pointer;display:inline-flex;align-items:center" title="Import .seq, .syx, or .mid files">
              IMPORT FILES
              <input type="file" id="bank-import-files" multiple accept=".seq,.syx,.mid,.midi" style="display:none" />
            </label>
            <button class="btn-mini" id="btn-bank-export-syx">EXPORT .SYX</button>
            <button class="btn-mini danger" id="btn-bank-clear-sel" ${this.selectedSlots.size === 0 ? "disabled" : ""}>ERASE SEL (${this.selectedSlots.size})</button>
          </div>
        </div>

        <div style="font-family:var(--font-mono);font-size:10.5px;color:var(--text-dim);display:flex;justify-content:space-between">
          <span>Click cell to edit · Ctrl+Click to multi-select · Drag cell onto cell to COPY (hold Shift to SWAP) · Drop .seq / .syx / .mid files anywhere here</span>
          <span>${this.selectedSlots.size > 0 ? `${this.selectedSlots.size} selected` : "Tip: Double-click any cell to jump straight to Sequencer"}</span>
        </div>

        <!-- 64-Slot Matrix -->
        <div class="bank-scroll">
          ${groupsToShow
            .map((g) => {
              const renderSection = (secLetter) => {
                const cells = [];
                for (let i = 0; i < 8; i++) {
                  const sid = `${g + 1}${secLetter}${i + 1}`;
                  const pat = bank.patterns[sid];
                  const vis = matchesFilter(pat);
                  const isAct = sid === activeSlot;
                  const isSel = this.selectedSlots.has(sid);
                  const mod = statusMap[sid] && statusMap[sid] !== "same";
                  const stepBadge = `${pat.length}${pat.triplet ? "T" : ""}`;

                  cells.push(`
                    <div class="slot-card ${isAct ? "active-slot" : ""} ${isSel ? "selected-slot" : ""} ${pat.empty ? "empty-slot" : ""}"
                         style="${vis ? "" : "opacity:0.15"}"
                         data-slot="${sid}"
                         draggable="true">
                      <div class="slot-card-top">
                        <span class="slot-card-id">${sid}</span>
                        <span class="slot-card-meta">
                          ${this.app.link.isUnsent(sid) ? `<span class="held-tag" title="The TD-3 does not hold this pattern in this slot">NOT WRITTEN</span>` : this.app.link.isWritten(sid) && !pat.empty ? `<span class="held-tag on" title="This pattern is on the TD-3">✓</span>` : ""}
                          ${mod ? `<span class="diff-dot" title="Changed since latest Vault snapshot"></span>` : ""}
                          <span>${pat.empty ? "EMPTY" : stepBadge}</span>
                        </span>
                      </div>
                      ${renderPatternSparklineSVG(pat, 118, 28)}
                      <div class="slot-card-name" title="${escapeHtml(pat.name || sid)}">${escapeHtml(pat.name || (pat.empty ? "—" : pat.genre || "Untitled"))}</div>
                      <button class="slot-quick-play" data-play-slot="${sid}" title="Audition ${sid} immediately">▶</button>
                    </div>
                  `);
                }
                return `
                  <div class="bank-section-row">
                    <div class="bank-section-label">${secLetter}</div>
                    ${cells.join("")}
                  </div>
                `;
              };

              const used = Object.values(bank.patterns).filter((p) => p.group === g && !p.empty).length;
              return `
                <div class="bank-group-card">
                  <div class="bank-group-header">
                    <span class="bank-group-title">GROUP ${g + 1}</span>
                    <span class="bank-group-count">${used} / 16<br />used</span>
                    <button class="btn-mini" data-push-group="${g}">↑ PUSH</button>
                  </div>
                  <div class="bank-group-rows">
                    ${renderSection("A")}
                    ${renderSection("B")}
                  </div>
                </div>
              `;
            })
            .join("")}
        </div>
      </div>
    `;

    this._bindEvents();
  }

  _bindEvents() {
    const q = (sel) => this.container.querySelector(sel);

    q("#bank-group-seg").addEventListener("click", (e) => {
      const b = e.target.closest("[data-gf]");
      if (!b) return;
      this.groupFilter = b.dataset.gf;
      this.render();
    });

    q("#bank-pill-seg").addEventListener("click", (e) => {
      const b = e.target.closest("[data-pf]");
      if (!b) return;
      this.pillFilter = b.dataset.pf;
      this.render();
    });

    q("#bank-search").addEventListener("input", (e) => {
      this.search = e.target.value;
      this.render();
      const inp = this.container.querySelector("#bank-search");
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    });

    q("#btn-bank-pull-all").addEventListener("click", () => this.app.pullAllFromHardware());
    q("#btn-bank-push-all").addEventListener("click", () => this.app.confirmAndPushSlots(null));
    q("#btn-bank-push-sel").addEventListener("click", () => {
      if (this.selectedSlots.size > 0) this.app.confirmAndPushSlots(Array.from(this.selectedSlots));
    });
    q("#btn-bank-export-syx").addEventListener("click", () => {
      this.app.downloadExport("bank-syx");
    });

    q("#btn-bank-clear-sel").addEventListener("click", async () => {
      if (this.selectedSlots.size === 0) return;
      const ids = Array.from(this.selectedSlots);
      const ok = await this.app.confirmModal(
        "ERASE SELECTED SLOTS",
        `Erase the patterns in ${ids.length} slot(s) (${ids.slice(0, 6).join(", ")}${ids.length > 6 ? "…" : ""})?\n\nThis only changes the app, not the TD-3. Save a backup first if you may want them back.`,
        `ERASE ${ids.length}`,
        true
      );
      if (!ok) return;
      await this.app.flushEdits();
      const undo = this.app.rememberSlots(ids);
      const res = await this.app.api("/api/bank/clear", {
        method: "POST",
        body: JSON.stringify({ slot_ids: ids }),
      });
      if (res && res.bank) {
        this.app.state.bank = res.bank;
        this.app.state.diffVsLatest = res.diff_vs_latest;
        this.selectedSlots.clear();
        this.app.renderAll();
        this.app.toast(`Erased ${ids.length} slot(s).`, false, undo);
      }
    });

    q("#bank-import-files").addEventListener("change", (e) => {
      if (e.target.files && e.target.files.length > 0) {
        this.app.uploadPatternFiles(e.target.files);
      }
    });

    // Push whole group buttons
    this.container.querySelectorAll("[data-push-group]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const g = Number(btn.dataset.pushGroup);
        const ids = [];
        for (const sec of ["A", "B"]) {
          for (let n = 1; n <= 8; n++) ids.push(`${g + 1}${sec}${n}`);
        }
        this.app.confirmAndPushSlots(ids);
      });
    });

    // OS Drag-and-Drop files onto bank
    const dropZone = q("#bank-drop-zone");
    dropZone.addEventListener("dragover", (e) => {
      if (e.dataTransfer.types.includes("Files")) e.preventDefault();
    });
    dropZone.addEventListener("drop", (e) => {
      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        e.preventDefault();
        this.app.uploadPatternFiles(e.dataTransfer.files);
      }
    });

    // Slot cards: click, dblclick, quick play, internal drag-and-drop copy/swap
    this.container.querySelectorAll(".slot-card").forEach((card) => {
      const sid = card.dataset.slot;

      card.addEventListener("click", (e) => {
        const playBtn = e.target.closest("[data-play-slot]");
        if (playBtn) {
          e.stopPropagation();
          this.app.selectActiveSlot(sid);
          if (!this.app.state.status.playing) this.app.togglePlay();
          return;
        }
        if (e.ctrlKey || e.metaKey || e.shiftKey) {
          if (this.selectedSlots.has(sid)) this.selectedSlots.delete(sid);
          else this.selectedSlots.add(sid);
          this.render();
        } else {
          this.app.selectActiveSlot(sid);
        }
      });

      card.addEventListener("dblclick", () => {
        this.app.selectActiveSlot(sid);
        this.app.switchView("sequencer");
      });

      card.addEventListener("dragstart", (e) => {
        this.dragSourceSlot = sid;
        e.dataTransfer.setData("text/plain", sid);
      });

      card.addEventListener("dragover", (e) => {
        if (this.dragSourceSlot && this.dragSourceSlot !== sid) {
          e.preventDefault();
          card.classList.add("drag-over");
        }
      });

      card.addEventListener("dragleave", () => card.classList.remove("drag-over"));

      card.addEventListener("drop", async (e) => {
        card.classList.remove("drag-over");
        if (!this.dragSourceSlot || this.dragSourceSlot === sid) return;
        e.preventDefault();
        const src = this.dragSourceSlot;
        this.dragSourceSlot = null;
        const swap = Boolean(e.shiftKey);
        await this.app.flushEdits();
        const undo = this.app.rememberSlots([src, sid]);
        const res = await this.app.api("/api/bank/copy", {
          method: "POST",
          body: JSON.stringify({ src, dst: sid, swap }),
        });
        if (res && res.bank) {
          this.app.state.bank = res.bank;
          this.app.state.diffVsLatest = res.diff_vs_latest;
          this.app.renderAll();
          this.app.toast(swap ? `Swapped ${src} ↔ ${sid}` : `Copied ${src} → ${sid}`, false, undo);
        }
      });
    });
  }
}
