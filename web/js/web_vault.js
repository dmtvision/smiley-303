/**
 * Client-Side Private Browser Backup Vault (IndexedDB with localStorage fallback).
 * 100% local to the user's browser — zero network calls, zero cookies, zero tracking.
 * Safe against malformed JSON & prototype pollution on .303bak import.
 */

import {
  allSlotIds,
  defaultConfig,
  emptyPattern,
  gpFromSlotId,
  sanitizePattern,
} from "./sysex_codec.js";

const DB_NAME = "smiley303_vault_v1";
const STORE_SNAPS = "snapshots";
const STORE_STATE = "state";

export function sanitizeBank(raw) {
  const patterns = Object.create(null);
  const rawPats = raw && typeof raw.patterns === "object" && raw.patterns !== null ? raw.patterns : {};
  for (const sid of allSlotIds()) {
    const [g, p] = gpFromSlotId(sid);
    if (Object.prototype.hasOwnProperty.call(rawPats, sid) && rawPats[sid]) {
      patterns[sid] = sanitizePattern(rawPats[sid], g, p);
    } else {
      patterns[sid] = emptyPattern(g, p);
    }
  }
  return {
    device_model: raw?.device_model === "TD-3" ? "TD-3" : "TD-3-MO",
    firmware: String(raw?.firmware || "1.3.7-WEB").slice(0, 32),
    updated_at: Number(raw?.updated_at) || Date.now() / 1000,
    config: defaultConfig(raw?.config),
    patterns: { ...patterns },
  };
}

export function diffBanks(current, reference) {
  const changed_slots = [];
  const added_slots = [];
  const cleared_slots = [];
  const slot_status = {};
  for (const sid of allSlotIds()) {
    const c = current.patterns[sid];
    const r = reference.patterns[sid];
    if (c.signature === r.signature) {
      slot_status[sid] = "same";
    } else if (r.empty && !c.empty) {
      slot_status[sid] = "added";
      added_slots.push(sid);
      changed_slots.push(sid);
    } else if (!r.empty && c.empty) {
      slot_status[sid] = "cleared";
      cleared_slots.push(sid);
      changed_slots.push(sid);
    } else {
      slot_status[sid] = "modified";
      changed_slots.push(sid);
    }
  }
  const config_changed = JSON.stringify(current.config) !== JSON.stringify(reference.config);
  return {
    total_changed: changed_slots.length,
    changed_slots,
    added_slots,
    cleared_slots,
    config_changed,
    slot_status,
  };
}

export class WebBackupVault {
  constructor() {
    this.db = null;
    this.memSnaps = new Map();
    this.memWorking = null;
    this.onProblem = () => {}; // Called with a message when the browser refuses to store data
    this._warned = false;
  }

  /** Say once that edits are not being saved (storage full or blocked by the browser). */
  _warnNotSaved() {
    if (this._warned) return;
    this._warned = true;
    this.onProblem("This browser refuses to store data: your patterns and backups will be lost when you close this tab. Use VAULT → ↓ .303BAK to keep a copy.");
  }

