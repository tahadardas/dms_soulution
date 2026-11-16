param(
    [ValidateRange(1024, 65535)]
    [int]$Port = 4780,
    [string]$ProgramPath = "$env:ProgramFiles\DMS SOULUTION POS\DMS SOULUTION POS.exe",
    [string]$DataRoot = 'C:\DMS',
    [switch]$SkipFirewall,
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$ruleName = "DMS Restaurant POS HOST TCP $Port (Private)"

if ($Remove) {
    Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    Write-Host "Removed firewall rule: $ruleName"
    exit 0
}

if (-not (Test-Path -LiteralPath $ProgramPath -PathType Leaf)) {
    throw "DMS executable was not found: $ProgramPath"
}

if (-not $SkipFirewall) {
    # A workstation may legitimately have VPN or virtual adapters marked as
    # Public while the restaurant Wi-Fi/Ethernet is Private. The firewall rule
    # is restricted to the Private profile, so require one active Private LAN
    # instead of rejecting the machine because of an unrelated Public adapter.
    $privateProfiles = Get-NetConnectionProfile | Where-Object {
        $_.NetworkCategory -eq 'Private' -and
        $_.IPv4Connectivity -ne 'Disconnected'
    }

    # If no network profile is marked Private (Windows defaults newly connected
    # Wi-Fi / Ethernet adapters to Public), automatically configure the connected
    # local adapter to Private so Windows allows LAN restaurant connections.
    if (-not $privateProfiles) {
        $connectedProfiles = Get-NetConnectionProfile | Where-Object {
            $_.NetworkCategory -ne 'Private'
        }
        foreach ($netProfile in $connectedProfiles) {
            try {
                Set-NetConnectionProfile -InterfaceIndex $netProfile.InterfaceIndex -NetworkCategory Private -ErrorAction SilentlyContinue
            } catch {
                # Ignore failures for read-only or virtual adapters
            }
        }

        # Re-check for active Private profile
        $privateProfiles = Get-NetConnectionProfile | Where-Object {
            $_.NetworkCategory -eq 'Private' -and
            $_.IPv4Connectivity -ne 'Disconnected'
        }

        # In offline restaurant setups (local router/switch without WAN internet),
        # Windows NCSI may report IPv4Connectivity as 'LocalNetwork' or 'NoTraffic'.
        # Fall back to any profile with Private category.
        if (-not $privateProfiles) {
            $privateProfiles = Get-NetConnectionProfile | Where-Object {
                $_.NetworkCategory -eq 'Private'
            }
        }
    }

    if (-not $privateProfiles) {
        Write-Warning 'Could not automatically switch connection profile to Private. Applying firewall rule.'
    }

    Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    New-NetFirewallRule `
        -DisplayName $ruleName `
        -Direction Inbound `
        -Action Allow `
        -Protocol TCP `
        -LocalPort $Port `
        -Profile Private `
        -Program $ProgramPath | Out-Null
}

$resolvedDataRoot = [System.IO.Path]::GetFullPath($DataRoot)
if ($resolvedDataRoot -ne 'C:\DMS') {
    throw 'Refusing to change ACL outside C:\DMS'
}
New-Item -ItemType Directory -Path $resolvedDataRoot -Force | Out-Null
$currentPrincipal = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
& icacls.exe $resolvedDataRoot /inheritance:r /grant:r `
    "${currentPrincipal}:(OI)(CI)F" `
    '*S-1-5-18:(OI)(CI)F' `
    '*S-1-5-32-544:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) {
    throw "Failed to protect $resolvedDataRoot with Windows ACLs."
}

if ($SkipFirewall) {
    Write-Host "$resolvedDataRoot ACLs are protected. No firewall rule was added."
} else {
    Write-Host "DMS HOST port $Port is open on Private networks only and $resolvedDataRoot ACLs are protected."
}
