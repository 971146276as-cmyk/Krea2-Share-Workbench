@echo off
chcp 65001 >nul
node "%~dp0app\scripts\launch.mjs" --no-open
if errorlevel 1 goto fail
node "%~dp0app\scripts\install-gallery.mjs"
if errorlevel 1 goto fail
exit /b 0
:fail
pause
