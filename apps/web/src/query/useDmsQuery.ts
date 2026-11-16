import {
    QueryKey,
    useMutation,
    UseMutationResult,
    useQuery,
    UseQueryResult
} from '@tanstack/react-query';
import { useMemo } from 'react';
import { useApi } from '../hooks/useApi';
import { useAppConfig } from '../context/AppConfigContext';
import { useAuth } from '../context/AuthContext';
import type { DmsQueryScope } from './queryKeys';

export const useDmsQueryScope = (): DmsQueryScope => {
    const { apiUrl, runtimeConfig } = useAppConfig();
    const { user } = useAuth();

    return useMemo(() => ({
        server: apiUrl,
        serverInstallationId: runtimeConfig.serverInstallationId || 'local',
        runtimeMode: runtimeConfig.installationMode,
        userId: user?.id ?? 'anonymous',
        branchId: user?.branch_id ?? runtimeConfig.branchId ?? 'all'
    }), [
        apiUrl,
        runtimeConfig.branchId,
        runtimeConfig.installationMode,
        runtimeConfig.serverInstallationId,
        user?.branch_id,
        user?.id
    ]);
};

export interface DmsQueryOptions<TData> {
    queryKey: QueryKey;
    path: string;
    enabled?: boolean;
    staleTime?: number;
    refetchInterval?: number | false;
    select?: (data: TData) => TData;
}

export const useDmsQuery = <TData>({
    queryKey,
    path,
    enabled = true,
    staleTime,
    refetchInterval,
    select
}: DmsQueryOptions<TData>): UseQueryResult<TData, Error> => {
    const api = useApi();
    return useQuery<TData, Error>({
        queryKey,
        queryFn: () => api<TData>(path),
        enabled,
        staleTime,
        refetchInterval,
        select
    });
};

export interface DmsMutationOptions<TData, TVariables> {
    mutationFn: (api: ReturnType<typeof useApi>, variables: TVariables) => Promise<TData>;
}

export const useDmsMutation = <TData, TVariables>({
    mutationFn
}: DmsMutationOptions<TData, TVariables>): UseMutationResult<TData, Error, TVariables> => {
    const api = useApi();
    return useMutation<TData, Error, TVariables>({
        mutationFn: (variables) => mutationFn(api, variables),
        retry: false
    });
};
