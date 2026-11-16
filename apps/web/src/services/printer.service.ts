import { ElectronPrinter, PrinterConfig, PrinterPaperCheckResult } from '../types/window';

const isElectron = () => !!window.electronAPI;

export const PrinterService = {
    isAvailable: isElectron,

    getPrinters: async (): Promise<ElectronPrinter[]> => {
        if (!isElectron()) return [];
        try {
            return await window.electronAPI!.getPrinters();
        } catch (error) {
            console.error('Failed to get printers:', error);
            return [];
        }
    },

    checkPaper: async (printerName: string, expectedPaperWidth?: 58 | 80): Promise<PrinterPaperCheckResult> => {
        if (!isElectron()) {
            return { success: false, supported: false, printerName, error: 'DESKTOP_ONLY' };
        }
        try {
            return await window.electronAPI!.checkPrinterPaper(printerName, expectedPaperWidth);
        } catch (error: any) {
            return {
                success: false,
                supported: true,
                printerName,
                error: error?.message || 'PAPER_CHECK_FAILED'
            };
        }
    },

    getConfig: async (): Promise<PrinterConfig> => {
        if (!isElectron()) return { receiptPrinter: null, kitchenPrinter: null };
        try {
            return await window.electronAPI!.getPrinterConfig();
        } catch (error) {
            console.error('Failed to get printer config:', error);
            return { receiptPrinter: null, kitchenPrinter: null };
        }
    },

    saveConfig: async (config: Partial<PrinterConfig>): Promise<boolean> => {
        if (!isElectron()) return false;
        try {
            const result = await window.electronAPI!.savePrinterConfig(config);
            return result.success;
        } catch (error) {
            console.error('Failed to save printer config:', error);
            return false;
        }
    },

    printTest: async (printerName: string, paperWidth = 80) => {
        if (!isElectron()) throw new Error('الطباعة المباشرة متاحة في نسخة سطح المكتب فقط.');
        const content = [
            'اختبار طباعة',
            'DMS SOULUTION',
            `الطابعة: ${printerName}`,
            `الوقت: ${new Date().toLocaleString()}`
        ].join('\n');
        const result = await window.electronAPI!.printText(printerName, content, paperWidth);
        if (!result.success) {
            throw new Error(result.error || 'تعذر تنفيذ اختبار الطباعة.');
        }
    },

    getDeviceInfo: async () => {
        if (!isElectron()) return null;
        return window.electronAPI!.getDeviceInfo();
    },

    startJobPolling: async (options: { apiUrl?: string; accessToken: string; intervalMs?: number; deviceName?: string; branchId?: number | null }) => {
        if (!isElectron()) return { success: false, error: 'Desktop app is required' };
        return window.electronAPI!.startPrintJobPolling(options);
    },

    stopJobPolling: async () => {
        if (!isElectron()) return { success: true };
        return window.electronAPI!.stopPrintJobPolling();
    },

    getPollingStatus: async () => {
        if (!isElectron()) return { isPolling: false, isBusy: false, deviceKey: '' };
        return window.electronAPI!.getPollingStatus();
    }
};
