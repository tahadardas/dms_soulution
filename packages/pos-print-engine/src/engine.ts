/**
 * POS Print Engine - Orchestrator & Dispatcher
 * Per-printer serialization, Idempotency enforcement, State machine & Fail-safe recovery
 */

import crypto from 'crypto';
import {
    IPrintJobStore,
    PrinterProfile,
    PrintJob,
    PrintJobState,
    PrintOptions,
    ReceiptData,
    KitchenReceiptData
} from './types';
import { profileRegistry } from './profiles';
import { generateReceiptHtml, generateKitchenKotHtml } from './receipt-html';
import { ElectronReceiptRenderer } from './render-electron';
import { EscPosEncoder } from './escpos';
import { transportDispatcher } from './transports';
import { FilePrintJobStore } from './file-store';

export class PrintEngine {
    private store: IPrintJobStore;
    /** FIFO task queue per printerId to guarantee sequential byte delivery */
    private printerQueues: Map<string, Promise<unknown>> = new Map();

    constructor(store?: IPrintJobStore) {
        this.store = store || new FilePrintJobStore();
    }

    /**
     * Enqueue and serialize execution per printer
     */
    private enqueueForPrinter<T>(printerId: string, task: () => Promise<T>): Promise<T> {
        const currentQueue = this.printerQueues.get(printerId) || Promise.resolve();
        const nextQueue = currentQueue
            .then(() => task())
            .catch(() => task()); // continue queue even if previous task failed

        this.printerQueues.set(printerId, nextQueue);
        return nextQueue as Promise<T>;
    }

    /**
     * Print a Receipt or Kitchen Ticket with Idempotency Protection
     */
    async print(
        idempotencyKey: string,
        printerId: string,
        payload: ReceiptData | KitchenReceiptData | Record<string, any>,
        options: PrintOptions = {}
    ): Promise<PrintJob> {
        const profile = profileRegistry.get(printerId);
        if (!profile) {
            throw new Error(`Printer profile '${printerId}' not configured in registry.`);
        }

        // 1. Idempotency Check
        const existingJob = await this.store.getJobByIdempotencyKey(idempotencyKey);
        if (existingJob) {
            if (existingJob.jobState === 'accepted_not_confirmed') {
                await this.store.recordAudit({
                    id: crypto.randomUUID(),
                    printJobId: existingJob.id,
                    actorId: options.actorId,
                    action: 'IDEMPOTENCY_HIT_ALREADY_ACCEPTED',
                    reason: 'Job already successfully dispatched to spooler/socket',
                    createdAt: new Date().toISOString()
                });
                return existingJob;
            }

            if (existingJob.jobState === 'review_required') {
                throw new Error(
                    `REVIEW_REQUIRED: Print job '${idempotencyKey}' interrupted during dispatch. ` +
                    `Physical inspection required before reprinting to prevent duplicate paper.`
                );
            }

            if (existingJob.jobState === 'dispatching') {
                throw new Error(
                    `DISPATCH_IN_PROGRESS: Print job '${idempotencyKey}' is currently being sent to printer.`
                );
            }
        }

        // 2. Create or initialize Job
        const jobId = existingJob ? existingJob.id : crypto.randomUUID();
        const documentId = (payload as any).order?.orderNumber || (payload as any).documentId || jobId;
        const jobType = (payload as any).station !== undefined ? 'KOT' : 'RECEIPT';

        const job: PrintJob = existingJob || {
            id: jobId,
            idempotencyKey,
            documentId,
            printerId,
            jobType,
            jobState: 'queued',
            payload,
            attempts: 0,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };

        if (!existingJob) {
            await this.store.saveJob(job);
        }

        // 3. Serialize per physical printer queue
        return this.enqueueForPrinter(printerId, async () => {
            await this.store.incrementAttempts(jobId);

            // Phase: Rendering
            await this.store.updateJobState(jobId, 'rendering');
            let rasterBuffer: Buffer;

            try {
                // Generate HTML
                let html = '';
                if (jobType === 'KOT') {
                    html = generateKitchenKotHtml(payload as KitchenReceiptData, { dotsPerLine: profile.dotsPerLine });
                } else if ((payload as any).items && (payload as any).header) {
                    html = generateReceiptHtml(payload as ReceiptData, { dotsPerLine: profile.dotsPerLine });
                } else if (typeof (payload as any).html === 'string') {
                    html = (payload as any).html;
                } else {
                    throw new Error('Unsupported payload format for thermal printing');
                }

                // Render offscreen Chromium bitmap
                const renderResult = await ElectronReceiptRenderer.renderHtml(html, {
                    dotsPerLine: profile.dotsPerLine
                });

                // Encode ESC/POS binary
                rasterBuffer = EscPosEncoder.encodeRasterBitmap(renderResult.rasterInput, {
                    feedLinesBeforeCut: profile.feedLinesBeforeCut,
                    cutType: profile.cutType,
                    openCashDrawer: options.openDrawer !== undefined ? options.openDrawer : profile.openCashDrawer,
                    buzzer: options.buzzer !== undefined ? options.buzzer : profile.buzzer
                });
            } catch (renderError: any) {
                const errMsg = `Render Error: ${renderError.message}`;
                await this.store.updateJobState(jobId, 'failed_before_send', errMsg);
                await this.store.recordAudit({
                    id: crypto.randomUUID(),
                    printJobId: jobId,
                    actorId: options.actorId,
                    action: 'RENDER_FAILED',
                    reason: errMsg,
                    createdAt: new Date().toISOString()
                });
                throw new Error(errMsg);
            }

            // Phase: Dispatching
            await this.store.updateJobState(jobId, 'dispatching');

            try {
                const transportResult = await transportDispatcher.dispatch(
                    profile,
                    rasterBuffer,
                    `POS-${job.documentId}`
                );

                if (transportResult.success) {
                    await this.store.updateJobState(jobId, 'accepted_not_confirmed');
                    await this.store.recordAudit({
                        id: crypto.randomUUID(),
                        printJobId: jobId,
                        actorId: options.actorId,
                        action: 'DISPATCH_ACCEPTED',
                        reason: `Sent ${transportResult.bytesSent} bytes via ${transportResult.transport}`,
                        createdAt: new Date().toISOString()
                    });

                    job.jobState = 'accepted_not_confirmed';
                    return job;
                } else {
                    // Check if failure happened before or after send started
                    const stateAfterFailure: PrintJobState = transportResult.bytesSent > 0
                        ? 'review_required'
                        : 'failed_before_send';

                    await this.store.updateJobState(jobId, stateAfterFailure, transportResult.error);
                    await this.store.recordAudit({
                        id: crypto.randomUUID(),
                        printJobId: jobId,
                        actorId: options.actorId,
                        action: 'DISPATCH_FAILED',
                        reason: transportResult.error,
                        createdAt: new Date().toISOString()
                    });

                    throw new Error(`Print dispatch failed: ${transportResult.error}`);
                }
            } catch (dispatchError: any) {
                // If an unexpected error/exception occurred during transport
                const isInterrupted = job.jobState === 'dispatching';
                const finalState: PrintJobState = isInterrupted ? 'review_required' : 'failed_before_send';
                await this.store.updateJobState(jobId, finalState, dispatchError.message);
                throw dispatchError;
            }
        });
    }

