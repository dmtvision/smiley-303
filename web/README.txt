SMILEY-303 — Standalone Static Web Edition
==========================================

This folder is 100% static (HTML + CSS + ES Modules). Upload its contents directly
to any HTTPS static web host — no backend server, no database, no build step:

- GitHub Pages (serve from /web or copy contents to gh-pages branch)
- Cloudflare Pages (drag-and-drop this folder)
- Netlify (drag-and-drop this folder; _headers is applied automatically)
- Vercel / S3 / Apache / Nginx

Requirements for USB Hardware Control (WebMIDI + SysEx):
- Browser: Chrome, Edge, or Opera (WebMIDI SysEx is required for TD-3 / TD-3-MO)
- Origin: HTTPS (or http://localhost for local testing)
- On Windows: close Behringer SynthTribe or any DAW holding the TD-3 USB port.

Privacy & Security Guarantees:
- Zero telemetry, zero analytics, zero cookies, zero external CDNs or fonts.
- Strict Content Security Policy (connect-src 'none') blocks all outbound requests.
- Backups and Vault history stay 100% private in the visitor's own browser (IndexedDB).
- Compatible .303bak, .seq, .syx, and .mid files interchange seamlessly with the desktop app.
