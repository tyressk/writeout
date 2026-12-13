@echo off
rem WRITE OUT on Windows: double-click to play (runs play.ps1; see it for the options).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0play.ps1" %*
set RC=%ERRORLEVEL%
if not "%RC%"=="0" pause
exit /b %RC%
