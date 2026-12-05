/**
 * POS Print Engine - Transports
 * Direct TCP Socket (for LAN printers like Xprinter XP-Q838L) & Windows Spooler RAW (for USB like TYSSO PRP-250C)
 */

import net from 'net';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawn } from 'child_process';
import { PrinterProfile } from './types';

export interface TransportResult {
    success: boolean;
    transport: 'tcp' | 'winspool';
    bytesSent: number;
    error?: string;
    details?: Record<string, unknown>;
}

export interface IPrinterTransport {
    send(profile: PrinterProfile, data: Buffer, docName?: string): Promise<TransportResult>;
}

/**
 * TCP Transport for LAN / Network thermal printers (ESC/POS Port 9100)
 */
export class TcpPrinterTransport implements IPrinterTransport {
    async send(profile: PrinterProfile, data: Buffer, _docName?: string): Promise<TransportResult> {
        const host = profile.target;
        const port = profile.port || 9100;
        const timeoutMs = profile.timeoutMs || 10000;

        return new Promise<TransportResult>((resolve) => {
            const socket = new net.Socket();
            let isResolved = false;
            let bytesWritten = 0;

            const finish = (result: TransportResult) => {
                if (isResolved) return;
                isResolved = true;
                socket.destroy();
                resolve(result);
            };

            socket.setTimeout(timeoutMs);

            socket.on('timeout', () => {
                finish({
                    success: false,
                    transport: 'tcp',
                    bytesSent: bytesWritten,
                    error: `TCP connection timed out after ${timeoutMs}ms to ${host}:${port}`,
                    details: { host, port, timeoutMs }
                });
            });

            socket.on('error', (err) => {
                finish({
                    success: false,
                    transport: 'tcp',
                    bytesSent: bytesWritten,
                    error: `TCP Socket Error (${(err as any).code || err.message}) connecting to ${host}:${port}`,
                    details: { host, port, code: (err as any).code }
                });
            });

            socket.connect(port, host, () => {
                socket.write(data, (writeErr) => {
                    if (writeErr) {
                        finish({
                            success: false,
                            transport: 'tcp',
                            bytesSent: bytesWritten,
                            error: `Write failed: ${writeErr.message}`,
                            details: { host, port }
                        });
                        return;
                    }

                    bytesWritten = data.length;
                    // Allow tiny pause for TCP drain before closing
                    socket.end(() => {
                        finish({
                            success: true,
                            transport: 'tcp',
                            bytesSent: bytesWritten,
                            details: { host, port }
                        });
                    });
                });
            });
        });
    }
}

/**
 * Windows RAW Spooler Transport (via WinRawPrint.ps1 and winspool.drv)
 */
export class WinSpoolPrinterTransport implements IPrinterTransport {
    private scriptPath: string;

    constructor(customScriptPath?: string) {
        this.scriptPath = customScriptPath || this.resolveScriptPath();
    }

    private resolveScriptPath(): string {
        const candidates = [
            // Packaged Electron resource path
            process.env.RESOURCES_PATH ? path.join(process.env.RESOURCES_PATH, 'pos-print-engine', 'WinRawPrint.ps1') : null,
            (process as any).resourcesPath ? path.join((process as any).resourcesPath, 'pos-print-engine', 'WinRawPrint.ps1') : null,
            // App resources directory
            path.resolve(__dirname, '..', '..', '..', 'apps', 'desktop', 'resources', 'pos-print-engine', 'WinRawPrint.ps1'),
            // Local windows directory
            path.resolve(__dirname, '..', 'windows', 'WinRawPrint.ps1'),
            path.resolve(process.cwd(), 'windows', 'WinRawPrint.ps1'),
            path.resolve(process.cwd(), 'apps', 'desktop', 'resources', 'pos-print-engine', 'WinRawPrint.ps1')
        ].filter(Boolean) as string[];

        for (const candidate of candidates) {
            if (fs.existsSync(candidate)) {
                return candidate;
            }
        }

        // Default fallback to local windows folder
        return path.resolve(__dirname, '..', 'windows', 'WinRawPrint.ps1');
    }

