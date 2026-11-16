export interface StockSettlementDraft {
    registeredQuantity: number;
    actualQuantity: number;
    difference: number;
}

export const parseStockSettlement = (
    registeredQuantity: number,
    rawActualQuantity: string
): StockSettlementDraft | null => {
    if (rawActualQuantity.trim() === '') return null;

    const actualQuantity = Number(rawActualQuantity);
    if (!Number.isFinite(actualQuantity) || actualQuantity < 0) return null;

    const safeRegisteredQuantity = Number.isFinite(registeredQuantity) ? registeredQuantity : 0;
    return {
        registeredQuantity: safeRegisteredQuantity,
        actualQuantity,
        difference: actualQuantity - safeRegisteredQuantity
    };
};

export const requiresLargeStockSettlementConfirmation = (draft: StockSettlementDraft): boolean => {
    const absoluteDifference = Math.abs(draft.difference);
    const relativeThreshold = Math.abs(draft.registeredQuantity) * 0.25;
    return absoluteDifference >= Math.max(10, relativeThreshold);
};
