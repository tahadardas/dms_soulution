import { describe, expect, it } from 'vitest';
import { formatLanSetupError } from './lanSetupError';

describe('LAN setup error formatting', () => {
    it('does not expose elevated PowerShell command details in the UI', () => {
        const raw = new Error("Error invoking remote method 'runtime:configureLocal': Error: Command failed: powershell.exe -NoProfile -Command $process = Start-Process ... ParameterBindingException");
        expect(formatLanSetupError(raw, 'تعذر إعداد Windows.')).toBe('تعذر إعداد Windows.');
    });

    it('keeps a concise domain error while removing the Electron IPC prefix', () => {
        const raw = new Error("Error invoking remote method 'runtime:configureLocal': Error: شبكة المطعم يجب أن تكون خاصة.");
        expect(formatLanSetupError(raw, 'fallback')).toBe('شبكة المطعم يجب أن تكون خاصة.');
    });
});
