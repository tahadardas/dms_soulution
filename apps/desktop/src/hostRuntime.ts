import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import os from 'os';
import path from 'path';

const execFileAsync = promisify(execFile);
export const HOST_TASK_NAME = 'DMS Restaurant POS Host';

const encodePowerShellCommand = (command: string): string => Buffer.from(command, 'utf16le').toString('base64');

const xmlEscape = (value: string): string => value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

export const buildHostTaskInstallerPowerShellScript = (xmlPath: string, executablePath: string): string => {
    const taskName = HOST_TASK_NAME.replace(/'/g, "''");
    const escapedXmlPath = xmlPath.replace(/'/g, "''");
    const escapedExecutablePath = executablePath.replace(/'/g, "''");
    return [
        `$ErrorActionPreference = 'Stop'`,
        // An installer upgrade can replace the executable while the SYSTEM
        // task still runs the previous API in memory. End only our owned task
        // before replacing it so the new binary runs migrations immediately.
        `$null = & schtasks.exe /End /TN '${taskName}' 2>$null`,
        `Start-Sleep -Milliseconds 750`,
        `$lockPath = 'C:\\DMS\\data\\dms.db.server.lock'`,
        `$targetExecutable = [System.IO.Path]::GetFullPath('${escapedExecutablePath}')`,
        `if (Test-Path -LiteralPath $lockPath -PathType Leaf) {`,
        `  $lockOwner = Get-Content -LiteralPath $lockPath -Raw | ConvertFrom-Json`,
        `  $ownerPid = [int]$lockOwner.pid`,
        `  $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$ownerPid" -ErrorAction SilentlyContinue`,
        `  if ($owner) {`,
        `    $ownerExecutable = [System.IO.Path]::GetFullPath([string]$owner.ExecutablePath)`,
        `    $ownedCommand = [string]$owner.CommandLine -match 'host-bootstrap\\.cjs|--dms-host-service'`,
        `    if ($ownerExecutable -ne $targetExecutable -or -not $ownedCommand) { throw 'Refusing to stop a process not owned by DMS HOST.' }`,
        `    Stop-Process -Id $ownerPid -Force`,
        `    for ($attempt = 0; $attempt -lt 40 -and (Get-Process -Id $ownerPid -ErrorAction SilentlyContinue); $attempt++) { Start-Sleep -Milliseconds 250 }`,
        `    if (Get-Process -Id $ownerPid -ErrorAction SilentlyContinue) { throw 'DMS HOST process did not stop within 10 seconds.' }`,
        `  }`,
        `}`,
        `& schtasks.exe /Create /F /TN '${taskName}' /XML '${escapedXmlPath}'`,
        `if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }`,
        `& schtasks.exe /Run /TN '${taskName}'`,
        `exit $LASTEXITCODE`
    ].join('\r\n');
};

export const installHostStartupTask = async (executablePath: string) => {
    if (process.platform !== 'win32') {
        return { installed: false, mechanism: 'unsupported', message: 'Windows Task Scheduler is available on Windows only.' };
    }
    const resourcesRoot = path.join(path.dirname(executablePath), 'resources');
    const launcherPath = path.join(resourcesRoot, 'runtime-scripts', 'start-dms-host.ps1');
    const bootstrapPath = path.join(resourcesRoot, 'runtime-scripts', 'host-bootstrap.cjs');
    if (!fs.existsSync(launcherPath) || !fs.existsSync(bootstrapPath)) {
        throw new Error('Host runtime scripts are missing from the installed package.');
    }

    const taskXml = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>DMS Restaurant POS HOST API</Description></RegistrationInfo>
  <Triggers><BootTrigger><Enabled>true</Enabled><Delay>PT20S</Delay></BootTrigger></Triggers>
  <Principals><Principal id="Author"><UserId>S-1-5-18</UserId><RunLevel>HighestAvailable</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><StartWhenAvailable>true</StartWhenAvailable>
    <RestartOnFailure><Interval>PT1M</Interval><Count>10</Count></RestartOnFailure>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit><Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author"><Exec><Command>powershell.exe</Command><Arguments>-NoProfile -NonInteractive -ExecutionPolicy Bypass -File &quot;${xmlEscape(launcherPath)}&quot; -ProgramPath &quot;${xmlEscape(executablePath)}&quot; -BootstrapPath &quot;${xmlEscape(bootstrapPath)}&quot;</Arguments></Exec></Actions>
</Task>`;
    const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-host-task-'));
    const xmlPath = path.join(tempDirectory, 'host-task.xml');
    const installerPath = path.join(tempDirectory, 'install-host-task.ps1');
    fs.writeFileSync(xmlPath, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(taskXml, 'utf16le')]));
    fs.writeFileSync(installerPath, buildHostTaskInstallerPowerShellScript(xmlPath, executablePath));
    try {
        const elevatedScript = [
            `$ErrorActionPreference = 'Stop'`,
            `& ${quotePowerShell(installerPath)}`,
            `exit $LASTEXITCODE`
        ].join('; ');
        await executeElevatedPowerShell(elevatedScript);
    } finally {
        fs.rmSync(tempDirectory, { recursive: true, force: true });
    }
    return { installed: true, mechanism: 'Windows Task Scheduler (ONSTART/SYSTEM)' };
};

export const queryHostStartupTask = async () => {
    if (process.platform !== 'win32') return { installed: false, running: false, mechanism: 'unsupported' };
    try {
        const { stdout } = await execFileAsync('schtasks.exe', ['/Query', '/TN', HOST_TASK_NAME, '/FO', 'LIST', '/V'], { windowsHide: true });
        return { installed: true, running: /Running|قيد التشغيل/i.test(stdout), mechanism: 'Windows Task Scheduler (ONSTART/SYSTEM)' };
    } catch {
        return { installed: false, running: false, mechanism: 'Windows Task Scheduler (ONSTART/SYSTEM)' };
    }
};

export const startDetachedHostRuntime = (executablePath: string) => {
    const child = spawn(executablePath, ['--dms-host-service'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
    });
    child.unref();
    return child.pid;
};

const quotePowerShell = (value: string): string => `'${value.replace(/'/g, "''")}'`;

const executeElevatedPowerShell = async (script: string): Promise<void> => {
    const launcher = buildElevatedPowerShellCommand(script);
    await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(launcher)],
        { windowsHide: true }
    );
};

