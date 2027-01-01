@echo off
chcp 65001 >nul
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 20+ is required. Install it before running model setup.
  pause
  exit /b 1
)
node "%~dp0app\scripts\setup-models.mjs" --interactive
set "KREA2_SETUP_ERROR=%errorlevel%"
pause
exit /b %KREA2_SETUP_ERROR%
