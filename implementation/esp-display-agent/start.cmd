@echo off
cd /d "%~dp0"
node host/main.mjs %*
if errorlevel 1 pause
