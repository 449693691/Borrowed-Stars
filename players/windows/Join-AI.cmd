@echo off
setlocal
powershell.exe -NoProfile -File "%~dp0Join-AI.ps1"
if errorlevel 1 pause