    async send(profile: PrinterProfile, data: Buffer, docName?: string): Promise<TransportResult> {
        const printerName = profile.target;
        const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dms-print-'));
        const tempBinPath = path.join(tempDir, 'payload.bin');
        const documentTitle = docName || `DMS POS - ${profile.name}`;

        try {
            await fs.promises.writeFile(tempBinPath, data, { mode: 0o600, flag: 'wx' });

            const script = this.resolveScriptPath();
            if (!fs.existsSync(script)) {
                return {
                    success: false,
                    transport: 'winspool',
                    bytesSent: 0,
                    error: `WinRawPrint.ps1 helper script not found at '${script}'`,
                    details: { scriptPath: script, printerName }
                };
            }

            return await new Promise<TransportResult>((resolve) => {
                const child = spawn('powershell.exe', [
                    '-NoProfile',
                    '-ExecutionPolicy', 'Bypass',
                    '-File', script,
                    '-PrinterName', printerName,
                    '-InputFile', tempBinPath,
                    '-DocName', documentTitle
                ], {
                    windowsHide: true,
                    stdio: ['ignore', 'pipe', 'pipe']
                });

                let stdoutData = '';
                let stderrData = '';

                child.stdout.on('data', (chunk) => {
                    stdoutData += chunk.toString();
                });

                child.stderr.on('data', (chunk) => {
                    stderrData += chunk.toString();
                });

                const timeout = setTimeout(() => {
                    child.kill();
                    resolve({
                        success: false,
                        transport: 'winspool',
                        bytesSent: 0,
                        error: `Print spooler write timed out after ${profile.timeoutMs || 15000}ms for printer '${printerName}'`,
                        details: { printerName, stdout: stdoutData, stderr: stderrData }
                    });
                }, profile.timeoutMs || 15000);

                child.on('close', (code) => {
                    clearTimeout(timeout);
                    try {
                        const trimmed = stdoutData.trim();
                        if (!trimmed) {
                            resolve({
                                success: false,
                                transport: 'winspool',
                                bytesSent: 0,
                                error: stderrData || `PowerShell exited with code ${code} without output`,
                                details: { code, stderr: stderrData }
                            });
                            return;
                        }

                        const parsed = JSON.parse(trimmed);
                        if (parsed.success) {
                            resolve({
                                success: true,
                                transport: 'winspool',
                                bytesSent: Number(parsed.bytesWritten) || data.length,
                                details: parsed
                            });
                        } else {
                            resolve({
                                success: false,
                                transport: 'winspool',
                                bytesSent: 0,
                                error: parsed.error || `WinSpool failed to write to '${printerName}'`,
                                details: parsed
                            });
                        }
                    } catch (parseErr) {
                        resolve({
                            success: code === 0,
                            transport: 'winspool',
                            bytesSent: code === 0 ? data.length : 0,
                            error: code === 0 ? undefined : (stderrData || stdoutData),
                            details: { stdout: stdoutData, stderr: stderrData, parseError: (parseErr as Error).message }
                        });
                    }
                });
            });
        } finally {
            // Guarantee cleanup of isolated temp directory and payload
            fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
        }
    }
}

/**
 * Universal Transport Router
 */
export class PrinterTransportDispatcher {
    private tcpTransport = new TcpPrinterTransport();
    private winSpoolTransport = new WinSpoolPrinterTransport();

    async dispatch(profile: PrinterProfile, data: Buffer, docName?: string): Promise<TransportResult> {
        if (profile.transport === 'tcp') {
            return this.tcpTransport.send(profile, data, docName);
        } else if (profile.transport === 'winspool') {
            return this.winSpoolTransport.send(profile, data, docName);
        } else {
            return {
                success: false,
                transport: profile.transport,
                bytesSent: 0,
                error: `Unsupported printer transport: ${(profile as any).transport}`
            };
        }
    }
}

export const transportDispatcher = new PrinterTransportDispatcher();
