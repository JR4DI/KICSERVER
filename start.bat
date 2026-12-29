@echo off
title GFX Server - keep this window open
cd /d "%~dp0"
:loop
node server.js
echo.
echo   Server stopped. Starting again in 3 seconds... (close this window to stop it for good)
timeout /t 3 /nobreak >nul
goto loop
