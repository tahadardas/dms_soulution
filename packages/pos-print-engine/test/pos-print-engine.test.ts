import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
    profileRegistry,
    DEFAULT_PROFILES,
    generateReceiptHtml,
    generateKitchenKotHtml,
    sanitizeHtml,
    EscPosEncoder,
    PrintEngine,
    FilePrintJobStore,
    ReceiptData,
    KitchenReceiptData
} from '../src';

describe('POS Print Engine - Unit & Integration Test Suite', () => {
    describe('1. Printer Profiles (TYSSO PRP-250C & Xprinter XP-Q838L)', () => {
        it('should have preconfigured TYSSO PRP-250C (USB RAW WinSpool)', () => {
            const tysso = profileRegistry.get('ty-sso-usb');
            expect(tysso).toBeDefined();
            expect(tysso?.name).toContain('TYSSO');
            expect(tysso?.transport).toBe('winspool');
            expect(tysso?.dotsPerLine).toBe(576);
            expect(tysso?.openCashDrawer).toBe(true);
            expect(tysso?.cutType).toBe('partial');
        });

        it('should have preconfigured Xprinter XP-Q838L (LAN TCP 9100)', () => {
            const xprinter = profileRegistry.get('xprinter-lan');
            expect(xprinter).toBeDefined();
            expect(xprinter?.name).toContain('Xprinter');
            expect(xprinter?.transport).toBe('tcp');
            expect(xprinter?.port).toBe(9100);
            expect(xprinter?.dotsPerLine).toBe(576);
            expect(xprinter?.buzzer).toBe(true);
            expect(xprinter?.cutType).toBe('partial');
        });

        it('should allow dynamic profile updates and registry management', () => {
            profileRegistry.update('xprinter-lan', { target: '192.168.1.120', dotsPerLine: 512 });
            const updated = profileRegistry.get('xprinter-lan');
            expect(updated?.target).toBe('192.168.1.120');
            expect(updated?.dotsPerLine).toBe(512);

            // Restore
            profileRegistry.update('xprinter-lan', { target: '192.168.1.80', dotsPerLine: 576 });
        });
    });

    describe('2. Arabic HTML Receipt Generator', () => {
        const sampleReceipt: ReceiptData = {
            header: {
                restaurantName: 'مطعم السلطان',
                branchName: 'فرع الرياض',
                taxNumber: '310123456700003'
            },
            order: {
                orderNumber: '142',
                invoiceNumber: 'INV-2026-000142',
                date: '2026-11-14',
                time: '14:35:20',
                cashierName: 'أحمد',
                tableNumber: 'T-08',
                orderType: 'dine_in'
            },
            items: [
                { id: '1', name: 'شاورما عربي دجاج', qty: 2, unitPrice: 28, totalPrice: 56, notes: 'بدون بصل' },
                { id: '2', name: 'مشاوي مشكل', qty: 1, unitPrice: 145, totalPrice: 145 }
            ],
            subtotal: 201,
            discount: { amount: 20.10, label: 'خصم خاص' },
            taxes: [{ name: 'ضريبة القيمة المضافة', rate: 15, amount: 27.14 }],
            total: 208.04,
            payments: [{ method: 'card', amount: 208.04 }],
            footer: {
                notes: 'شكراً لزيارتكم',
                qrCodeData: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='
            }
        };

        it('should render RTL layout with Arabic font families and width constraint', () => {
            const html = generateReceiptHtml(sampleReceipt, { dotsPerLine: 576 });
            expect(html).toContain('dir="rtl"');
            expect(html).toContain('مطعم السلطان');
            expect(html).toContain('شاورما عربي دجاج');
            expect(html).toContain('بدون بصل');
            expect(html).toContain('310123456700003');
            expect(html).toContain('width: 576px;');
            expect(html).toContain('208.04');
            expect(html).toContain('data:image/png;base64');
        });

        it('should sanitize HTML inputs to prevent markup injection', () => {
            const sanitized = sanitizeHtml('<script>alert("xss")</script>');
            expect(sanitized).toBe('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
        });

        it('should render reprint banner when isReprint is true', () => {
            const reprintReceipt: ReceiptData = {
                ...sampleReceipt,
                isReprint: true,
                reprintInfo: {
                    actorName: 'سارة المشرفة',
                    reason: 'تلف النسخة الأولى',
                    reprintAt: '2026-11-14 15:00:00'
                }
            };
            const html = generateReceiptHtml(reprintReceipt);
            expect(html).toContain('نسخة إعادة طباعة');
            expect(html).toContain('سارة المشرفة');
            expect(html).toContain('تلف النسخة الأولى');
        });
    });

    describe('3. Kitchen KOT Ticket Generator', () => {
        const sampleKot: KitchenReceiptData = {
            station: 'محطة المشاوي',
            order: {
                orderNumber: '142',
                date: '2026-11-14',
                time: '14:35:20',
                tableNumber: 'T-08',
                orderType: 'dine_in'
            },
            items: [
                { name: 'شاورما عربي دجاج', qty: 2, notes: 'زيادة ثوم' },
                { name: 'مشاوي مشكل', qty: 1 }
            ],
            notes: 'طلب عاجل'
        };

        it('should render high-contrast kitchen ticket with NO prices or amounts', () => {
            const html = generateKitchenKotHtml(sampleKot, { dotsPerLine: 576 });
            expect(html).toContain('محطة المشاوي');
            expect(html).toContain('T-08');
            expect(html).toContain('[ 2 ]');
            expect(html).toContain('شاورما عربي دجاج');
            expect(html).toContain('زيادة ثوم');
            expect(html).toContain('طلب عاجل');
            // Ensure no currency or prices are rendered in kitchen ticket
            expect(html).not.toContain('208.04');
            expect(html).not.toContain('ر.س');
            expect(html).not.toContain('SAR');
        });
    });

    describe('4. ESC/POS Binary Protocol Encoder (GS v 0)', () => {
        it('should generate valid ESC/POS commands with paper cut and drawer kick', () => {
            // Create a small 16x16 dummy pixel buffer (16*16*4 = 1024 bytes)
            const width = 16;
            const height = 16;
            const data = Buffer.alloc(width * height * 4, 0); // All black pixels (0,0,0,255)
            for (let i = 0; i < width * height; i++) {
                data[i * 4 + 3] = 255; // Alpha = 255
            }

            const binary = EscPosEncoder.encodeRasterBitmap({
                width,
                height,
                data,
                format: 'bgra'
            }, {
                openCashDrawer: true,
                buzzer: true,
                cutType: 'partial',
                feedLinesBeforeCut: 3
            });

            expect(binary).toBeInstanceOf(Buffer);
            expect(binary.length).toBeGreaterThan(0);

            // Check ESC @ init: 0x1B, 0x40
            expect(binary[0]).toBe(0x1B);
            expect(binary[1]).toBe(0x40);

            // Check cash drawer pulse: ESC p 0 25 250 -> 0x1B, 0x70, 0x00, 0x19, 0xFA
            expect(binary.includes(Buffer.from([0x1B, 0x70, 0x00, 0x19, 0xFA]))).toBe(true);

            // Check kitchen buzzer: ESC B 3 2 -> 0x1B, 0x42, 0x03, 0x02
            expect(binary.includes(Buffer.from([0x1B, 0x42, 0x03, 0x02]))).toBe(true);

            // Check GS v 0 raster header: 0x1D, 0x76, 0x30, 0x00
            expect(binary.includes(Buffer.from([0x1D, 0x76, 0x30, 0x00]))).toBe(true);

            // Check partial paper cut: GS V 66 0 -> 0x1D, 0x56, 0x42, 0x00
            expect(binary.includes(Buffer.from([0x1D, 0x56, 0x42, 0x00]))).toBe(true);
        });
    });

    describe('5. Print Job Store & Idempotency Safeguards', () => {
        const testStorePath = path.join(__dirname, 'test_store.json');

        beforeEach(() => {
            if (fs.existsSync(testStorePath)) {
                fs.unlinkSync(testStorePath);
            }
        });

        it('should save and retrieve print job by idempotency key', async () => {
            const store = new FilePrintJobStore(testStorePath);
            const testKey = 'sale:INV-001:cashier:original';

            const job = {
                id: 'job-123',
                idempotencyKey: testKey,
                documentId: 'INV-001',
                printerId: 'ty-sso-usb',
                jobType: 'RECEIPT' as const,
                jobState: 'accepted_not_confirmed' as const,
                payload: { test: true },
                attempts: 1,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            };

            await store.saveJob(job);

            const retrieved = await store.getJobByIdempotencyKey(testKey);
            expect(retrieved).not.toBeNull();
            expect(retrieved?.id).toBe('job-123');
            expect(retrieved?.jobState).toBe('accepted_not_confirmed');

            // Clean up
            if (fs.existsSync(testStorePath)) fs.unlinkSync(testStorePath);
        });

        it('should track state machine transitions and audit records', async () => {
            const store = new FilePrintJobStore(testStorePath);
            const job = {
                id: 'job-456',
                idempotencyKey: 'sale:INV-002:kitchen',
                documentId: 'INV-002',
                printerId: 'xprinter-lan',
                jobType: 'KOT' as const,
                jobState: 'queued' as const,
                payload: {},
                attempts: 0,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            };

            await store.saveJob(job);
            await store.updateJobState('job-456', 'dispatching');

            let updated = await store.getJobById('job-456');
            expect(updated?.jobState).toBe('dispatching');

            await store.updateJobState('job-456', 'review_required', 'Network dropped mid-transmission');
            updated = await store.getJobById('job-456');
            expect(updated?.jobState).toBe('review_required');
            expect(updated?.lastError).toContain('Network dropped');

            await store.recordAudit({
                id: 'audit-1',
                printJobId: 'job-456',
                actorId: 'user-supervisor',
                action: 'INTERRUPT_RECORDED',
                reason: 'Physical inspection needed',
                createdAt: new Date().toISOString()
            });

            // Clean up
            if (fs.existsSync(testStorePath)) fs.unlinkSync(testStorePath);
        });

        it('should reject prototype-polluting job keys in FilePrintJobStore', async () => {
            const store = new FilePrintJobStore(testStorePath);
            await expect(store.saveJob({
                id: '__proto__',
                idempotencyKey: 'safe-key',
                documentId: 'INV-POLLUTE',
                printerId: 'printer-1',
                jobType: 'RECEIPT',
                jobState: 'queued',
                payload: {},
                attempts: 0,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            })).rejects.toThrow(/Invalid job id/);

            await expect(store.saveJob({
                id: 'job-safe',
                idempotencyKey: 'constructor',
                documentId: 'INV-POLLUTE-2',
                printerId: 'printer-1',
                jobType: 'RECEIPT',
                jobState: 'queued',
                payload: {},
                attempts: 0,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            })).rejects.toThrow(/Invalid idempotency key/);

            expect(await store.getJobById('__proto__')).toBeNull();
            expect(await store.getJobByIdempotencyKey('toString')).toBeNull();
        });
    });

    describe('6. Windows Helper & Diagnostic Scripts', () => {
        it('should verify WinRawPrint.ps1 exists and contains Win32 OpenPrinter/StartDocPrinter P/Invoke', () => {
            const scriptPath = path.resolve(__dirname, '..', 'windows', 'WinRawPrint.ps1');
            expect(fs.existsSync(scriptPath)).toBe(true);
            const content = fs.readFileSync(scriptPath, 'utf-8');
            expect(content).toContain('OpenPrinter');
            expect(content).toContain('StartDocPrinter');
            expect(content).toContain('WritePrinter');
            expect(content).toContain('winspool.Drv');
            expect(content).toContain('pDataType');
        });

        it('should verify DiagnosePrinters.bat exists and is non-destructive', () => {
            const batPath = path.resolve(__dirname, '..', '..', '..', 'windows', 'DiagnosePrinters.bat');
            expect(fs.existsSync(batPath)).toBe(true);
            const content = fs.readFileSync(batPath, 'utf-8');
            expect(content).toContain('Get-Printer');
            expect(content).toContain('Get-Service');
            expect(content).toContain('dms-printer-diagnose.txt');
            expect(content).not.toContain('Remove-Printer');
            expect(content).not.toContain('del ');
        });
    });
});
