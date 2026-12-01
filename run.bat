@echo off
setlocal
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
  echo Creating project virtual environment...
  py -3 -m venv .venv
  if errorlevel 1 goto failed
)

.venv\Scripts\python.exe -c "import flask, mcp, pypdf" >nul 2>&1
if errorlevel 1 (
  echo Installing project dependencies...
  .venv\Scripts\python.exe -m pip install -r requirements.txt
  if errorlevel 1 goto failed
)

rem The Keysight database key is entered in the web page (masked, kept in memory only).
rem If KMSIC_DB_KEY is already set in your Windows environment, it is used automatically.

set "APP_PORT=52101"
start "Keysight MCP Workbench server" /min .venv\Scripts\python.exe app.py
exit /b 0

:failed
echo.
echo Setup failed. Check that Python 3 is installed and try again.
pause
exit /b 1
