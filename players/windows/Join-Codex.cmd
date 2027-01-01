@echo off
setlocal
powershell.exe -NoProfile -File "%~dp0Seat.ps1" -Action Join
if errorlevel 1 pause
