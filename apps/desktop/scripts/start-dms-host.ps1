param(
    [Parameter(Mandatory = $true)]
    [string]$ProgramPath,
    [Parameter(Mandatory = $true)]
    [string]$BootstrapPath
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $ProgramPath -PathType Leaf)) { throw "DMS executable not found: $ProgramPath" }
if (-not (Test-Path -LiteralPath $BootstrapPath -PathType Leaf)) { throw "DMS Host bootstrap not found: $BootstrapPath" }

$env:ELECTRON_RUN_AS_NODE = '1'
& $ProgramPath $BootstrapPath
exit $LASTEXITCODE
