@echo off
chcp 65001 >nul
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 20+ is required. Install it before starting.
  pause
  exit /b 1
)
node "%~dp0app\scripts\launch.mjs"
if errorlevel 1 pause
