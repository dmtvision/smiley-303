/**
 * Backup Vault View:
 * - Chronological timeline of all full-machine backups, HW pulls, auto pre-push & imported snapshots
 * - 1-click Full Backup (.303bak download + Vault save) & Import .303bak
 * - 64-slot Visual Diff Matrix against current working bank (SAME / MODIFIED / ADDED / CLEARED)
 * - Direct live audition of any historical pattern from any backup without overwriting working memory
 * - Selective Slot / Group / Full Machine Rollback (with optional Push to Hardware!)
 */

import { escapeHtml, renderPatternSparklineSVG } from "./sparkline.js";

function fmtTime(ts) {
  try {
    return new Date(ts * 1000).toLocaleString();
  } catch {
    return "";
  }
}

export class VaultView {
  constructor(container, app) {
    this.container = container;
    this.app = app;
    this.selectedSnapId = null;
    this.detail = null;
    this.pickedSlots = new Set();
    this.auditioningKey = null;
    this._auditionTimer = null;
  }

  async selectSnapshot(snapId) {
    this.selectedSnapId = snapId;
    this.pickedSlots.clear();
    const res = await this.app.api(`/api/vault/snapshot/${snapId}`);
    if (res) {
      this.detail = res;
      this.render();
    }
  }

  stopAudition() {
    if (this._auditionTimer) {
      clearInterval(this._auditionTimer);
      this._auditionTimer = null;
    }
    this.auditioningKey = null;
    this.app.audio.silence();
  }

  auditionHistoricalPattern(pat) {
    const key = `${this.selectedSnapId}:${pat.slot_id}`;
    if (this.auditioningKey === key) {
      this.stopAudition();
      this.render();
      return;
    }
    this.stopAudition();
    if (this.app.state.status.playing) {
      this.app.togglePlay(); // Stop main sequencer while auditioning backup
    }
    this.auditioningKey = key;
    this.app.audio.updatePatch(pat.patch);
    const bpm = this.app.state.status.bpm || 128;
    const stepMs = pat.triplet ? (60000 / bpm) / 3 : (60000 / bpm) / 4;
    let stepIdx = 0;

    const tick = () => {
      const st = pat.steps[stepIdx];
      const prev = pat.steps[(stepIdx - 1 + pat.length) % pat.length];
      this.app.audio.triggerStep(
        {
          step: stepIdx,
          triplet: pat.triplet,
          pitch: st.pitch,
          gate: st.gate,
          accent: st.accent,
          slide: st.slide,
          prev_slide: prev.slide,
          step_dur: stepMs / 1000,
        },
        true
      );
      stepIdx = (stepIdx + 1) % pat.length;
    };
    tick();
    this._auditionTimer = setInterval(tick, stepMs);
    this.render();
    this.app.toast(`Auditioning ${pat.slot_id} from snapshot "${this.detail.label}" (Click again to stop)`);
  }

  render() {
    const snaps = this.app.state.snapshots || [];
    if (!this.selectedSnapId && snaps.length > 0) {
      this.selectSnapshot(snaps[0].id);
      return;
    }

    this.container.innerHTML = `
      <div class="vault-layout">
        <!-- Left Sidebar: Snapshot History Timeline -->
        <aside class="vault-sidebar">
          <div class="row-between">
            <span class="gen-label" style="font-size:12px">BACKUP VAULT</span>
            <span style="font-family:var(--font-mono);font-size:10.5px;color:var(--text-dim)">${snaps.length} SNAPSHOTS</span>
          </div>

          <div class="row" style="gap:6px">
            <button class="btn-acid" id="btn-vault-new" style="flex:1">+ SNAPSHOT NOW</button>
            <button class="btn-mini" id="btn-vault-export-cur" title="Download current machine state as portable .303bak file">↓ .303BAK</button>
            <label class="btn-mini btn-cyan" style="cursor:pointer;display:inline-flex;align-items:center" title="Import a saved .303bak machine backup">
              ↑ IMPORT
              <input type="file" id="vault-import-bak" accept=".303bak,.json" style="display:none" />
            </label>
          </div>

          <div class="tip-note">
            A backup is saved here by itself before patterns are replaced: in the app (pull, import, restore) or on the TD-3 (push). Pick one to compare, listen and restore.
          </div>

          <div class="vault-list" id="vault-snap-list">
            ${snaps
              .map(
                (s) => `
              <div class="snap-item ${s.id === this.selectedSnapId ? "active" : ""}" data-snap="${s.id}">
                <div class="row-between">
                  <span class="snap-kind ${escapeHtml(s.kind)}">${escapeHtml(s.kind.replace(/_/g, " "))}</span>
                  <span style="font-family:var(--font-mono);font-size:10px;color:var(--text-muted)">${escapeHtml(s.device_model)} · ${Number(s.non_empty_count) || 0}/64</span>
                </div>
                <div style="font-weight:700;font-size:12.5px">${escapeHtml(s.label)}</div>
                <div style="font-family:var(--font-mono);font-size:10px;color:var(--text-dim)">${escapeHtml(fmtTime(s.created_at))}</div>
                ${s.notes ? `<div style="font-size:11px;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(s.notes)}</div>` : ""}
              </div>
            `
              )
              .join("")}
          </div>
        </aside>

        <!-- Right Detail Pane: Diff Grid + Audition + Selective/Full Restore -->
        <div class="vault-detail" id="vault-detail-pane">
          ${this._renderDetailHTML()}
        </div>
      </div>
    `;

    this._bindEvents();
  }

