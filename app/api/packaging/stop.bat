@echo off
rem ============================================================
rem  IE-Platform stop
rem  Uses the exe's built-in stop subcommand (reads ie-platform.pid,
rem  kills that PID). No taskkill / PATH dependency.
rem ============================================================
cd /d %~dp0
IE-Platform.exe stop
if errorlevel 1 (
  echo [FAIL] Stop command failed. Check the service status and ie-platform.pid.
  exit /b 1
)
