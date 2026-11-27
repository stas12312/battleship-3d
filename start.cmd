@echo off
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js is required. Install it and add it to PATH.
  pause
  exit /b 1
)
echo Open the Local address in your browser. Share the LAN address with your opponent.
echo Press Ctrl+C to stop the server.
node server.mjs
if errorlevel 1 pause
