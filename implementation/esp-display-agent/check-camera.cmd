@echo off
cd /d "%~dp0"
if not exist ".venv-dog\Scripts\python.exe" (
  echo Run setup-dog.ps1 first.
  pause
  exit /b 1
)
".venv-dog\Scripts\python.exe" host\camera_check.py %*
pause
