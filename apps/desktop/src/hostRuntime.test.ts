import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
    buildHostTaskInstallerPowerShellScript,
    buildDisableHostRuntimePowerShellScript,
    buildElevatedLanConfigurationCommand,
    buildLanConfigurationPowerShellScript
} from './hostRuntime';

const decodeElevatedScript = (command: string): string => {
    const match = command.match(/'-EncodedCommand','([^']+)'\)/);
    if (!match) throw new Error('Encoded PowerShell payload was not found.');
    return Buffer.from(match[1], 'base64').toString('utf16le');
};

describe('HOST elevated Windows command', () => {
    it('preserves installed paths containing spaces across the UAC boundary', () => {
        const scriptPath = 'C:\\Program Files\\DMS SOULUTION POS\\resources\\runtime-scripts\\configure-lan-host.ps1';
        const executablePath = 'C:\\Program Files\\DMS SOULUTION POS\\DMS SOULUTION POS.exe';
        const command = buildElevatedLanConfigurationCommand(
            scriptPath,
            executablePath,
            4780,
            true
        );
        const decoded = decodeElevatedScript(command);

        expect(command).toContain("'-EncodedCommand'");
        expect(command).not.toContain('C:\\Program Files');
        expect(decoded).toContain(`& '${scriptPath}' -Port 4780 -ProgramPath '${executablePath}'`);
        expect(decoded).not.toContain('-SkipFirewall');
    });

    it('preserves Arabic and apostrophes in installed paths', () => {
        const command = buildElevatedLanConfigurationCommand(
            "C:\\برنامج المطعم\\owner's scripts\\configure.ps1",
            "C:\\برنامج المطعم\\owner's app.exe",
            4788,
            true
        );
        const decoded = decodeElevatedScript(command);

        expect(decoded).toContain("& 'C:\\برنامج المطعم\\owner''s scripts\\configure.ps1'");
        expect(decoded).toContain("-ProgramPath 'C:\\برنامج المطعم\\owner''s app.exe'");
    });

    it('passes SkipFirewall only when the owner declines the firewall rule', () => {
        const script = buildLanConfigurationPowerShellScript('C:\\DMS\\configure.ps1', 'C:\\DMS\\DMS.exe', 4790, false);
        expect(script).toContain('-SkipFirewall');
        expect(script).toContain('-Port 4790');
    });

    it('allows unrelated Public adapters when an active Private restaurant network exists', () => {
        const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'configure-lan-host.ps1'), 'utf8');

        expect(source).toContain("$_.NetworkCategory -eq 'Private'");
        expect(source).toContain("$_.IPv4Connectivity -ne 'Disconnected'");
        expect(source).not.toContain("$profile.NetworkCategory -contains 'Public'");
        expect(source).toContain('-Profile Private');
    });

    it('disables only the owned Host task, process, and firewall rule', () => {
        const script = buildDisableHostRuntimePowerShellScript(
            'C:\\Program Files\\DMS SOULUTION POS\\resources\\runtime-scripts\\configure-lan-host.ps1',
            'C:\\Program Files\\DMS SOULUTION POS\\DMS SOULUTION POS.exe',
            4780
        );

        expect(script).toContain(`/End /TN '${'DMS Restaurant POS Host'}'`);
        expect(script).toContain(`/Delete /F /TN '${'DMS Restaurant POS Host'}'`);
        expect(script).toContain("[System.IO.Path]::GetFullPath($_.ExecutablePath) -eq $targetExecutable");
        expect(script).toContain("--dms-host-service|host-bootstrap\\.cjs");
        expect(script).toContain('-Port 4780');
        expect(script).toContain('-Remove');
    });

    it('restarts the owned Host task when installing an upgraded executable', () => {
        const script = buildHostTaskInstallerPowerShellScript(
            "C:\\Temp\\owner's host-task.xml",
            'C:\\Program Files\\DMS SOULUTION POS\\DMS SOULUTION POS.exe'
        );

        expect(script).toContain(`/End /TN '${'DMS Restaurant POS Host'}'`);
        expect(script).toContain(`/Create /F /TN '${'DMS Restaurant POS Host'}'`);
        expect(script).toContain("C:\\Temp\\owner''s host-task.xml");
        expect(script).toContain(`/Run /TN '${'DMS Restaurant POS Host'}'`);
        expect(script).toContain('dms.db.server.lock');
        expect(script).toContain("host-bootstrap\\.cjs|--dms-host-service");
        expect(script).toContain('Refusing to stop a process not owned by DMS HOST.');
    });
});
