"""Assemble the published web version into ./site (an allow-list: nothing else gets published).

Cloudflare Pages settings:  build command  `python build_site.py`,  output directory  `site`.

The web version is fully static: field_worker.js runs field_core.py in the browser (Pyodide), so
no server code runs online. Only the files below are copied - local configs, exports, notes and
the development tooling are never part of the site.

Usage:  python build_site.py [--out DIR]
"""

import argparse
import shutil
from pathlib import Path

ROOT = Path(__file__).parent

FILES = [
    "index.html",
    "sim_core.js",              # formulas, poses, sweeps, outputs (loaded by index.html)
    "help.html",                # opened in a dialog by index.html, or on its own
    "field_core.py",            # the physics, loaded by the in-browser engine
    "field_worker.js",
    "default_config.json",
    "_headers",                 # Content-Security-Policy etc. (Cloudflare Pages)
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
]
GLOBS = [
    "demos/*.json",
    "vendor/*.whl",             # pinned magpylib wheel, served from the site itself
]

NOT_FOUND = """<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Not found</title></head>
<body style="font-family:system-ui,sans-serif;margin:3rem">
<h1>Not found</h1><p><a href="./">Open Multi-Magnet Simulation</a></p>
</body></html>
"""


def build(out: Path):
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    copied = []
    for name in FILES:
        src = ROOT / name
        if not src.is_file():
            raise SystemExit(f"missing required file: {name}")
        shutil.copy2(src, out / name)
        copied.append(name)
    for pattern in GLOBS:
        matches = sorted(ROOT.glob(pattern))
        if not matches:
            raise SystemExit(f"nothing matches {pattern}")
        for src in matches:
            rel = src.relative_to(ROOT)
            (out / rel.parent).mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, out / rel)
            copied.append(rel.as_posix())
    # A real 404 page: without one, Cloudflare Pages answers unknown paths with index.html
    # (single-page-app mode), and the app's api/health probe must not mistake that for a server.
    (out / "404.html").write_text(NOT_FOUND, encoding="utf-8")
    copied.append("404.html")
    return copied


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--out", default="site", help="output directory (default: site)")
    out = ROOT / ap.parse_args().out
    files = build(out)
    print(f"{len(files)} files -> {out}")
    for f in files:
        print("  " + f)


if __name__ == "__main__":
    main()
