@echo off
chcp 65001 >nul
setlocal
title DMS - API Dev

cd /d "%~dp0"

call scripts\dev-checks.bat check-node || goto fail
call scripts\dev-checks.bat ensure-deps || goto fail
call scripts\dev-checks.bat require-port-free 3000 || goto fail

echo [*] Starting API dev server...
echo     API dev: http://localhost:3000
echo.

call npm run dev:api
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" goto fail_with_code
exit /b 0

:fail
set "EXIT_CODE=1"

:fail_with_code
echo.
echo [X] API dev server stopped with exit code %EXIT_CODE%.
pause
exit /b %EXIT_CODE%
