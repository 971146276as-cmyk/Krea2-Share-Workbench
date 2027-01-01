@echo off
chcp 65001 >nul
node "%~dp0app\scripts\launch.mjs" --preview
if errorlevel 1 pause
