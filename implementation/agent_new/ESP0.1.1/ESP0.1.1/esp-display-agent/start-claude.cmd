@echo off
setlocal
node "%~dp0host\claude-session.mjs" --terminal %*
if errorlevel 1 pause
