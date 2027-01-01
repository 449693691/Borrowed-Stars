@echo off
setlocal
powershell.exe -NoProfile -File "%~dp0Activate-Host.ps1"
if errorlevel 1 pause
