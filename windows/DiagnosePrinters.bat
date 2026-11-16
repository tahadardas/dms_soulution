@echo off
setlocal enabledelayedexpansion

REM =========================================================================
REM  DMS SOULUTION POS - Safe Windows 11 / 10 Printer Diagnostic Tool
REM  Collects spooler status, printers, drivers, USB hardware IDs, and LAN ports.
REM  DOES NOT MODIFY OR DELETE ANY SETTINGS, DRIVERS, OR PRINTER QUEUES.
REM =========================================================================

set "OUTPUT_FILE=%TEMP%\dms-printer-diagnose.txt"

echo.
echo ===================================================
echo   DMS SOULUTION POS - Printer Diagnostic Scanner
echo ===================================================
echo Scanning Windows print environment...
echo Saving report to: %OUTPUT_FILE%
echo.

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command ^
    "$output = @();" ^
    "$output += '=======================================================';" ^
    "$output += ' DMS SOULUTION - WINDOWS PRINTER DIAGNOSTIC REPORT ';" ^
    "$output += ' Generated at: ' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss');" ^
    "$output += ' OS: ' + (Get-CimInstance Win32_OperatingSystem).Caption + ' (Build: ' + (Get-CimInstance Win32_OperatingSystem).BuildNumber + ')';" ^
    "$output += ' Computer: ' + $env:COMPUTERNAME;" ^
    "$output += '=======================================================';" ^
    "$output += '';" ^
    "$output += '--- 1. PRINT SPOOLER SERVICE STATUS ---';" ^
    "$spooler = Get-Service -Name 'Spooler' -ErrorAction SilentlyContinue;" ^
    "if ($spooler) { $output += 'Spooler Status: ' + $spooler.Status + ' (Startup: ' + $spooler.StartType + ')' } else { $output += 'Spooler service not found!' };" ^
    "$output += '';" ^
    "$output += '--- 2. INSTALLED WINDOWS PRINTERS ---';" ^
    "$printers = Get-Printer -ErrorAction SilentlyContinue | Select-Object Name, DriverName, PortName, PrinterStatus, Shared, IsDefault;" ^
    "if ($printers) { $output += ($printers | Format-Table -AutoSize | Out-String) } else { $output += 'No printers found.' };" ^
    "$output += '';" ^
    "$output += '--- 3. PRINTER DRIVERS ---';" ^
    "$drivers = Get-PrinterDriver -ErrorAction SilentlyContinue | Select-Object Name, MajorVersion, Manufacturer, DriverVersion;" ^
    "if ($drivers) { $output += ($drivers | Format-Table -AutoSize | Out-String) } else { $output += 'No printer drivers found.' };" ^
    "$output += '';" ^
    "$output += '--- 4. PRINTER PORTS ---';" ^
    "$ports = Get-PrinterPort -ErrorAction SilentlyContinue | Select-Object Name, Description, PrinterHostAddress, PortNumber;" ^
    "if ($ports) { $output += ($ports | Format-Table -AutoSize | Out-String) } else { $output += 'No printer ports found.' };" ^
    "$output += '';" ^
    "$output += '--- 5. CURRENT PRINT JOBS IN SPOOLER ---';" ^
    "$jobs = Get-PrintJob -ErrorAction SilentlyContinue | Select-Object Id, DocumentName, PrinterName, JobStatus, TotalPages, SubmittedTime;" ^
    "if ($jobs) { $output += ($jobs | Format-Table -AutoSize | Out-String) } else { $output += 'Print spooler queues are empty (no pending jobs).' };" ^
    "$output += '';" ^
    "$output += '--- 6. USB PRINTING & THERMAL HARDWARE DEVICES ---';" ^
    "$devices = Get-PnpDevice -ErrorAction SilentlyContinue | Where-Object { $_.Class -in @('PrintQueue', 'USBPrinter', 'USB') -and ($_.FriendlyName -match 'print|tysso|xprinter|pos|thermal|receipt' -or $_.DeviceID -match 'USBPRINT') } | Select-Object Status, Class, FriendlyName, InstanceId;" ^
    "if ($devices) { $output += ($devices | Format-Table -AutoSize | Out-String) } else { $output += 'No specific thermal USB devices detected by filter.' };" ^
    "$output += '';" ^
    "$output += '=======================================================';" ^
    "$output += ' RECOMMENDATIONS FOR TYSSO PRP-250C & XPRINTER XP-Q838L:';" ^
    "$output += ' 1. For TYSSO USB: Look at table (2) for exact printer name.';" ^
    "$output += '    Ensure Driver is Generic / Text Only or TYSSO manufacturer driver.';" ^
    "$output += ' 2. For Xprinter LAN: Connect via Ethernet, verify IP from router,';" ^
    "$output += '    and test TCP port 9100 using Test-NetConnection <IP> -Port 9100.';" ^
    "$output += '=======================================================';" ^
    "$output | Out-File -FilePath $env:TEMP\dms-printer-diagnose.txt -Encoding UTF8;"

echo Diagnostic completed!
echo Opening report in Notepad...
start notepad.exe "%OUTPUT_FILE%"

exit /b 0
