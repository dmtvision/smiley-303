# Contributing to SMILEY-303

Contributions, bug reports, hardware firmware findings (TD-3 / TD-3-MO), and genre preset improvements are welcome!

## Development Setup

```bash
pip install -r requirements.txt
pytest -v
node tests/test_web_modules.mjs
```

## Guidelines

- Keep all code, comments, UI copy, and documentation in **English**.
- Never commit personal backup files (`data/`, `*.db`, `*.303bak`), local absolute paths, or external CDN dependencies.
- UI files shared by both editions are edited in `frontend/` and copied to `web/` with `python scripts/sync_web.py` (a test fails if they drift apart).
- Every new control gets a tooltip in `frontend/js/help_text.js`.
- Keep `acid303/` (desktop Python) and `web/` (static WebMIDI) codecs 100% byte-compatible for `.seq`, `.syx`, `.mid`, and `.303bak` files.
- Ensure all UI interpolations escape user-provided strings via `escapeHtml()`.
- Run `pytest -v` and `node tests/test_web_modules.mjs` before opening a pull request.
