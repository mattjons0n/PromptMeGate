@echo off
REM Windows: double-click to start PromptMe Gate.
cd /d "%~dp0"
if not exist .venv ( py -3 -m venv .venv && .venv\Scripts\pip install -q -r requirements.txt )
start "" http://localhost:5050
.venv\Scripts\python app.py
