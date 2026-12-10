# Security & Privacy Policy

## Privacy-First Architecture

SMILEY-303 is designed to run **100% locally** with zero cloud dependencies:

- **Zero Telemetry & Zero Tracking:** Neither the desktop application nor the static web edition (`web/`) sends analytics, crash reports, cookies, or usage metrics.
- **Zero External Assets:** All CSS, SVG, JavaScript, and WebAudio synthesis code are self-contained — no external CDNs, no Google Fonts, no third-party scripts.
- **Local-Only Backups:**
  - Desktop edition stores snapshots strictly on your local disk (`data/vault.db`, git-ignored).
  - Static web edition stores snapshots strictly inside your own browser (`IndexedDB`) and enforces `Content-Security-Policy: connect-src 'none'`, blocking all outbound network connections at the browser level.

## Security Hardening

- **Strict Content Security Policy (CSP):** Both editions ship strict CSP directives; `web/_headers` adds `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and `Permissions-Policy: midi=(self)`.
- **XSS Protection:** All user-supplied strings (pattern names, snapshot labels, notes, MIDI port names, imported filenames) are HTML-escaped prior to DOM rendering.
- **Safe File Parsing:** Imported `.303bak`, `.seq`, `.syx`, and `.mid` files are validated for maximum file size (5 MB), schema bounds, and prototype-pollution keys (`__proto__`, `constructor`, `prototype`) before loading.
- **Localhost Binding:** The desktop backend binds strictly to `127.0.0.1` by default (never `0.0.0.0`).

## Reporting a Vulnerability

If you discover a security issue, please report it privately via **GitHub Security Advisories** on the repository rather than opening a public issue.
