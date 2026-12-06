@echo off
cd /d "%~dp0"
node host/dog.mjs
if errorlevel 1 pause
