@echo off
rem Start the local version of Magnet Sim and open it in the default browser.
rem Double-click this file, or run it from any folder: it always starts from its own directory.
rem The first start creates a private Python environment (.venv) and installs the dependencies;
rem later starts reuse it. Close this window (or press Ctrl+C) to stop the server.
rem Set MAGNETSIM_NO_BROWSER=1 to start without opening the browser.

setlocal
cd /d "%~dp0"
set "VENV=.venv"
set "VPY=%VENV%\Scripts\python.exe"

if not exist "%VPY%" goto install
fc /b requirements.txt "%VENV%\requirements.installed" >nul 2>nul
if errorlevel 1 goto install
goto run

:install
where python >nul 2>nul
if errorlevel 1 (
  echo Python was not found. Install Python 3.11 or newer from https://www.python.org/downloads/
  echo and tick "Add python.exe to PATH" in the installer, then start this file again.
  pause
  exit /b 1
)
echo Setting up the Python environment in %VENV% - only needed once, takes a minute...
if not exist "%VPY%" python -m venv "%VENV%"
if not exist "%VPY%" (
  echo Could not create the Python environment.
  pause
  exit /b 1
)
"%VPY%" -m pip install --disable-pip-version-check -q -r requirements.txt
if errorlevel 1 (
  echo Installing the dependencies failed - see the messages above.
  pause
  exit /b 1
)
copy /y requirements.txt "%VENV%\requirements.installed" >nul

:run
rem Open the browser after a short delay so the server is listening by then.
if not defined MAGNETSIM_NO_BROWSER start "" /b cmd /c "ping -n 3 127.0.0.1 >nul & start "" http://localhost:8000/index.html"

"%VPY%" server.py %*
if errorlevel 1 (
  echo.
  echo The server stopped with an error. If port 8000 is already in use, another copy is probably
  echo running - close that window first. If a module is missing, delete the .venv folder and
  echo start this file again to reinstall.
  pause
)
