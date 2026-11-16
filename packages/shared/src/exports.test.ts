import { describe, it, expect } from 'vitest';
import { ARABIC_PERMISSION_LABELS, PERMISSIONS, POSOrderSchema } from './index';

describe('@dms/shared exports', () => {
    it('should export POSOrderSchema', () => {
        expect(POSOrderSchema).toBeDefined();
        expect(POSOrderSchema.parse).toBeDefined();
        expect(POSOrderSchema.safeParse).toBeDefined();
    });

    it('provides an Arabic label for every permission code', () => {
        expect(PERMISSIONS).toBeDefined();
        expect(PERMISSIONS.POS_SALE).toBeDefined();
        for (const permission of Object.values(PERMISSIONS)) {
            expect(ARABIC_PERMISSION_LABELS[permission]).toMatch(/[\u0600-\u06ff]/);
            expect(ARABIC_PERMISSION_LABELS[permission]).not.toBe(permission);
        }
    });
});
