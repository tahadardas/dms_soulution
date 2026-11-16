/**
 * POS Print Engine - Electron Main & Preload Integration Example
 * Demonstrates:
 * - IPC Handlers in Electron Main Process
 * - Idempotent Dispatch for Cashier (TYSSO USB) & Kitchen (Xprinter LAN)
 * - Safe Preload exposure with contextIsolation: true
 */

import { ipcMain } from 'electron';
import { PrintEngine } from '../src/engine';
import { profileRegistry } from '../src/profiles';
import { SqlitePrintJobStore } from '../src/sqlite-store';
import { FilePrintJobStore } from '../src/file-store';
import { ReceiptData, KitchenReceiptData, PrintOptions } from '../src/types';

/**
 * Initialize Print Engine IPC Handlers in Electron Main Process
 * Call this inside app.whenReady() in main.ts
 *
 * @param db Optional better-sqlite3 database instance. If omitted, uses local FilePrintJobStore.
 */
export function setupPosPrintEngineIpc(db?: any) {
    const store = db ? new SqlitePrintJobStore(db) : new FilePrintJobStore();
    const engine = new PrintEngine(store);

    // Run recovery on app startup for jobs interrupted during previous crash
    engine.recoverPendingJobs().catch((err) => {
        console.error('[PrintEngine] Recovery error:', err);
    });

    /**
     * IPC: Print a receipt or KOT ticket
     * Channel: 'dms:print:submit'
     */
    ipcMain.handle('dms:print:submit', async (_event, params: {
        idempotencyKey: string;
        printerId: string;
        payload: ReceiptData | KitchenReceiptData;
        options?: PrintOptions;
    }) => {
        try {
            const { idempotencyKey, printerId, payload, options } = params;
            if (!idempotencyKey || !printerId || !payload) {
                return { success: false, error: 'Missing required print parameters (idempotencyKey, printerId, payload)' };
            }

            const job = await engine.print(idempotencyKey, printerId, payload, options);
            return {
                success: true,
                job: {
                    id: job.id,
                    jobState: job.jobState,
                    attempts: job.attempts,
                    printerId: job.printerId
                }
            };
        } catch (error: any) {
            console.error('[PrintEngine] Print submission error:', error);
            return {
                success: false,
                error: error.message || 'Unknown printing error'
            };
        }
    });

    /**
     * IPC: Authorize and execute a reprint
     * Channel: 'dms:print:reprint'
     */
    ipcMain.handle('dms:print:reprint', async (_event, params: {
        originalJobId: string;
        actorId: string;
        actorName: string;
        reason: string;
    }) => {
        try {
            const { originalJobId, actorId, actorName, reason } = params;
            if (!originalJobId || !reason || !actorName) {
                return { success: false, error: 'Reprint requires originalJobId, actorName, and reason.' };
            }

            const job = await engine.reprint(originalJobId, actorId, actorName, reason);
            return {
                success: true,
                job: {
                    id: job.id,
                    jobState: job.jobState,
                    attempts: job.attempts,
                    printerId: job.printerId
                }
            };
        } catch (error: any) {
            return {
                success: false,
                error: error.message || 'Reprint failed'
            };
        }
    });

    /**
     * IPC: Get all printer profiles
     * Channel: 'dms:print:profiles'
     */
    ipcMain.handle('dms:print:profiles', async () => {
        return profileRegistry.getAll();
    });

    /**
     * IPC: Update a printer profile (e.g. changing IP or Windows printer queue)
     * Channel: 'dms:print:update-profile'
     */
    ipcMain.handle('dms:print:update-profile', async (_event, params: { id: string; updates: any }) => {
        try {
            const updated = profileRegistry.update(params.id, params.updates);
            return { success: true, profile: updated };
        } catch (err: any) {
            return { success: false, error: err.message };
        }
    });

    return engine;
}

/**
 * Preload API Excerpt
 * Place this in preload.ts inside contextBridge.exposeInMainWorld('dmsApi', { ... })
 */
export const preloadPrintApi = `
// Inside preload.ts:
contextBridge.exposeInMainWorld('dmsPrinter', {
    printReceipt: (idempotencyKey: string, printerId: string, payload: any, options?: any) =>
        ipcRenderer.invoke('dms:print:submit', { idempotencyKey, printerId, payload, options }),

    reprintTicket: (originalJobId: string, actorId: string, actorName: string, reason: string) =>
        ipcRenderer.invoke('dms:print:reprint', { originalJobId, actorId, actorName, reason }),

    getProfiles: () =>
        ipcRenderer.invoke('dms:print:profiles'),

    updateProfile: (id: string, updates: any) =>
        ipcRenderer.invoke('dms:print:update-profile', { id, updates })
});
`;
