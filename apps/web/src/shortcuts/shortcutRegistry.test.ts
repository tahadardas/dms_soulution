import { describe, expect, it } from 'vitest';
import { findShortcutConflicts, normalizeShortcut } from './shortcutRegistry';

describe('DMS shortcut registry', () => {
    it('normalizes configured shortcuts and preserves safe defaults', () => {
        expect(normalizeShortcut(' Ctrl + K ', 'mod+k')).toBe('ctrl+k');
        expect(normalizeShortcut('', 'f8')).toBe('f8');
    });

    it('reports duplicate configured bindings before they can be activated', () => {
        const conflicts = findShortcutConflicts({
            'pos.saveOrder': 'F9',
            'pos.printReceipt': 'f9'
        });
        expect(conflicts.some(conflict => conflict.binding === 'f9'
            && conflict.ids.includes('pos.saveOrder')
            && conflict.ids.includes('pos.printReceipt'))).toBe(true);
    });
});
