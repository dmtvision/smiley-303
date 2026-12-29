/**
 * Shared music notation & crisp SVG sparkline / rotary knob helpers for SMILEY-303.
 */

export const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export const MIN_PITCH = 12; // C1 (0x0C)
export const MAX_PITCH = 48; // C4 (0x30)

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function pitchToName(pitch) {
  const p = Math.max(MIN_PITCH, Math.min(MAX_PITCH, Math.round(pitch)));
  return `${NOTE_NAMES[p % 12]}${Math.floor(p / 12)}`;
}

export function isBlackKey(pitch) {
  return [1, 3, 6, 8, 10].includes(pitch % 12);
}

/**
 * Render a minimalist Acid Smiley SVG mini-piano-roll sparkline for any 16-step pattern.
 * Yellow (#FFE600) = Accents, Cyan (#00E5FF) = Slide arcs, Off-White = Normal steps.
 */
export function renderPatternSparklineSVG(pattern, width = 120, height = 30) {
  if (!pattern || !pattern.steps) return "";
  const len = Math.max(1, Math.min(16, pattern.length || 16));
  const steps = pattern.steps;
  const colW = width / len;

  // Compute local pitch span so melody contour is always legible
  const activePitches = steps
    .slice(0, len)
    .filter((s) => s.gate !== "rest")
    .map((s) => s.pitch);

  if (activePitches.length === 0) {
    return `<svg class="slot-sparkline" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">
      <line x1="2" y1="${height / 2}" x2="${width - 2}" y2="${height / 2}" stroke="#28282f" stroke-width="1" stroke-dasharray="2 3"/>
    </svg>`;
  }

  const minP = Math.min(...activePitches) - 2;
  const maxP = Math.max(...activePitches) + 2;
  const span = Math.max(12, maxP - minP);

  const yFor = (p) => {
    const norm = (p - minP) / span;
    return height - 4 - norm * (height - 8);
  };

  let parts = [];
  // Subtle beat markers
  const perBeat = pattern.triplet ? 3 : 4;
  for (let b = perBeat; b < len; b += perBeat) {
    const bx = (b * colW).toFixed(1);
    parts.push(`<line x1="${bx}" y1="1" x2="${bx}" y2="${height - 1}" stroke="#1f1f25" stroke-width="0.8"/>`);
  }

  // Slide arcs first (under notes)
  for (let i = 0; i < len; i++) {
    const st = steps[i];
    if (st.gate === "rest" || !st.slide) continue;
    const nxtIdx = (i + 1) % len;
    const nxt = steps[nxtIdx];
    if (nxt.gate === "rest") continue;
    if (nxtIdx > i) {
      const x1 = i * colW + colW * 0.5;
      const y1 = yFor(st.pitch);
      const x2 = nxtIdx * colW + colW * 0.5;
      const y2 = yFor(nxt.pitch);
      parts.push(
        `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#00E5FF" stroke-width="1.6" stroke-linecap="round"/>`
      );
    }
  }

  // Step bars/dots
  for (let i = 0; i < len; i++) {
    const st = steps[i];
    if (st.gate === "rest") continue;
    const x = i * colW + 1;
    const w = Math.max(2, colW - 2);
    const y = yFor(st.pitch);
    const fill = st.accent ? "#FFE600" : st.gate === "tie" ? "#777788" : "#D6D6E0";
    const h = st.accent ? 3.8 : 2.6;
    parts.push(
      `<rect x="${x.toFixed(1)}" y="${(y - h / 2).toFixed(1)}" width="${w.toFixed(1)}" height="${h}" rx="1" fill="${fill}"/>`
    );
  }

  return `<svg class="slot-sparkline" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">${parts.join("")}</svg>`;
}

/**
 * Render a minimalist SVG rotary clock-face knob (0..100 maps -135deg to +135deg).
 */
export function renderKnobSVG(val0to100, size = 34, accentColor = "#FFE600") {
  const v = Math.max(0, Math.min(100, Number(val0to100) || 0));
  const deg = -135 + (v / 100) * 270;
  const rad = ((deg - 90) * Math.PI) / 180;
  const cx = size / 2;
  const cy = size / 2;
  const r = size * 0.38;
  const x2 = cx + Math.cos(rad) * (r - 2);
  const y2 = cy + Math.sin(rad) * (r - 2);

  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="#18181c" stroke="#363640" stroke-width="1.5"/>
    <circle cx="${cx}" cy="${cy}" r="2" fill="#2c2c34"/>
    <line x1="${cx}" y1="${cy}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${accentColor}" stroke-width="2.2" stroke-linecap="round"/>
  </svg>`;
}
