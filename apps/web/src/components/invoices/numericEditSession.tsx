import React, { createContext, useCallback, useMemo, useRef, useState } from 'react';

export interface NumericFieldHandle {
    /** Parses the raw text and commits it. Returns the validation error, or null when accepted. */
    commit: () => string | null;
}

export interface NumericEditSession {
    register: (id: string, handle: NumericFieldHandle) => () => void;
    setPending: (id: string, pending: boolean) => void;
    /** Commits every raw value synchronously. Returns the first error, or null. */
    flush: () => string | null;
}

export const NumericEditSessionContext = createContext<NumericEditSession | null>(null);

/** One edit session per document editor: raw numeric text counts as unsaved until committed. */
export function useNumericEditSession(): { session: NumericEditSession; hasPendingEdits: boolean } {
    const fields = useRef(new Map<string, NumericFieldHandle>());
    const pending = useRef(new Set<string>());
    const [hasPendingEdits, setHasPendingEdits] = useState(false);

    const session = useMemo<NumericEditSession>(() => {
        const setPending = (id: string, isPending: boolean) => {
            if (isPending) pending.current.add(id);
            else pending.current.delete(id);
            setHasPendingEdits(pending.current.size > 0);
        };
        return {
            setPending,
            register: (id, handle) => {
                fields.current.set(id, handle);
                return () => {
                    fields.current.delete(id);
                    setPending(id, false);
                };
            },
            flush: () => {
                let firstError: string | null = null;
                for (const field of Array.from(fields.current.values())) {
                    const error = field.commit();
                    if (error && !firstError) firstError = error;
                }
                return firstError;
            }
        };
    }, []);

    return { session, hasPendingEdits };
}

/**
 * Form state whose latest value is readable in the same tick it was set, so a save can build its
 * payload from the values committed a moment earlier.
 */
export function useSnapshotState<T>(initial: T | (() => T)) {
    const [state, setState] = useState<T>(initial);
    const ref = useRef(state);
    const set = useCallback((update: React.SetStateAction<T>) => {
        const next = typeof update === 'function' ? (update as (current: T) => T)(ref.current) : update;
        ref.current = next;
        setState(next);
    }, []);
    return [state, set, ref] as const;
}