    /**
     * Authorize a reprint with an audit trail and new idempotency key
     */
    async reprint(
        originalJobId: string,
        actorId: string,
        actorName: string,
        reason: string
    ): Promise<PrintJob> {
        const original = await this.store.getJobById(originalJobId);
        if (!original) {
            throw new Error(`Original print job '${originalJobId}' not found.`);
        }

        const reprintKey = `reprint:${originalJobId}:${Date.now()}`;
        const clonedPayload = JSON.parse(JSON.stringify(original.payload));

        clonedPayload.isReprint = true;
        clonedPayload.reprintInfo = {
            actorName,
            reason,
            reprintAt: new Date().toLocaleString('ar-EG')
        };

        await this.store.recordAudit({
            id: crypto.randomUUID(),
            printJobId: originalJobId,
            actorId,
            action: 'REPRINT_REQUESTED',
            reason: `Reprint authorized by ${actorName}: ${reason}`,
            createdAt: new Date().toISOString()
        });

        return this.print(reprintKey, original.printerId, clonedPayload, {
            actorId,
            actorName,
            reprintReason: reason
        });
    }

    /**
     * Check pending jobs and re-evaluate recoverability after app restart
     */
    async recoverPendingJobs(): Promise<void> {
        const pending = await this.store.listPendingJobs();
        for (const job of pending) {
            if (job.jobState === 'rendering') {
                // Rendering interrupted by app exit: safe to reset to queued
                await this.store.updateJobState(job.id, 'queued', 'Recovered upon restart');
            }
        }
    }
}

export const defaultPrintEngine = new PrintEngine();
