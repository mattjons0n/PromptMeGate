#!/usr/bin/env bash
# Double-click on macOS (or run ./start.command) to start PromptMe Gate and open it in the browser.
cd "$(dirname "$0")"
set -e
if [ ! -d .venv ]; then
  echo "First run: creating Python environment..."
  python3 -m venv .venv
  ./.venv/bin/pip install -q -r requirements.txt
fi
PORT=$(./.venv/bin/python -c "import app; print(app.load_config()['app']['port'])")
PAGE=$(./.venv/bin/python -c "import app; print('settings' if app.is_configured(app.load_config()) else '')")
( sleep 2; open "http://localhost:${PORT}/${PAGE}" 2>/dev/null || xdg-open "http://localhost:${PORT}/${PAGE}" 2>/dev/null ) &
exec ./.venv/bin/python app.py
