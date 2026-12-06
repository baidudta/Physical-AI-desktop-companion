@echo off
chcp 65001 >nul
cd /d "%~dp0"
node "%~dp0host\replay-hotkey.mjs" --walk-check
if errorlevel 1 pause
