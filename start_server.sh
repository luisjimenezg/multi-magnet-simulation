#!/bin/sh
# Start the local version of Magnet Sim and open it in the default browser (macOS / Linux).
#   sh start_server.sh            (or ./start_server.sh)
#   sh start_server.sh --port 8001
# The first start creates a private Python environment (.venv) and installs the dependencies;
# later starts reuse it. Press Ctrl+C to stop the server.
# Set MAGNETSIM_NO_BROWSER=1 to start without opening the browser.
set -e
cd "$(dirname "$0")"
VENV=.venv
VPY="$VENV/bin/python"

if [ ! -x "$VPY" ] || ! cmp -s requirements.txt "$VENV/requirements.installed"; then
  PY=$(command -v python3 || command -v python || true)
  if [ -z "$PY" ]; then
    echo "Python 3 was not found. Install Python 3.11 or newer (https://www.python.org/downloads/) and try again."
    exit 1
  fi
  echo "Setting up the Python environment in $VENV - only needed once, takes a minute..."
  [ -x "$VPY" ] || "$PY" -m venv "$VENV"
  "$VPY" -m pip install --disable-pip-version-check -q -r requirements.txt
  cp requirements.txt "$VENV/requirements.installed"
fi

PORT=8000
prev=""
for a in "$@"; do
  [ "$prev" = "--port" ] && PORT="$a"
  prev="$a"
done
URL="http://localhost:$PORT/index.html"
if [ -z "$MAGNETSIM_NO_BROWSER" ]; then
  ( sleep 2; if command -v open >/dev/null 2>&1; then open "$URL"; else xdg-open "$URL"; fi ) >/dev/null 2>&1 &
fi

exec "$VPY" server.py "$@"
