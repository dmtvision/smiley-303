"""Copy the UI files shared by both editions from frontend/ (desktop) to web/ (static).

The desktop edition (frontend/) is the source of truth for these files. Edit them there,
then run:  python scripts/sync_web.py
Files that differ between the editions (index.html, js/app.js and the web-only modules)
are not touched. tests/test_server_files.py fails if the copies drift apart.
"""

import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SHARED = [
    "css/style.css",
    "js/audio_engine.js",
    "js/bank_ui.js",
    "js/hardware_ui.js",
    "js/help_text.js",
    "js/mod_core.js",
    "js/mod_ui.js",
    "js/sequencer_ui.js",
    "js/sparkline.js",
    "js/td3_link.js",
    "js/vault_ui.js",
]


def main() -> None:
    for rel in SHARED:
        src, dst = ROOT / "frontend" / rel, ROOT / "web" / rel
        if not dst.exists() or src.read_bytes() != dst.read_bytes():
            shutil.copyfile(src, dst)
            print(f"updated web/{rel}")
    print("web/ is in sync with frontend/.")


if __name__ == "__main__":
    main()
