<#
.SYNOPSIS
    WinRawPrint.ps1 - Sends raw ESC/POS binary data to a Windows Printer Queue via Win32 Spooler API
.DESCRIPTION
    Uses P/Invoke to winspool.drv (OpenPrinter, StartDocPrinter, WritePrinter) with pDataType = "RAW".
    Bypasses Windows GDI rendering completely for pixel-perfect thermal printing.
.PARAMETER PrinterName
    The exact Windows printer name as shown in Get-Printer
.PARAMETER InputFile
    Absolute path to the binary file containing ESC/POS commands
.PARAMETER DocName
    Optional document name for the spooler job
#>

[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$PrinterName,

    [Parameter(Mandatory = $true, Position = 1)]
    [string]$InputFile,

    [Parameter(Mandatory = $false)]
    [string]$DocName = "DMS POS Receipt"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if (-not (Test-Path -Path $InputFile -PathType Leaf)) {
    Write-Output '{"success":false,"error":"Input file not found"}'
    exit 1
}

# Define Win32 Spooler P/Invoke signatures
$Source = @"
using System;
using System.Runtime.InteropServices;

public class WinRawSpooler {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
    public class DOCINFOA {
        [MarshalAs(UnmanagedType.LPStr)]
        public string pDocName;
        [MarshalAs(UnmanagedType.LPStr)]
        public string pOutputFile;
        [MarshalAs(UnmanagedType.LPStr)]
        public string pDataType;
    }

    [DllImport("winspool.Drv", EntryPoint = "OpenPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool OpenPrinter([MarshalAs(UnmanagedType.LPStr)] string szPrinter, out IntPtr hPrinter, IntPtr pd);

    [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool ClosePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern int StartDocPrinter(IntPtr hPrinter, int level, [In] DOCINFOA di);

    [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndDocPrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool StartPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool WritePrinter(IntPtr hPrinter, byte[] pBytes, int dwCount, out int dwWritten);

    public static int SendBytesToPrinter(string szPrinterName, byte[] pBytes, string szDocName, out string errorMessage) {
        IntPtr hPrinter = IntPtr.Zero;
        errorMessage = null;

        if (!OpenPrinter(szPrinterName, out hPrinter, IntPtr.Zero)) {
            int err = Marshal.GetLastWin32Error();
            errorMessage = "OpenPrinter failed with Win32 error code: " + err;
            return -1;
        }

        try {
            DOCINFOA di = new DOCINFOA();
            di.pDocName = szDocName;
            di.pDataType = "RAW";

            int jobId = StartDocPrinter(hPrinter, 1, di);
            if (jobId == 0) {
                int err = Marshal.GetLastWin32Error();
                errorMessage = "StartDocPrinter failed with Win32 error code: " + err;
                return -1;
            }

            try {
                if (!StartPagePrinter(hPrinter)) {
                    int err = Marshal.GetLastWin32Error();
                    errorMessage = "StartPagePrinter failed with Win32 error code: " + err;
                    return -1;
                }

                try {
                    int written = 0;
                    if (!WritePrinter(hPrinter, pBytes, pBytes.Length, out written)) {
                        int err = Marshal.GetLastWin32Error();
                        errorMessage = "WritePrinter failed with Win32 error code: " + err;
                        return -1;
                    }
                    return written;
                }
                finally {
                    EndPagePrinter(hPrinter);
                }
            }
            finally {
                EndDocPrinter(hPrinter);
            }
        }
        finally {
            ClosePrinter(hPrinter);
        }
    }
}
"@

try {
    if (-not ([System.Management.Automation.PSTypeName]'WinRawSpooler').Type) {
        Add-Type -TypeDefinition $Source -Language CSharp
    }
}
catch {
    # Type might already be added in current session
}

try {
    $bytes = [System.IO.File]::ReadAllBytes($InputFile)
    $errorMessage = $null
    $written = [WinRawSpooler]::SendBytesToPrinter($PrinterName, $bytes, $DocName, [ref]$errorMessage)

    if ($written -lt 0) {
        $json = @{
            success = $false
            error = $errorMessage
            printer = $PrinterName
            bytes = $bytes.Length
        } | ConvertTo-Json -Compress
        Write-Output $json
        exit 1
    }
    else {
        $json = @{
            success = $true
            bytesWritten = $written
            printer = $PrinterName
        } | ConvertTo-Json -Compress
        Write-Output $json
        exit 0
    }
}
catch {
    $json = @{
        success = $false
        error = $_.Exception.Message
        printer = $PrinterName
    } | ConvertTo-Json -Compress
    Write-Output $json
    exit 1
}
