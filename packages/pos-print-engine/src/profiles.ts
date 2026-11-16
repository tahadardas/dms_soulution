/**
 * POS Print Engine - Printer Profiles
 * Preconfigured profiles for TYSSO PRP-250C & Xprinter XP-Q838L
 */

import { PrinterProfile } from './types';

export const DEFAULT_PROFILES: Record<string, PrinterProfile> = {
    'ty-sso-usb': {
        id: 'ty-sso-usb',
        name: 'TYSSO PRP-250C (USB RAW)',
        transport: 'winspool',
        // Must match the exact Windows Printer name in Windows Settings / Get-Printer
        target: 'TYSSO PRP-250C',
        dotsPerLine: 576, // 80mm paper standard (72mm printable width @ 203 DPI)
        feedLinesBeforeCut: 4,
        cutType: 'partial',
        openCashDrawer: true,
        buzzer: false,
        timeoutMs: 15000
    },
    'xprinter-lan': {
        id: 'xprinter-lan',
        name: 'Xprinter XP-Q838L (LAN)',
        transport: 'tcp',
        // Target is the real printer IP address on the local network (adjust via router/DHCP)
        target: '192.168.1.80',
        port: 9100, // Standard ESC/POS RAW TCP port
        dotsPerLine: 576,
        feedLinesBeforeCut: 4,
        cutType: 'partial',
        openCashDrawer: false,
        buzzer: true, // Kitchen alert beep on KOT receipts
        timeoutMs: 10000
    }
};

class PrinterProfileRegistry {
    private profiles: Map<string, PrinterProfile> = new Map();

    constructor(initialProfiles?: Record<string, PrinterProfile>) {
        const seed = initialProfiles || DEFAULT_PROFILES;
        for (const [id, profile] of Object.entries(seed)) {
            this.profiles.set(id, { ...profile });
        }
    }

    get(id: string): PrinterProfile | undefined {
        return this.profiles.get(id);
    }

    getAll(): PrinterProfile[] {
        return Array.from(this.profiles.values());
    }

    register(profile: PrinterProfile): void {
        this.profiles.set(profile.id, { ...profile });
    }

    update(id: string, updates: Partial<PrinterProfile>): PrinterProfile {
        const existing = this.profiles.get(id);
        if (!existing) {
            throw new Error(`Printer profile '${id}' not found`);
        }
        const updated = { ...existing, ...updates, id };
        this.profiles.set(id, updated);
        return updated;
    }

    delete(id: string): boolean {
        return this.profiles.delete(id);
    }
}

export const profileRegistry = new PrinterProfileRegistry();
