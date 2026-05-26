import { describe, it, expect } from 'vitest';
import { POSOrderSchema } from './index';

describe('@dms/shared exports', () => {
    it('should export POSOrderSchema', () => {
        expect(POSOrderSchema).toBeDefined();
        expect(POSOrderSchema.parse).toBeDefined();
        expect(POSOrderSchema.safeParse).toBeDefined();
    });
});
