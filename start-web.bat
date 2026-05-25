@echo off
chcp 65001 >nul
setlocal
title DMS - Web Dev

cd /d "%~dp0"

call scripts\dev-checks.bat check-node || goto fail
call scripts\dev-checks.bat ensure-deps || goto fail
call scripts\dev-checks.bat warn-port 3000

echo.
echo [*] Starting Web dev server...
echo     Web dev: http://localhost:5173
echo     API proxy target: http://localhost:3000
echo.

call npm run dev:web
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" goto fail_with_code
exit /b 0

:fail
set "EXIT_CODE=1"

:fail_with_code
echo.
echo [X] Web dev server stopped with exit code %EXIT_CODE%.
pause
exit /b %EXIT_CODE%
