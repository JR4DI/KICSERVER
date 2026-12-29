#!/bin/bash
# Mac version of start.bat: double-click to run the GFX server, restarting it if it stops.
printf '\033]0;GFX Server - keep this window open\007'
cd "$(dirname "$0")" || exit 1

# find node even when the Terminal profile has not added it to PATH
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Get it from https://nodejs.org and run this again."
  read -r -p "Press Enter to close."
  exit 1
fi

# macOS AirPlay Receiver uses port 5000, the server's default
port="${PORT:-$(node -p 'require("./config.json").port || 5000' 2>/dev/null || echo 5000)}"
if lsof -nP -iTCP:"$port" -sTCP:LISTEN 2>/dev/null | grep -q '^ControlCe'; then
  echo
  echo "  Port $port is taken by the Mac's AirPlay Receiver."
  echo "  Turn it off: System Settings > General > AirDrop & Handoff > AirPlay Receiver"
  echo "  then run this again."
  echo
  read -r -p "  Press Enter to close."
  exit 1
fi

trap 'exit 0' INT TERM HUP
caffeinate -dims -w $$ &   # keep the Mac awake while the server runs
while true; do
  node server.js
  echo
  echo "  Server stopped. Starting again in 3 seconds... (close this window to stop it for good)"
  sleep 3
done
