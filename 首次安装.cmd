@echo off
chcp 65001 >nul
echo Krea2 Share Studio 0.3.1
echo [1] Workbench only
echo [2] Workbench + optional Nightfall gallery
choice /C 12 /N /M "Choose 1 or 2: "
if errorlevel 2 goto gallery
call "%~dp0启动工作台.cmd"
exit /b
:gallery
call "%~dp0安装可选夜幕.cmd"
