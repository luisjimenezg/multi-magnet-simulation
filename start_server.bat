@echo off
rem Launch the Magnet Sim backend and open the app in the default browser.
rem Double-click this file, or run it from any folder: it always starts from its own directory.
rem Close this window (or press Ctrl+C) to stop the server.

cd /d "%~dp0"

where python >nul 2>nul
if errorlevel 1 (
  echo Python was not found on PATH. Install Python 3 and run:  pip install -r requirements.txt
  pause
  exit /b 1
)

rem Open the browser after a short delay so the server is listening by then.
start "" /b cmd /c "ping -n 3 127.0.0.1 >nul & start "" http://localhost:8000/index.html"

python server.py
if errorlevel 1 (
  echo.
  echo The server stopped with an error. If port 8000 is already in use, another copy is probably
  echo running. If a module is missing, run:  pip install -r requirements.txt
  pause
)
