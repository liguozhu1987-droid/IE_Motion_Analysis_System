@echo off
rem ============================================================
rem  IE-Platform foreground start
rem  - Logs print to this console window
rem  - Ctrl+C = graceful shutdown (closes DB pool, removes PID file)
rem  - Close window / taskkill = hard stop (safe for this stateless API)
rem ============================================================
cd /d %~dp0
if not exist "IE-Platform.exe" (
  echo [FAIL] IE-Platform.exe is missing from this directory.
  exit /b 1
)
if not exist ".env" (
  echo [FAIL] .env is missing. Run configure-server.ps1 from an elevated PowerShell first.
  exit /b 1
)
if not exist "web\dist\index.html" (
  echo [FAIL] web\dist\index.html is missing; refusing to start an incomplete release.
  exit /b 1
)
echo Starting IE-Platform on http://127.0.0.1:3001 ...
echo Browse through the configured HTTPS reverse proxy after local health checks pass.
echo.
IE-Platform.exe run
