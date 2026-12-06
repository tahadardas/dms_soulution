let restoreInProgress = false;
let restartRequired = false;
let recoveryRequired = false;
let restoreAwaitingFinalization = false;
let printingPaused = false;
let printingTickBusy = false;
let zReportTickBusy = false;
let hostHeartbeatBusy = false;
let activeMutatingOperations = 0;
let activeDbOperations = 0;
let restartHandler: (() => Promise<void> | void) | null = null;

export function isRestoreInProgress(): boolean {
    return restoreInProgress;
}

export function isRestoreAwaitingFinalization(): boolean {
    return restoreAwaitingFinalization;
}

export function markRestoreAwaitingFinalization(): void {
    restoreAwaitingFinalization = true;
}

export function clearRestoreAwaitingFinalization(): void {
    restoreAwaitingFinalization = false;
}

export function isRestartRequired(): boolean {
    return restartRequired;
}

export function isRecoveryRequired(): boolean {
    return recoveryRequired;
}

export function markRecoveryRequired(): void {
    recoveryRequired = true;
}

export function clearRecoveryRequired(): void {
    recoveryRequired = false;
}

export function isPrintingPaused(): boolean {
    return printingPaused;
}

export function tryEnterRestoreLock(): boolean {
    if (restoreInProgress) {
        return false;
    }
    restoreInProgress = true;
    printingPaused = true;
    return true;
}

export function enterRestoreLock(): void {
    restoreInProgress = true;
    printingPaused = true;
}

export function exitRestoreLock(): void {
    restoreInProgress = false;
    printingPaused = false;
}

export function markRestartRequired(): void {
    restartRequired = true;
}

export function clearRestartRequired(): void {
    restartRequired = false;
}

export function resetLifecycleState(options: { preserveRestoreLock?: boolean } = {}): void {
    if (!options.preserveRestoreLock) {
        restoreInProgress = false;
        restartRequired = false;
        recoveryRequired = false;
        restoreAwaitingFinalization = false;
        printingPaused = false;
    }
    printingTickBusy = false;
    zReportTickBusy = false;
    hostHeartbeatBusy = false;
    activeMutatingOperations = 0;
    activeDbOperations = 0;
}

export function beginActiveDbOperation(): () => void {
    activeDbOperations += 1;
    let released = false;
    return () => {
        if (released) return;
        released = true;
        activeDbOperations = Math.max(0, activeDbOperations - 1);
    };
}

export function getActiveDbOperations(): number {
    return activeDbOperations;
}

export function beginMutatingOperation(): () => void {
    activeMutatingOperations += 1;
    const releaseDb = beginActiveDbOperation();
    let released = false;
    return () => {
        if (released) return;
        released = true;
        activeMutatingOperations = Math.max(0, activeMutatingOperations - 1);
        releaseDb();
    };
}

export function getActiveMutatingOperations(): number {
    return activeMutatingOperations;
}

export function setPrintingTickBusy(busy: boolean): void {
    printingTickBusy = busy;
}

export function setZReportTickBusy(busy: boolean): void {
    zReportTickBusy = busy;
}

export function setHostHeartbeatBusy(busy: boolean): void {
    hostHeartbeatBusy = busy;
}

export async function waitForRestoreDrain(timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (
        activeMutatingOperations > 0
        || activeDbOperations > 0
        || printingTickBusy
        || zReportTickBusy
        || hostHeartbeatBusy
    ) {
        if (Date.now() >= deadline) {
            throw new Error('Timed out waiting for active operations and print queue to drain before restore');
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
}

export function registerRestartHandler(handler: (() => Promise<void> | void) | null): void {
    restartHandler = handler;
}

export function hasRestartHandler(): boolean {
    return restartHandler !== null;
}

export async function triggerApiRestart(): Promise<void> {
    if (!restartHandler) return;
    await restartHandler();
}
