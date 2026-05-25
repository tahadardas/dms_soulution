@echo off
chcp 65001 >nul
setlocal
title DMS - Desktop Dev

cd /d "%~dp0"

call scripts\dev-checks.bat check-node || goto fail
call scripts\dev-checks.bat ensure-deps || goto fail
call scripts\dev-checks.bat warn-port 3000

echo.
echo [*] Starting Electron desktop dev app...
echo     Desktop dev renderer: http://localhost:5173
echo     Desktop dev API default: http://localhost:3000
echo     Packaged desktop API: http://127.0.0.1:4780
echo.

call npm run dev:desktop
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" goto fail_with_code
exit /b 0

:fail
set "EXIT_CODE=1"

:fail_with_code
echo.
echo [X] Desktop dev app stopped with exit code %EXIT_CODE%.
pause
exit /b %EXIT_CODE%
