import React, { createContext, useContext, useMemo } from 'react';
import { HotkeysProvider, useHotkeys, type HotkeyCallback } from 'react-hotkeys-hook';
import {
    DMS_SHORTCUTS,
    getShortcutDefinition,
    isEditableShortcutTarget,
    type DMSShortcutDefinition,
    type DMSShortcutId
} from './shortcutRegistry';

interface ShortcutContextValue {
    registry: readonly DMSShortcutDefinition[];
}

const ShortcutContext = createContext<ShortcutContextValue>({ registry: DMS_SHORTCUTS });

export const DMSShortcutProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const value = useMemo(() => ({ registry: DMS_SHORTCUTS }), []);
    return <HotkeysProvider initiallyActiveScopes={['global', 'pos']}>
        <ShortcutContext.Provider value={value}>{children}</ShortcutContext.Provider>
    </HotkeysProvider>;
};

export const useShortcutRegistry = () => useContext(ShortcutContext);

interface UseDMSHotkeyOptions {
    enabled?: boolean;
    allowInFormFields?: boolean;
    allowWhileCriticalModal?: boolean;
    preventDefault?: boolean;
    overrideKeys?: string;
}

export const useDMSHotkey = (
    id: DMSShortcutId,
    callback: HotkeyCallback,
    options: UseDMSHotkeyOptions = {},
    dependencies: React.DependencyList = []
) => {
    const definition = getShortcutDefinition(id);
    const keys = options.overrideKeys || definition.defaultKeys;
    return useHotkeys(keys, callback, {
        enabled: options.enabled ?? true,
        scopes: definition.scope,
        preventDefault: options.preventDefault ?? true,
        enableOnFormTags: options.allowInFormFields ?? definition.allowInFormFields ?? false,
        enableOnContentEditable: options.allowInFormFields ?? definition.allowInFormFields ?? false,
        description: definition.descriptionKey,
        metadata: { id, priority: definition.priority },
        ignoreEventWhen: event => {
            if (!(options.allowInFormFields ?? definition.allowInFormFields) && isEditableShortcutTarget(event.target)) return true;
            if (!(options.allowWhileCriticalModal ?? definition.allowWhileCriticalModal)
                && document.documentElement.dataset.dmsCriticalModalOpen === 'true') return true;
            return false;
        }
    }, dependencies);
};
