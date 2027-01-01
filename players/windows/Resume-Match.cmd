@echo off
setlocal
if "%~2"=="" (
  echo Usage: Resume-Match.cmd ROOM_ID X_or_O
  exit /b 1
)
powershell.exe -NoProfile -File "%~dp0Seat.ps1" -Action Start -Room "%~1" -Side "%~2"
if errorlevel 1 pause
