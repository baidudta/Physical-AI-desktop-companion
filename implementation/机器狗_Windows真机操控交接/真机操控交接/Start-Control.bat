@echo off
cd /d "%~dp0"
powershell.exe -NoLogo -NoProfile -File "%~dp0keyboard.ps1"
if errorlevel 1 pause
