@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
cd /d "%~dp0"
if exist "data\server.pid" (
  set /p SPID=<data\server.pid
  if "!SPID!"=="" (
    echo [study-v4] Empty PID file, removing data\server.pid
    del /f /q data\server.pid >nul 2>nul
    exit /b 1
  )
  echo [study-v4] Stopping server PID !SPID! ...
  taskkill /PID !SPID! /F
  if errorlevel 1 (
    echo [study-v4] Failed to stop PID !SPID! ^(process may already have exited^).
  ) else (
    del /f /q data\server.pid >nul 2>nul
    echo [study-v4] Stopped cleanly.
  )
) else (
  echo [study-v4] No data\server.pid found.
)
