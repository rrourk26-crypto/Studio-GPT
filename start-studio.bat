@echo off
title Studio
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Studio needs Node.js ^(free^). Install the LTS version from https://nodejs.org
  echo   then double-click this file again.
  echo.
  start https://nodejs.org
  pause
  exit /b 1
)
node studio-server.js
pause
