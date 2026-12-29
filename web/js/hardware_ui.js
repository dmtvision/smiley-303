/**
 * Hardware Connection, Behringer TD-3 / TD-3-MO SysEx Configuration & Live MIDI Monitor Drawer.
 */

import { escapeHtml } from "./sparkline.js";

export class HardwareDrawer {
  constructor(rootEl, contentEl, backdropEl, app) {
    this.root = rootEl;
    this.content = contentEl;
    this.backdrop = backdropEl;
    this.app = app;
    this.isOpen = false;

    this.backdrop.addEventListener("click", () => this.close());
  }

  open() {
    this.isOpen = true;
    this.root.classList.remove("hidden");
    this.root.setAttribute("aria-hidden", "false");
    this.render();
  }

  close() {
    this.isOpen = false;
    this.root.classList.add("hidden");
    this.root.setAttribute("aria-hidden", "true");
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  appendMonitorEntry(entry) {
    if (!this.isOpen) return;
    const box = this.content.querySelector("#hw-midi-monitor");
    if (!box) return;
    const div = document.createElement("div");
    div.className = "mon-line";
    div.innerHTML = `<span class="mon-dir ${escapeHtml(entry.dir)}">${escapeHtml(entry.dir)}</span><span>${escapeHtml(entry.kind)}</span><span>${escapeHtml(entry.summary)}${entry.hex ? ` <span style="color:var(--text-muted)">${escapeHtml(entry.hex)}</span>` : ""}</span>`;
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  }

  render() {
    if (!this.isOpen) return;
    const st = this.app.state.status || {};
    const ports = this.app.state.ports || { inputs: [], outputs: [] };
    const cfg = st.config || {};
    const mon = this.app.state.monitor || [];

    this.content.innerHTML = `
      <div class="row-between">
        <span class="gen-label" style="font-size:13px">HARDWARE &amp; SYSEX SETTINGS</span>
        <button class="btn-mini" id="btn-hw-close">✕ CLOSE</button>
      </div>

      ${st.last_error ? `<div class="tip-note" style="border-color:var(--danger);color:#ffd5dc">${escapeHtml(st.last_error)}</div>` : ""}

      <!-- Connection Section -->
      <div class="panel" style="display:flex;flex-direction:column;gap:8px">
        <div class="row-between">
          <strong style="font-family:var(--font-mono);font-size:11px;color:var(--acid)">CONNECTION (USB MIDI)</strong>
          <button class="btn-mini" id="btn-hw-refresh-ports">↻ SCAN PORTS</button>
        </div>

        <div class="cfg-grid">
          <div class="field">
            <label>DEVICE MODEL</label>
            <select id="hw-model">
              <option value="TD-3-MO" ${st.device_model === "TD-3-MO" ? "selected" : ""}>Behringer TD-3-MO</option>
              <option value="TD-3" ${st.device_model === "TD-3" ? "selected" : ""}>Behringer TD-3</option>
            </select>
          </div>
          <div class="field">
            <label>MODE</label>
            <select id="hw-mode">
              <option value="usb" ${!st.simulated ? "selected" : ""}>Real Hardware (USB MIDI)</option>
              <option value="sim" ${st.simulated ? "selected" : ""}>Virtual Simulator</option>
            </select>
          </div>
          <div class="field">
            <label>MIDI IN PORT</label>
            <select id="hw-in-port">
              <option value="">(Auto-detect TD-3)</option>
              ${(ports.inputs || []).map((p) => `<option value="${escapeHtml(p)}" ${st.in_port === p ? "selected" : ""}>${escapeHtml(p)}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label>MIDI OUT PORT</label>
            <select id="hw-out-port">
              <option value="">(Auto-detect TD-3)</option>
              ${(ports.outputs || []).map((p) => `<option value="${escapeHtml(p)}" ${st.out_port === p ? "selected" : ""}>${escapeHtml(p)}</option>`).join("")}
            </select>
          </div>
        </div>

        <div class="row-between">
          <span style="font-family:var(--font-mono);font-size:10.5px;color:var(--text-dim)">FW: ${escapeHtml(st.firmware || "—")}</span>
          <button class="btn-acid" id="btn-hw-connect">CONNECT / APPLY</button>
        </div>
      </div>

      <!-- Behringer SysEx Hardware Configuration -->
      <div class="panel" style="display:flex;flex-direction:column;gap:8px">
        <div class="row-between">
          <strong style="font-family:var(--font-mono);font-size:11px;color:var(--acid)">TD-3 / TD-3-MO SYSEX CONFIG</strong>
          <div class="row">
            <button class="btn-mini" id="btn-cfg-read">↓ READ</button>
            <button class="btn-mini btn-acid" id="btn-cfg-write">↑ WRITE</button>
          </div>
        </div>

        <div class="cfg-grid">
          <div class="field">
            <label>MIDI IN CHANNEL</label>
            <select id="cfg-in-ch">
              ${Array.from({ length: 16 }, (_, i) => `<option value="${i}" ${cfg.midi_in_channel === i ? "selected" : ""}>Ch ${i + 1}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label>MIDI OUT CHANNEL</label>
            <select id="cfg-out-ch">
              ${Array.from({ length: 16 }, (_, i) => `<option value="${i}" ${cfg.midi_out_channel === i ? "selected" : ""}>Ch ${i + 1}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label>CLOCK SOURCE (0x1B)</label>
            <select id="cfg-clk-src">
              <option value="0" ${cfg.clock_source === 0 ? "selected" : ""}>Internal</option>
              <option value="1" ${cfg.clock_source === 1 ? "selected" : ""}>MIDI DIN</option>
              <option value="2" ${cfg.clock_source === 2 ? "selected" : ""}>MIDI USB</option>
              <option value="3" ${cfg.clock_source === 3 ? "selected" : ""}>Analog Trigger</option>
            </select>
          </div>
          <div class="field">
            <label>CLOCK RATE (0x1A)</label>
            <select id="cfg-clk-rate">
              <option value="0" ${cfg.clock_rate === 0 ? "selected" : ""}>1 PPS</option>
              <option value="1" ${cfg.clock_rate === 1 ? "selected" : ""}>2 PPQ</option>
              <option value="2" ${cfg.clock_rate === 2 ? "selected" : ""}>24 PPQ</option>
              <option value="8" ${cfg.clock_rate === 8 ? "selected" : ""}>48 PPQ</option>
            </select>
          </div>
          <div class="field">
            <label>CLOCK POLARITY (0x19)</label>
            <select id="cfg-clk-pol">
              <option value="0" ${cfg.clock_polarity === 0 ? "selected" : ""}>Fall</option>
              <option value="1" ${cfg.clock_polarity === 1 ? "selected" : ""}>Rise</option>
            </select>
          </div>
          <div class="field">
            <label>ACCENT THRESHOLD (0x1C): <span id="cfg-acc-lbl">${cfg.accent_velocity ?? 96}</span></label>
            <input type="range" id="cfg-acc-vel" min="1" max="126" value="${cfg.accent_velocity ?? 96}" style="accent-color:var(--acid)" />
          </div>
          <div class="field">
            <label>KEY PRIORITY (0x12)</label>
            <select id="cfg-key-prio">
              <option value="0" ${cfg.key_priority === 0 ? "selected" : ""}>Low Note</option>
              <option value="1" ${cfg.key_priority === 1 ? "selected" : ""}>High Note</option>
              <option value="2" ${cfg.key_priority === 2 ? "selected" : ""}>Last Note</option>
            </select>
          </div>
          <div class="field">
            <label>MULTI-TRIGGER (0x14)</label>
            <select id="cfg-multi-trig">
              <option value="0" ${!cfg.multi_trigger ? "selected" : ""}>Single (Classic 303)</option>
              <option value="1" ${cfg.multi_trigger ? "selected" : ""}>Multi-Trigger</option>
            </select>
          </div>
          <div class="field">
            <label>PITCH BEND (0x11)</label>
            <input type="number" id="cfg-pb" min="0" max="12" value="${cfg.pitch_bend_range ?? 2}" />
          </div>
          <div class="field">
            <label>MIDI TRANSPOSE (0x0F)</label>
            <input type="number" id="cfg-trans" min="-12" max="12" value="${cfg.midi_transpose ?? 0}" />
          </div>
        </div>
      </div>

      <!-- Engine Timing & Safety Settings -->
      <div class="panel" style="display:flex;flex-direction:column;gap:8px">
        <strong style="font-family:var(--font-mono);font-size:11px;color:var(--acid)">ENGINE TIMING &amp; LIVE MIDI</strong>
        <div class="cfg-grid">
          <div class="field">
            <label>SWING (LIVE/SYNTH ONLY): <span id="eng-swing-lbl">${Math.round((st.swing || 0.5) * 100)}%</span></label>
            <input type="range" id="eng-swing" min="50" max="66" value="${Math.round((st.swing || 0.5) * 100)}" style="accent-color:var(--acid)" />
          </div>
          <div class="field">
            <label>SYSEX FLASH PACING (ms)</label>
            <input type="number" id="eng-pacing" min="20" max="200" value="${st.sysex_pacing_ms ?? 65}" />
          </div>
          <div class="field">
            <label>LIVE MIDI OCTAVE OFFSET</label>
            <input type="number" id="eng-offset" min="-24" max="36" step="12" value="${st.live_midi_offset ?? 12}" />
          </div>
          <div class="field">
            <label>SEND MIDI CLOCK (0xFA/0xF8)</label>
            <select id="eng-clock-tx">
              <option value="0" ${!st.send_midi_clock ? "selected" : ""}>OFF (Safe for Live MIDI Notes)</option>
              <option value="1" ${st.send_midi_clock ? "selected" : ""}>ON (Drive HW Internal Sequencer)</option>
            </select>
          </div>
        </div>
        <button class="btn-mini" id="btn-eng-apply">APPLY ENGINE SETTINGS</button>
      </div>

      <!-- Live MIDI / SysEx Monitor -->
      <div class="panel" style="display:flex;flex-direction:column;gap:6px">
        <strong style="font-family:var(--font-mono);font-size:11px;color:var(--acid)">LIVE MIDI / SYSEX MONITOR</strong>
        <div class="midi-monitor" id="hw-midi-monitor">
          ${mon
            .map(
              (m) =>
                `<div class="mon-line"><span class="mon-dir ${escapeHtml(m.dir)}">${escapeHtml(m.dir)}</span><span>${escapeHtml(m.kind)}</span><span>${escapeHtml(m.summary)}${m.hex ? ` <span style="color:var(--text-muted)">${escapeHtml(m.hex)}</span>` : ""}</span></div>`
            )
            .join("")}
        </div>
      </div>
    `;

    this._bindEvents();
    const box = this.content.querySelector("#hw-midi-monitor");
    if (box) box.scrollTop = box.scrollHeight;
  }

  _bindEvents() {
    const q = (sel) => this.content.querySelector(sel);
    q("#btn-hw-close").addEventListener("click", () => this.close());

    q("#btn-hw-refresh-ports").addEventListener("click", async () => {
      const ports = await this.app.api("/api/ports");
      if (ports) {
        this.app.state.ports = ports;
        this.render();
        this.app.toast(`Scanned MIDI ports (${(ports.outputs || []).length} outputs found).`);
      }
    });

    q("#btn-hw-connect").addEventListener("click", async () => {
      const simulate = q("#hw-mode").value === "sim";
      const res = await this.app.api("/api/hardware/connect", {
        method: "POST",
        body: JSON.stringify({
          in_port: q("#hw-in-port").value || null,
          out_port: q("#hw-out-port").value || null,
          simulate,
          device_model: q("#hw-model").value,
        }),
      });
      if (res) {
        this.app.link.rememberChoice(simulate);
        this.app.state.status = res.status;
        this.app.state.ports = res.ports;
        this.app.syncTopbar();
        this.app.renderAll();
        this.render();
        this.app.toast(res.status.connected ? `Connected: ${res.status.device_model}` : res.status.last_error, !res.status.connected);
      }
    });

    q("#cfg-acc-vel").addEventListener("input", (e) => {
      q("#cfg-acc-lbl").textContent = e.target.value;
    });
    q("#eng-swing").addEventListener("input", (e) => {
      q("#eng-swing-lbl").textContent = `${e.target.value}%`;
    });

    q("#btn-cfg-read").addEventListener("click", async () => {
      const res = await this.app.api("/api/hardware/config");
      if (res) {
        this.app.state.status = res.status;
        this.render();
        this.app.toast("Read hardware SysEx configuration.");
      }
    });

    q("#btn-cfg-write").addEventListener("click", async () => {
      const payload = {
        midi_in_channel: Number(q("#cfg-in-ch").value),
        midi_out_channel: Number(q("#cfg-out-ch").value),
        clock_source: Number(q("#cfg-clk-src").value),
        clock_rate: Number(q("#cfg-clk-rate").value),
        clock_polarity: Number(q("#cfg-clk-pol").value),
        accent_velocity: Number(q("#cfg-acc-vel").value),
        key_priority: Number(q("#cfg-key-prio").value),
        multi_trigger: q("#cfg-multi-trig").value === "1",
        pitch_bend_range: Number(q("#cfg-pb").value),
        midi_transpose: Number(q("#cfg-trans").value),
      };
      const res = await this.app.api("/api/hardware/config", { method: "POST", body: JSON.stringify(payload) });
      if (res) {
        this.app.state.status = res.status;
        this.app.toast("Hardware SysEx configuration written!");
      }
    });

    q("#btn-eng-apply").addEventListener("click", async () => {
      const res = await this.app.api("/api/transport", {
        method: "POST",
        body: JSON.stringify({
          swing: Number(q("#eng-swing").value) / 100,
          sysex_pacing_ms: Number(q("#eng-pacing").value),
          live_midi_offset: Number(q("#eng-offset").value),
          send_midi_clock: q("#eng-clock-tx").value === "1",
        }),
      });
      if (res) {
        this.app.state.status = res.status;
        this.app.toast("Engine timing & live MIDI settings updated.");
      }
    });
  }
}
