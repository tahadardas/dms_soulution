export type ReceiptPolicy = 'NONE' | 'ASK' | 'AUTO';
export type KitchenPolicy = 'NONE' | 'AUTO';

export interface PrintPolicy {
    receipt: ReceiptPolicy;
    kitchen: KitchenPolicy;
}

interface RawPrintingSettings {
    receiptAfterSale?: ReceiptPolicy;
    autoPrintReceipt?: boolean;
    kitchenPrintMode?: KitchenPolicy;
    autoPrintKOT?: boolean;
}

/** The single place that turns stored printing settings (new and legacy keys) into the two policies. */
export const resolvePrintPolicy = (settings: RawPrintingSettings | null | undefined): PrintPolicy => ({
    receipt: settings?.receiptAfterSale || (settings?.autoPrintReceipt ? 'AUTO' : 'ASK'),
    kitchen: settings?.kitchenPrintMode || (settings?.autoPrintKOT ? 'AUTO' : 'NONE')
});

/** Receipt and kitchen are independent: the receipt answer never decides the kitchen paper. */
export const toPrintIntents = (policy: PrintPolicy, receiptAnswer?: boolean) => ({
    receiptIntent: (policy.receipt === 'AUTO' || (policy.receipt === 'ASK' && receiptAnswer === true) ? 'PRINT' : 'NONE') as 'PRINT' | 'NONE',
    kitchenIntent: (policy.kitchen === 'AUTO' ? 'PRINT' : 'NONE') as 'PRINT' | 'NONE'
});
