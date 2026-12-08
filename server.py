"""
Field-computation backend for multi-magnet-simulation.

Serves the static app (index.html + configs) and exposes POST /api/field, which
computes the magnetic field of an array of posed magnets at a set of sensors
using Magpylib's analytic solutions (the physics itself is in field_core.py,
shared with the in-browser engine of the web version).

When the app finds this server (GET /api/health) it uses it - native Python is
the fastest engine; otherwise it falls back to computing in the browser.

Run:
    pip install -r requirements.txt
    python server.py
    # open http://localhost:8000/index.html
"""

import argparse
import socket
import sys
from pathlib import Path

from flask import Flask, jsonify, request, send_from_directory

import magpylib as magpy

# The physics lives in field_core.py, which the web version also runs in the browser.
# Re-exported here so `from server import build_sources` (test_backend.py) keeps working.
from field_core import build_sources, compute_field, compute_request, _short_error  # noqa: F401

ROOT = Path(__file__).parent
PORT = 8000

app = Flask(__name__, static_folder=None)


def _site_headers(path=ROOT / "_headers"):
    """Headers of the "/*" block of the Cloudflare Pages ``_headers`` file.

    Applied to every local response as well, so the published site's Content-Security-Policy
    (which backs the "designs stay on your computer" statement) is exercised locally too.
    """
    headers, block = {}, None
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return headers
    for line in lines:
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if not line[0].isspace():
            block = line.strip()
        elif block == "/*" and ":" in line:
            name, value = line.strip().split(":", 1)
            headers[name.strip()] = value.strip()
    return headers


SITE_HEADERS = _site_headers()


@app.after_request
def _add_site_headers(resp):
    for name, value in SITE_HEADERS.items():
        resp.headers.setdefault(name, value)
    return resp


@app.post("/api/field")
def field():
    """Field for a request body (plain or ``frames`` form, see field_core.compute_request).

    Invalid input returns 400 ``{error}`` rather than an HTML 500, so the client can tell
    "bad geometry" apart from "backend not running".
    """
    data = request.get_json(force=True)
    try:
        return jsonify({"results": compute_request(data)})
    except Exception as e:
        app.logger.warning("bad /api/field request: %s", e)
        return jsonify({"error": _short_error(e)}), 400


@app.get("/api/health")
def health():
    return jsonify({"ok": True, "magpylib": getattr(magpy, "__version__", "?")})


@app.get("/")
def index():
    return send_from_directory(ROOT, "index.html")


@app.get("/<path:filename>")
def static_files(filename):
    return send_from_directory(ROOT, filename)


def _port_in_use(port):
    """True if something already accepts connections on 127.0.0.1:port.

    Needed on Windows: Werkzeug binds with SO_REUSEADDR, which there lets a SECOND server bind
    the same port silently. Requests then keep going to the first (possibly outdated) copy,
    so new backend features appear not to work.
    """
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", port)) == 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Magnet Sim backend")
    parser.add_argument("--port", type=int, default=PORT, help=f"port to serve on (default {PORT})")
    port = parser.parse_args().port
    if _port_in_use(port):
        print(f"Port {port} is already in use - another server (maybe an older copy of server.py)\n"
              f"is running. Stop it first, or start this one with --port <other port>.")
        sys.exit(1)
    print(f"Magpylib {getattr(magpy, '__version__', '?')} — serving on http://localhost:{port}")
    app.run(host="127.0.0.1", port=port, debug=False)