export const buildElevatedPowerShellCommand = (script: string): string => {
    const encodedScript = encodePowerShellCommand(script);
    // Start-Process flattens ArgumentList into a command line. Passing the
    // actual script through -EncodedCommand keeps paths containing spaces or
    // Arabic characters intact across the UAC boundary.
    return `$process = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','${encodedScript}'); exit $process.ExitCode`;
};

export const configurePrivateLanFirewall = async (
    scriptPath: string,
    executablePath: string,
    port: number,
    openFirewall = true
) => {
    if (process.platform !== 'win32') {
        return { configured: false, mechanism: 'unsupported' };
    }
    const script = buildLanConfigurationPowerShellScript(scriptPath, executablePath, port, openFirewall);
    await executeElevatedPowerShell(script);
    return {
        configured: true,
        mechanism: openFirewall
            ? 'Windows ACL + Firewall Private profile'
            : 'Windows ACL (firewall unchanged)'
    };
};

export const buildElevatedLanConfigurationCommand = (
    scriptPath: string,
    executablePath: string,
    port: number,
    openFirewall = true
): string => {
    return buildElevatedPowerShellCommand(
        buildLanConfigurationPowerShellScript(scriptPath, executablePath, port, openFirewall)
    );
};

export const buildLanConfigurationPowerShellScript = (
    scriptPath: string,
    executablePath: string,
    port: number,
    openFirewall = true
): string => {
    const skipFirewallArgument = openFirewall ? '' : ' -SkipFirewall';
    return [
        `$ErrorActionPreference = 'Stop'`,
        `& ${quotePowerShell(scriptPath)} -Port ${port} -ProgramPath ${quotePowerShell(executablePath)}${skipFirewallArgument}`,
        `exit 0`
    ].join('; ');
};

export const buildDisableHostRuntimePowerShellScript = (
    scriptPath: string,
    executablePath: string,
    port: number
): string => {
    const escapedTaskName = HOST_TASK_NAME.replace(/'/g, "''");
    const executable = quotePowerShell(executablePath);
    return [
        `$ErrorActionPreference = 'Stop'`,
        `& schtasks.exe /End /TN '${escapedTaskName}' 2>$null | Out-Null`,
        `& schtasks.exe /Delete /F /TN '${escapedTaskName}' 2>$null | Out-Null`,
        `$targetExecutable = [System.IO.Path]::GetFullPath(${executable})`,
        `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and ([System.IO.Path]::GetFullPath($_.ExecutablePath) -eq $targetExecutable) -and ($_.CommandLine -match '--dms-host-service|host-bootstrap\\.cjs') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
        `& ${quotePowerShell(scriptPath)} -Port ${port} -ProgramPath ${executable} -Remove`,
        `exit 0`
    ].join('; ');
};

export const disableHostRuntime = async (
    executablePath: string,
    scriptPath: string,
    port: number
) => {
    if (process.platform !== 'win32') {
        return { disabled: false, mechanism: 'unsupported' };
    }
    await executeElevatedPowerShell(
        buildDisableHostRuntimePowerShellScript(scriptPath, executablePath, port)
    );
    return {
        disabled: true,
        mechanism: 'Windows Task Scheduler + Private firewall rule'
    };
};
