import React, { useEffect, useRef } from 'react';
import { dmsQueryClient } from './queryClient';
import { dmsQueryKeys } from './queryKeys';
import { useDmsQueryScope } from './useDmsQuery';

export const QueryScopeGuard: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const scope = useDmsQueryScope();
    const scopedKey = dmsQueryKeys.scope(scope);
    const fingerprint = JSON.stringify(scopedKey);
    const previousFingerprint = useRef(fingerprint);
    const previousScopeKey = useRef<readonly unknown[]>(scopedKey);

    useEffect(() => {
        if (previousFingerprint.current !== fingerprint) {
            const staleScope = previousScopeKey.current;
            void dmsQueryClient.cancelQueries({ queryKey: staleScope });
            dmsQueryClient.removeQueries({ queryKey: staleScope });
            previousFingerprint.current = fingerprint;
            previousScopeKey.current = scopedKey;
        }
    }, [fingerprint, scopedKey]);

    return <>{children}</>;
};
