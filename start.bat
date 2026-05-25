@echo off
chcp 65001 >nul
setlocal
title DMS SOULUTION - Dev Stack

cd /d "%~dp0"

echo ================================================
echo DMS SOULUTION - POS / Accounting / Inventory
echo ================================================
echo.

call scripts\dev-checks.bat check-node || goto fail
call scripts\dev-checks.bat ensure-deps || goto fail
call scripts\dev-checks.bat require-port-free 3000 || goto fail

echo [*] Starting development stack...
echo     API dev:              http://localhost:3000
echo     Web dev:              http://localhost:5173
echo     Web API base default: /api
echo     Electron dev API:     http://localhost:3000
echo     Packaged desktop API: http://127.0.0.1:4780
echo.
echo Press Ctrl+C to stop the system.
echo.

call npm run dev
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" goto fail_with_code
exit /b 0

:fail
set "EXIT_CODE=1"

:fail_with_code
echo.
echo [X] Development stack stopped with exit code %EXIT_CODE%.
pause
exit /b %EXIT_CODE%