  _renderDetailHTML() {
    if (!this.detail) {
      return `<div class="panel" style="color:var(--text-dim)">Select a snapshot on the left to inspect its 64 patterns, compare differences, audition, or restore.</div>`;
    }
    const d = this.detail;
    const diff = d.diff || { total_changed: 0, slot_status: {}, config_changed: false };
    const bank = d.bank;
    const slotIds = Object.keys(bank.patterns);

    return `
      <div class="panel" style="display:flex;flex-direction:column;gap:10px">
        <div class="row-between">
          <div>
            <div style="font-family:var(--font-mono);font-size:11px;color:var(--acid)">${escapeHtml(d.kind.toUpperCase())} · ${escapeHtml(d.device_model)} (FW ${escapeHtml(d.firmware)}) · ${escapeHtml(fmtTime(d.created_at))}</div>
            <input type="text" id="vault-edit-label" value="${escapeHtml(d.label)}" style="font-size:15px;font-weight:800;width:360px;margin-top:4px" />
          </div>
          <div class="row">
            <button class="btn-mini" id="btn-vault-save-meta">SAVE NAME &amp; NOTES</button>
            <button class="btn-mini" id="btn-vault-dl-snap">EXPORT .303BAK</button>
            <button class="btn-mini danger" id="btn-vault-del-snap">DELETE</button>
          </div>
        </div>

        <input type="text" id="vault-edit-notes" value="${escapeHtml(d.notes || "")}" placeholder="Add backup notes (e.g. Live set Berlin 2026)..." style="width:100%" />

        <div class="row-between" style="border-top:1px solid var(--border);padding-top:10px">
          <div class="row" style="font-family:var(--font-mono);font-size:11px">
            <span style="color:var(--acid)">■ ${diff.total_changed} DIFF VS CURRENT</span>
            <span style="color:var(--text-dim)">·</span>
            <span style="color:${diff.config_changed ? "var(--acid)" : "var(--text-muted)"}">CONFIG ${diff.config_changed ? "CHANGED" : "SAME"}</span>
            <span style="color:var(--text-dim)">·</span>
            <span style="color:var(--slide)">${this.pickedSlots.size} PICKED</span>
          </div>
          <div class="row">
            <button class="btn-mini btn-cyan" id="btn-restore-picked" ${this.pickedSlots.size === 0 ? "disabled" : ""}>RESTORE PICKED (${this.pickedSlots.size})</button>
            <select id="vault-restore-group" style="font-family:var(--font-mono);font-size:11px;padding:3px 6px">
              <option value="">RESTORE GROUP ▾</option>
              <option value="0">Restore Group 1</option>
              <option value="1">Restore Group 2</option>
              <option value="2">Restore Group 3</option>
              <option value="3">Restore Group 4</option>
            </select>
            <button class="btn-mini" id="btn-restore-full-local">LOAD ALL 64</button>
            <button class="btn-acid" id="btn-restore-full-hw" title="Load all 64 slots from this backup AND push them to your TD-3 hardware">ROLLBACK + PUSH HW</button>
          </div>
        </div>
      </div>

      <div style="font-family:var(--font-mono);font-size:10.5px;color:var(--text-dim)">
        64-SLOT DIFF MATRIX vs CURRENT MEMORY · Click cell to pick for selective restore · Click ▶ to audition directly from this backup
      </div>

      <div class="diff-grid-64">
        ${slotIds
          .map((sid) => {
            const pat = bank.patterns[sid];
            const st = diff.slot_status[sid] || "same";
            const picked = this.pickedSlots.has(sid);
            const isAud = this.auditioningKey === `${d.id}:${sid}`;
            return `
              <div class="diff-cell ${st} ${picked ? "picked" : ""}" data-diff-slot="${sid}">
                <div class="row-between" style="font-family:var(--font-mono);font-size:10px">
                  <strong>${sid}</strong>
                  <span style="font-size:9px;text-transform:uppercase;color:${st === "modified" ? "var(--acid)" : st === "added" ? "var(--ok)" : st === "cleared" ? "var(--danger)" : "var(--text-muted)"}">${st}</span>
                </div>
                ${renderPatternSparklineSVG(pat, 100, 24)}
                <div class="row-between" style="font-size:10px;color:var(--text-dim)">
                  <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:72px">${escapeHtml(pat.name || (pat.empty ? "Empty" : "Pattern"))}</span>
                  <button class="btn-mini ${isAud ? "active" : ""}" data-aud-slot="${sid}" style="padding:1px 5px;font-size:9px">${isAud ? "■" : "▶"}</button>
                </div>
              </div>
            `;
          })
          .join("")}
      </div>
    `;
  }

