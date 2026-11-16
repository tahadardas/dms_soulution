export type DmsQueryScope = Readonly<{
    server: string;
    serverInstallationId: string;
    runtimeMode: string;
    userId: number | 'anonymous';
    branchId: number | 'all';
}>;

export type QueryFilter = Readonly<Record<string, string | number | boolean | null | undefined>>;

const scopeKey = (scope: DmsQueryScope) => [
    'dms',
    scope.runtimeMode,
    scope.serverInstallationId,
    scope.server,
    scope.userId,
    scope.branchId
] as const;

const resourceKey = (
    scope: DmsQueryScope,
    resource: string,
    filters?: QueryFilter
) => filters
    ? [...scopeKey(scope), resource, filters] as const
    : [...scopeKey(scope), resource] as const;

export const dmsQueryKeys = {
    scope: scopeKey,
    auth: (scope: DmsQueryScope) => resourceKey(scope, 'auth'),
    users: (scope: DmsQueryScope, filters?: QueryFilter) => resourceKey(scope, 'users', filters),
    products: (scope: DmsQueryScope, filters?: QueryFilter) => resourceKey(scope, 'products', filters),
    stock: (scope: DmsQueryScope, filters?: QueryFilter) => resourceKey(scope, 'stock', filters),
    inventoryMovements: (scope: DmsQueryScope, filters?: QueryFilter) => resourceKey(scope, 'inventory-movements', filters),
    branches: (scope: DmsQueryScope, filters?: QueryFilter) => resourceKey(scope, 'branches', filters),
    posHistory: (scope: DmsQueryScope, filters?: QueryFilter) => resourceKey(scope, 'pos-history', filters),
    openChecks: (scope: DmsQueryScope, filters?: QueryFilter) => resourceKey(scope, 'open-checks', filters),
    tables: (scope: DmsQueryScope, filters?: QueryFilter) => resourceKey(scope, 'tables', filters),
    kds: (scope: DmsQueryScope, filters?: QueryFilter) => resourceKey(scope, 'kds', filters),
    purchases: (scope: DmsQueryScope, filters?: QueryFilter) => resourceKey(scope, 'purchases', filters),
    salesInvoices: (scope: DmsQueryScope, filters?: QueryFilter) => resourceKey(scope, 'sales-invoices', filters),
    journals: (scope: DmsQueryScope, filters?: QueryFilter) => resourceKey(scope, 'journals', filters),
    reports: (scope: DmsQueryScope, filters?: QueryFilter) => resourceKey(scope, 'reports', filters),
    printers: (scope: DmsQueryScope, filters?: QueryFilter) => resourceKey(scope, 'printers', filters),
    printJobs: (scope: DmsQueryScope, filters?: QueryFilter) => resourceKey(scope, 'print-jobs', filters),
    dashboards: (scope: DmsQueryScope, filters?: QueryFilter) => resourceKey(scope, 'dashboards', filters)
};
