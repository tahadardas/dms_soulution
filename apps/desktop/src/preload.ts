import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('electronAPI', {
    getConfig: () => ipcRenderer.invoke('get-config'),
    saveConfig: (config: any) => ipcRenderer.invoke('save-config', config),
    testServer: (serverUrl: string) => ipcRenderer.invoke('runtime:testServer', serverUrl),
    pairWorkstation: (input: any) => ipcRenderer.invoke('runtime:pairWorkstation', input),
    configureLocalRuntime: (input: any) => ipcRenderer.invoke('runtime:configureLocal', input),
    getRuntimeStatus: () => ipcRenderer.invoke('runtime:getStatus'),
    requestRuntimeModeSelection: () => ipcRenderer.invoke('runtime:requestModeSelection'),
    switchToSingleRuntime: (input: any) => ipcRenderer.invoke('runtime:switchToSingle', input),
    toggleKiosk: () => ipcRenderer.send('toggle-kiosk'),
    onConfigUpdated: (callback: any) => {
        const listener = (_event: any, value: any) => callback(value);
        ipcRenderer.on('config-updated', listener);
        return () => ipcRenderer.removeListener('config-updated', listener);
    },
    getLanguage: () => ipcRenderer.invoke('get-language'),
    saveLanguage: (language: string) => ipcRenderer.invoke('save-language', language),
    getDeviceInfo: () => ipcRenderer.invoke('device:getInfo'),
    // Printer APIs
    getPrinters: () => ipcRenderer.invoke('printers:list'),
    checkPrinterPaper: (printerName: string, expectedPaperWidth?: 58 | 80) =>
        ipcRenderer.invoke('printers:paperCheck', { printerName, expectedPaperWidth }),
    printHtml: (printerName: string, html: string, paperWidth?: number, layout?: any) =>
        ipcRenderer.invoke('printers:printHtml', { printerName, html, paperWidth, ...layout }),
    printText: (printerName: string, text: string, paperWidth?: number, layout?: any) =>
        ipcRenderer.invoke('printers:printText', { printerName, text, paperWidth, ...layout }),
    printData: (printerName: string, data: string, type: 'html' | 'raw' = 'html', paperWidth?: number, layout?: any) =>
        ipcRenderer.invoke('printers:print', { printerName, data, type, paperWidth, ...layout }),
    createPrintDiagnostic: (content: string, contentType: 'html' | 'text', paperWidth?: number, layout?: any) =>
        ipcRenderer.invoke('printers:diagnosticPdf', { content, contentType, paperWidth, ...layout }),
    getPrinterConfig: () => ipcRenderer.invoke('get-printer-config'),
    savePrinterConfig: (config: any) => ipcRenderer.invoke('save-printer-config', config),
    startPrintJobPolling: (options: any) => ipcRenderer.invoke('printJobs:startPolling', options),
    stopPrintJobPolling: () => ipcRenderer.invoke('printJobs:stopPolling'),
    getPollingStatus: () => ipcRenderer.invoke('printJobs:getStatus'),
    getUpdateStatus: () => ipcRenderer.invoke('updates:getStatus'),
    checkForUpdates: () => ipcRenderer.invoke('updates:check'),
    downloadUpdate: () => ipcRenderer.invoke('updates:download'),
    installUpdate: () => ipcRenderer.invoke('updates:install'),
    exportLocalDiagnostics: () => ipcRenderer.invoke('diagnostics:export'),
    onUpdateStatus: (callback: any) => {
        const listener = (_event: any, value: any) => callback(value);
        ipcRenderer.on('updates:statusChanged', listener);
        return () => ipcRenderer.removeListener('updates:statusChanged', listener);
    },
    restartApp: () => ipcRenderer.invoke('app:restart'),
    openWhatsApp: (url: string) => ipcRenderer.invoke('external:openWhatsApp', url),
    // ESC/POS Direct Print Engine (TYSSO USB & Xprinter LAN)
    printEscPos: (idempotencyKey: string, printerId: string, payload: any, options?: any) =>
        ipcRenderer.invoke('printers:escpos:submit', { idempotencyKey, printerId, payload, options }),
    reprintEscPos: (originalJobId: string, actorId: string, actorName: string, reason: string) =>
        ipcRenderer.invoke('printers:escpos:reprint', { originalJobId, actorId, actorName, reason }),
    getEscPosProfiles: () =>
        ipcRenderer.invoke('printers:escpos:profiles'),
    updateEscPosProfile: (id: string, updates: any) =>
        ipcRenderer.invoke('printers:escpos:updateProfile', { id, updates }),
});
