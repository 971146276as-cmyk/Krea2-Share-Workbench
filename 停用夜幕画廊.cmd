@echo off
chcp 65001 >nul
node "%~dp0app\scripts\install-gallery.mjs" --disable
if errorlevel 1 pause