  async init() {
    if (typeof indexedDB === "undefined") return this._warnNotSaved();
    try {
      this.db = await new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_SNAPS)) {
            db.createObjectStore(STORE_SNAPS, { keyPath: "id" });
          }
          if (!db.objectStoreNames.contains(STORE_STATE)) {
            db.createObjectStore(STORE_STATE, { keyPath: "key" });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } catch {
      this.db = null;
      this._warnNotSaved();
    }
  }

  _tx(storeName, mode, fn) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      const req = fn(store);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async saveWorkingBank(bank) {
    const clean = sanitizeBank(bank);
    this.memWorking = clean;
    if (!this.db) return;
    try {
      await this._tx(STORE_STATE, "readwrite", (s) => s.put({ key: "working_bank", value: clean }));
    } catch {
      this._warnNotSaved();
    }
  }

  async loadWorkingBank() {
    if (!this.db) return this.memWorking;
    try {
      const rec = await this._tx(STORE_STATE, "readonly", (s) => s.get("working_bank"));
      if (rec && rec.value) return sanitizeBank(rec.value);
    } catch {}
    return null;
  }

  async createSnapshot(bank, { label = "", kind = "manual", notes = "" } = {}) {
    const cleanBank = sanitizeBank(bank);
    const id = (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, "").slice(0, 12) : Math.random().toString(16).slice(2, 14));
    const created_at = Date.now() / 1000;
    const non_empty_count = allSlotIds().filter((sid) => !cleanBank.patterns[sid].empty).length;
    const prefix = {
      manual: "Backup",
      hardware_pull: "HW Dump",
      auto_pre_push: "Auto Pre-Push",
      imported: "Imported",
      pre_restore: "Pre-Restore",
    }[kind] || "Snapshot";
    const finalLabel = (label || "").trim().slice(0, 96) || `${prefix} · ${new Date().toLocaleTimeString()}`;

    const record = {
      id,
      created_at,
      label: finalLabel,
      kind,
      device_model: cleanBank.device_model,
      firmware: cleanBank.firmware,
      notes: String(notes || "").trim().slice(0, 500),
      non_empty_count,
      bank: cleanBank,
    };
    if (this.db) {
      // Ask the browser not to clear our backups when the disk gets full.
      // (Only after a click: some browsers show a question.)
      if (globalThis.navigator?.userActivation?.hasBeenActive) navigator.storage?.persist?.().catch(() => {});
      try {
        await this._tx(STORE_SNAPS, "readwrite", (s) => s.put(record));
      } catch (err) {
        // Never go on (e.g. with a push) as if the backup existed.
        throw new Error(`The backup could not be saved in this browser (${err?.name || "storage error"}). Free some space: delete old backups in the VAULT.`);
      }
    } else {
      this.memSnaps.set(id, record);
    }
    return this._meta(record);
  }

  _meta(rec) {
    return {
      id: rec.id,
      created_at: rec.created_at,
      label: rec.label,
      kind: rec.kind,
      device_model: rec.device_model,
      firmware: rec.firmware,
      notes: rec.notes,
      non_empty_count: rec.non_empty_count,
    };
  }

  async listSnapshots() {
    let list = [];
    if (this.db) {
      try {
        list = await this._tx(STORE_SNAPS, "readonly", (s) => s.getAll());
      } catch {
        list = Array.from(this.memSnaps.values());
      }
    } else {
      list = Array.from(this.memSnaps.values());
    }
    return list.sort((a, b) => b.created_at - a.created_at).map((r) => this._meta(r));
  }

  async getSnapshot(id) {
    if (this.db) {
      try {
        const r = await this._tx(STORE_SNAPS, "readonly", (s) => s.get(id));
        if (r) return { ...r, bank: sanitizeBank(r.bank) };
      } catch {}
    }
    const m = this.memSnaps.get(id);
    return m ? { ...m, bank: sanitizeBank(m.bank) } : null;
  }

  async updateSnapshotMeta(id, { label, notes }) {
    const snap = await this.getSnapshot(id);
    if (!snap) return false;
    if (label !== undefined && label !== null) snap.label = String(label).trim().slice(0, 96);
    if (notes !== undefined && notes !== null) snap.notes = String(notes).trim().slice(0, 500);
    this.memSnaps.set(id, snap);
    if (this.db) {
      try {
        await this._tx(STORE_SNAPS, "readwrite", (s) => s.put(snap));
      } catch {}
    }
    return true;
  }

  async deleteSnapshot(id) {
    this.memSnaps.delete(id);
    if (this.db) {
      try {
        await this._tx(STORE_SNAPS, "readwrite", (s) => s.delete(id));
      } catch {}
    }
    return true;
  }

  export303Bak(bank, label = "", notes = "") {
    const clean = sanitizeBank(bank);
    const envelope = {
      format: "SMILEY-303-BACKUP",
      version: 1,
      exported_at: Date.now() / 1000,
      label: label || `SMILEY-303 Backup (${clean.device_model})`,
      notes: String(notes || "").slice(0, 500),
      bank: clean,
    };
    return new Blob([JSON.stringify(envelope, null, 2)], { type: "application/json" });
  }

  import303BakText(jsonText) {
    // Strip dangerous prototype keys during JSON.parse
    const parsed = JSON.parse(jsonText, (k, v) => (k === "__proto__" || k === "constructor" || k === "prototype" ? undefined : v));
    if (!parsed || typeof parsed !== "object") throw new Error("Invalid .303bak JSON");
    const rawBank = parsed.bank || (parsed.patterns ? parsed : null);
    if (!rawBank) throw new Error("No bank payload in .303bak file");
    return {
      bank: sanitizeBank(rawBank),
      label: String(parsed.label || "Imported Backup").slice(0, 96),
      notes: String(parsed.notes || "").slice(0, 500),
    };
  }
}
