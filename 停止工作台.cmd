@echo off
chcp 65001 >nul
node "%~dp0app\scripts\stop.mjs"
if errorlevel 1 pause
