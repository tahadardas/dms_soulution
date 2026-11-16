export type DMSShortcutId =
    | 'global.search'
    | 'global.back'
    | 'pos.saveOrder'
    | 'pos.printReceipt'
    | 'pos.printKitchen'
    | 'pos.focusSearch'
    | 'pos.category';

export interface DMSShortcutDefinition {
    id: DMSShortcutId;
    defaultKeys: string;
    scope: 'global' | 'pos';
    priority: number;
    descriptionKey: string;
    allowInFormFields?: boolean;
    allowWhileCriticalModal?: boolean;
}

export const DMS_SHORTCUTS: readonly DMSShortcutDefinition[] = [
    { id: 'global.search', defaultKeys: 'mod+k', scope: 'global', priority: 100, descriptionKey: 'ux.shortcuts.globalSearch' },
    { id: 'global.back', defaultKeys: 'alt+left', scope: 'global', priority: 20, descriptionKey: 'ux.shortcuts.goBack' },
    { id: 'pos.saveOrder', defaultKeys: 'f8', scope: 'pos', priority: 80, descriptionKey: 'settings.posFields.shortcutSave' },
    { id: 'pos.printReceipt', defaultKeys: 'f9', scope: 'pos', priority: 80, descriptionKey: 'settings.posFields.shortcutPrintReceipt' },
    { id: 'pos.printKitchen', defaultKeys: 'f10', scope: 'pos', priority: 80, descriptionKey: 'settings.posFields.shortcutPrintKOT' },
    { id: 'pos.focusSearch', defaultKeys: '/', scope: 'pos', priority: 30, descriptionKey: 'ux.shortcuts.focusProductSearch' },
    { id: 'pos.category', defaultKeys: 'alt+1,alt+2,alt+3,alt+4,alt+5,alt+6,alt+7,alt+8,alt+9', scope: 'pos', priority: 25, descriptionKey: 'ux.shortcuts.selectCategory' }
] as const;

export const getShortcutDefinition = (id: DMSShortcutId) => DMS_SHORTCUTS.find(shortcut => shortcut.id === id)!;

export const normalizeShortcut = (value: string | undefined, fallback: string): string => {
    const normalized = String(value || '').trim().toLowerCase().replace(/\s+/g, '');
    return normalized || fallback;
};

export const findShortcutConflicts = (bindings: Partial<Record<DMSShortcutId, string>>) => {
    const byBinding = new Map<string, DMSShortcutId[]>();
    DMS_SHORTCUTS.forEach(definition => {
        const binding = normalizeShortcut(bindings[definition.id], definition.defaultKeys);
        const ids = byBinding.get(binding) || [];
        ids.push(definition.id);
        byBinding.set(binding, ids);
    });
    return Array.from(byBinding.entries())
        .filter(([, ids]) => ids.length > 1)
        .map(([binding, ids]) => ({ binding, ids }));
};

export const isEditableShortcutTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof HTMLElement)) return false;
    return target.isContentEditable || Boolean(target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]'));
};
