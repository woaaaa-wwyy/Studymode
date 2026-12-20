@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [study-v4] Error: Node.js (>= 20) not found in PATH.
  echo Please install Node.js from https://nodejs.org/ and retry.
  pause
  exit /b 1
)
set PORT=%STUDY_PORT%
if "%PORT%"=="" set PORT=3741
echo [study-v4] Starting local server on http://127.0.0.1:%PORT% ...
start "" cmd /c "timeout /t 1 /nobreak >nul && start http://127.0.0.1:%PORT%"
node core-server.mjs
pause