  _bindEvents() {
    const q = (sel) => this.container.querySelector(sel);

    q("#btn-vault-new")?.addEventListener("click", () => this.app.promptQuickBackup());
    q("#btn-vault-export-cur")?.addEventListener("click", () => {
      this.app.downloadExport("303bak");
    });
    q("#vault-import-bak")?.addEventListener("change", (e) => {
      if (e.target.files && e.target.files[0]) {
        this.app.upload303Bak(e.target.files[0]);
      }
    });

    this.container.querySelectorAll("[data-snap]").forEach((el) => {
      el.addEventListener("click", () => {
        this.stopAudition();
        this.selectSnapshot(el.dataset.snap);
      });
    });

    if (!this.detail) return;

    q("#btn-vault-save-meta")?.addEventListener("click", async () => {
      const label = q("#vault-edit-label").value;
      const notes = q("#vault-edit-notes").value;
      const res = await this.app.api(`/api/vault/snapshot/${this.detail.id}`, {
        method: "PATCH",
        body: JSON.stringify({ label, notes }),
      });
      if (res) {
        this.app.state.snapshots = res.snapshots;
        this.detail.label = label;
        this.detail.notes = notes;
        this.app.syncTopbar();
        this.render();
        this.app.toast("Snapshot metadata updated.");
      }
    });

    q("#btn-vault-dl-snap")?.addEventListener("click", () => {
      this.app.downloadExport("303bak", { snapId: this.detail.id });
    });

    q("#btn-vault-del-snap")?.addEventListener("click", async () => {
      const ok = await this.app.confirmModal(
        "DELETE SNAPSHOT",
        `Permanently delete snapshot "${this.detail.label}" from your local Vault?`,
        "DELETE",
        true
      );
      if (!ok) return;
      this.stopAudition();
      const res = await this.app.api(`/api/vault/snapshot/${this.detail.id}`, { method: "DELETE" });
      if (res) {
        this.app.state.snapshots = res.snapshots;
        this.selectedSnapId = null;
        this.detail = null;
        this.app.syncTopbar();
        this.render();
        this.app.toast("Snapshot deleted.");
      }
    });

    const doRestore = async (body, desc) => {
      const ok = await this.app.confirmModal(
        "CONFIRM RESTORE",
        `${desc}\n\nYour current working bank will be automatically backed up to the Vault first.`,
        body.push_to_hardware ? "RESTORE & PUSH HW" : "RESTORE"
      );
      if (!ok) return;
      this.stopAudition();
      await this.app.flushEdits();
      const res = await this.app.api(`/api/vault/restore/${this.detail.id}`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      if (res && res.bank) {
        this.app.state.bank = res.bank;
        this.app.state.snapshots = res.snapshots;
        this.app.state.diffVsLatest = res.diff_vs_latest;
        if (res.hw_signatures) this.app.state.hwSignatures = res.hw_signatures;
        this.app.syncTopbar();
        this.pickedSlots.clear();
        this.app.renderAll();
        this.selectSnapshot(this.detail.id);
        if (res.push_error) {
          this.app.toast(`Restored ${res.restored_count} slot(s) in the app, but the TD-3 was not fully written. ${res.push_error}`, true);
          return;
        }
        this.app.toast(
          `Restored ${res.restored_count} slot(s)` +
            (res.pushed_to_hardware ? ` and pushed ${res.pushed_to_hardware} to TD-3 hardware!` : " into working bank.")
        );
      }
    };

    q("#btn-restore-picked")?.addEventListener("click", () => {
      doRestore(
        { mode: "slots", slot_ids: Array.from(this.pickedSlots), push_to_hardware: false },
        `Restore ${this.pickedSlots.size} selected slot(s) from "${this.detail.label}" into your working bank?`
      );
    });

    q("#vault-restore-group")?.addEventListener("change", (e) => {
      const val = e.target.value;
      e.target.value = "";
      if (val === "") return;
      const g = Number(val);
      doRestore(
        { mode: "group", group: g, push_to_hardware: false },
        `Restore all 16 patterns of Group ${g + 1} from "${this.detail.label}"?`
      );
    });

    q("#btn-restore-full-local")?.addEventListener("click", () => {
      doRestore(
        { mode: "full", push_to_hardware: false },
        `Load all 64 patterns + hardware config from "${this.detail.label}" into your working bank?`
      );
    });

    q("#btn-restore-full-hw")?.addEventListener("click", () => {
      doRestore(
        { mode: "full", push_to_hardware: true },
        `Roll back all 64 patterns from "${this.detail.label}" AND write them immediately to your connected TD-3 / TD-3-MO hardware?`
      );
    });

    // Diff cell click & direct audition button
    this.container.querySelectorAll("[data-diff-slot]").forEach((cell) => {
      const sid = cell.dataset.diffSlot;
      cell.addEventListener("click", (e) => {
        const audBtn = e.target.closest("[data-aud-slot]");
        if (audBtn) {
          e.stopPropagation();
          const pat = this.detail.bank.patterns[sid];
          this.auditionHistoricalPattern(pat);
          return;
        }
        if (this.pickedSlots.has(sid)) this.pickedSlots.delete(sid);
        else this.pickedSlots.add(sid);
        this.render();
      });
    });
  }
}
