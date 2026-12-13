@echo off
rem WRITE OUT on Windows: double-click to set up (runs setup.ps1: checks the machine, downloads models + llama.cpp).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1" %*
set RC=%ERRORLEVEL%
pause
exit /b %RC%
