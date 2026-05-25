@echo off
setlocal

set "COMMAND=%~1"
set "PORT=%~2"

if "%COMMAND%"=="check-node" goto check_node
if "%COMMAND%"=="ensure-deps" goto ensure_deps
if "%COMMAND%"=="require-port-free" goto require_port_free
if "%COMMAND%"=="warn-port" goto warn_port

echo [X] Unknown dev check: %COMMAND%
exit /b 1

:check_node
node -e "const major=Number(process.versions.node.split('.')[0]); process.exit(major>=18?0:1)" >nul 2>&1
if errorlevel 1 (
    echo [X] Node.js 18 or newer is required.
    echo     Install Node.js 18+ and run this script again.
    exit /b 1
)
exit /b 0

:ensure_deps
if not exist "node_modules\" (
    echo [!] node_modules was not found. Running npm install...
    call npm install
    if errorlevel 1 (
        echo [X] npm install failed.
        exit /b 1
    )
)
exit /b 0

:require_port_free
if "%PORT%"=="" set "PORT=3000"
netstat -ano | findstr /R /C:":%PORT% .*LISTENING" >nul
if not errorlevel 1 (
    echo [X] Port %PORT% is already in use.
    echo     Stop the process using this port, then run the script again.
    exit /b 1
)
exit /b 0

:warn_port
if "%PORT%"=="" set "PORT=3000"
netstat -ano | findstr /R /C:":%PORT% .*LISTENING" >nul
if not errorlevel 1 (
    echo [!] Port %PORT% is already in use.
) else (
    echo [i] Port %PORT% is currently free.
)
exit /b 0

