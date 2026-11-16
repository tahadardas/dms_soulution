import React, { KeyboardEvent, useEffect, useMemo, useState } from 'react';
import {
    ColumnDef,
    ColumnOrderState,
    ColumnSizingState,
    flexRender,
    functionalUpdate,
    getCoreRowModel,
    getFilteredRowModel,
    getPaginationRowModel,
    getSortedRowModel,
    PaginationState,
    SortingState,
    Updater,
    VisibilityState,
    useReactTable
} from '@tanstack/react-table';
import './DMSDataTable.css';

export type DMSColumnDef<TData> = ColumnDef<TData, unknown>;

interface StoredTablePreferences {
    columnVisibility?: VisibilityState;
    columnOrder?: ColumnOrderState;
    columnSizing?: ColumnSizingState;
}

const readPreferences = (key?: string): StoredTablePreferences => {
    if (!key || typeof window === 'undefined') return {};
    try {
        return JSON.parse(window.localStorage.getItem(`dms-table:${key}`) || '{}') as StoredTablePreferences;
    } catch {
        return {};
    }
};

const writePreferences = (key: string | undefined, value: StoredTablePreferences): void => {
    if (!key || typeof window === 'undefined') return;
    window.localStorage.setItem(`dms-table:${key}`, JSON.stringify(value));
};

export interface DMSDataTableProps<TData> {
    data: TData[];
    columns: DMSColumnDef<TData>[];
    getRowId?: (row: TData, index: number) => string;
    onRowClick?: (row: TData) => void;
    preferenceKey?: string;
    sorting?: SortingState;
    onSortingChange?: (sorting: SortingState) => void;
    globalFilter?: string;
    onGlobalFilterChange?: (value: string) => void;
    pagination?: PaginationState;
    onPaginationChange?: (pagination: PaginationState) => void;
    columnVisibility?: VisibilityState;
    onColumnVisibilityChange?: (visibility: VisibilityState) => void;
    columnOrder?: ColumnOrderState;
    onColumnOrderChange?: (order: ColumnOrderState) => void;
    columnSizing?: ColumnSizingState;
    onColumnSizingChange?: (sizing: ColumnSizingState) => void;
    manualSorting?: boolean;
    manualFiltering?: boolean;
    manualPagination?: boolean;
    pageCount?: number;
    totalCount?: number;
    isLoading?: boolean;
    errorMessage?: string;
    permissionDenied?: boolean;
    loadingMessage?: string;
    emptyMessage?: string;
    errorTitle?: string;
    permissionMessage?: string;
    previousLabel?: string;
    nextLabel?: string;
    pageLabel?: (current: number, total: number) => string;
    totalLabel?: (total: number) => string;
    columnSettingsLabel?: string;
    stickyHeader?: boolean;
}

export function DMSDataTable<TData>({
    data,
    columns,
    getRowId,
    onRowClick,
    preferenceKey,
    sorting,
    onSortingChange,
    globalFilter,
    onGlobalFilterChange,
    pagination,
    onPaginationChange,
    columnVisibility,
    onColumnVisibilityChange,
    columnOrder,
    onColumnOrderChange,
    columnSizing,
    onColumnSizingChange,
    manualSorting = false,
    manualFiltering = false,
    manualPagination = false,
    pageCount,
    totalCount,
    isLoading = false,
    errorMessage,
    permissionDenied = false,
    loadingMessage = 'جاري التحميل...',
    emptyMessage = 'لا توجد بيانات',
    errorTitle = 'تعذر تحميل البيانات',
    permissionMessage = 'لا تملك صلاحية عرض هذه البيانات.',
    previousLabel = 'السابق',
    nextLabel = 'التالي',
    pageLabel = (current, total) => `الصفحة ${current} من ${total}`,
    totalLabel = (total) => `${total} سجل`,
    columnSettingsLabel = 'الأعمدة',
    stickyHeader = true
}: DMSDataTableProps<TData>) {
    const initialPreferences = useMemo(() => readPreferences(preferenceKey), [preferenceKey]);
    const [internalSorting, setInternalSorting] = useState<SortingState>([]);
    const [internalGlobalFilter, setInternalGlobalFilter] = useState('');
    const [internalPagination, setInternalPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: 25 });
    const [internalColumnVisibility, setInternalColumnVisibility] = useState<VisibilityState>(initialPreferences.columnVisibility || {});
    const [internalColumnOrder, setInternalColumnOrder] = useState<ColumnOrderState>(initialPreferences.columnOrder || []);
    const [internalColumnSizing, setInternalColumnSizing] = useState<ColumnSizingState>(initialPreferences.columnSizing || {});

    const resolvedSorting = sorting ?? internalSorting;
    const resolvedGlobalFilter = globalFilter ?? internalGlobalFilter;
    const resolvedPagination = pagination ?? internalPagination;
    const resolvedColumnVisibility = columnVisibility ?? internalColumnVisibility;
    const resolvedColumnOrder = columnOrder ?? internalColumnOrder;
    const resolvedColumnSizing = columnSizing ?? internalColumnSizing;

    const updateSorting = (updater: Updater<SortingState>) => {
        const next = functionalUpdate(updater, resolvedSorting);
        onSortingChange?.(next);
        if (!onSortingChange) setInternalSorting(next);
    };
    const updateGlobalFilter = (updater: Updater<string>) => {
        const next = functionalUpdate(updater, resolvedGlobalFilter);
        onGlobalFilterChange?.(next);
        if (!onGlobalFilterChange) setInternalGlobalFilter(next);
    };
    const updatePagination = (updater: Updater<PaginationState>) => {
        const next = functionalUpdate(updater, resolvedPagination);
        onPaginationChange?.(next);
        if (!onPaginationChange) setInternalPagination(next);
    };
    const updateColumnVisibility = (updater: Updater<VisibilityState>) => {
        const next = functionalUpdate(updater, resolvedColumnVisibility);
        onColumnVisibilityChange?.(next);
        if (!onColumnVisibilityChange) setInternalColumnVisibility(next);
    };
    const updateColumnOrder = (updater: Updater<ColumnOrderState>) => {
        const next = functionalUpdate(updater, resolvedColumnOrder);
        onColumnOrderChange?.(next);
        if (!onColumnOrderChange) setInternalColumnOrder(next);
    };
    const updateColumnSizing = (updater: Updater<ColumnSizingState>) => {
        const next = functionalUpdate(updater, resolvedColumnSizing);
        onColumnSizingChange?.(next);
        if (!onColumnSizingChange) setInternalColumnSizing(next);
    };

    useEffect(() => {
        writePreferences(preferenceKey, {
            columnVisibility: resolvedColumnVisibility,
            columnOrder: resolvedColumnOrder,
            columnSizing: resolvedColumnSizing
        });
    }, [preferenceKey, resolvedColumnOrder, resolvedColumnSizing, resolvedColumnVisibility]);

    const table = useReactTable({
        data,
        columns,
        getRowId,
        state: {
            sorting: resolvedSorting,
            globalFilter: resolvedGlobalFilter,
            pagination: resolvedPagination,
            columnVisibility: resolvedColumnVisibility,
            columnOrder: resolvedColumnOrder,
            columnSizing: resolvedColumnSizing
        },
        onSortingChange: updateSorting,
        onGlobalFilterChange: updateGlobalFilter,
        onPaginationChange: updatePagination,
        onColumnVisibilityChange: updateColumnVisibility,
        onColumnOrderChange: updateColumnOrder,
        onColumnSizingChange: updateColumnSizing,
        getCoreRowModel: getCoreRowModel(),
        getSortedRowModel: manualSorting ? undefined : getSortedRowModel(),
        getFilteredRowModel: manualFiltering ? undefined : getFilteredRowModel(),
        getPaginationRowModel: manualPagination ? undefined : getPaginationRowModel(),
        manualSorting,
        manualFiltering,
        manualPagination,
        pageCount,
        columnResizeMode: 'onChange'
    });

    const visibleColumnCount = Math.max(1, table.getVisibleLeafColumns().length);
    const resolvedPageCount = Math.max(1, pageCount ?? table.getPageCount());
    const resolvedTotal = totalCount ?? (manualPagination ? data.length : table.getFilteredRowModel().rows.length);

    const activateRow = (event: KeyboardEvent<HTMLTableRowElement>, row: TData) => {
        if (!onRowClick || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        onRowClick(row);
    };

    return (
        <div className="dms-data-table" aria-busy={isLoading}>
            {table.getAllLeafColumns().some((column) => column.getCanHide()) && (
                <details className="dms-data-table__columns">
                    <summary>{columnSettingsLabel}</summary>
                    <div className="dms-data-table__columns-menu">
                        {table.getAllLeafColumns().filter((column) => column.getCanHide()).map((column) => (
                            <label key={column.id}>
                                <input
                                    type="checkbox"
                                    checked={column.getIsVisible()}
                                    onChange={column.getToggleVisibilityHandler()}
                                />
                                <span>{String(column.columnDef.header || column.id)}</span>
                            </label>
                        ))}
                    </div>
                </details>
            )}
            <div className="dms-data-table__viewport" role="region" tabIndex={0}>
                <table className="dms-data-table__table">
                    <thead className={stickyHeader ? 'dms-data-table__head--sticky' : undefined}>
                        {table.getHeaderGroups().map((headerGroup) => (
                            <tr key={headerGroup.id}>
                                {headerGroup.headers.map((header) => {
                                    const sortable = header.column.getCanSort();
                                    const sorted = header.column.getIsSorted();
                                    return (
                                        <th
                                            key={header.id}
                                            style={{ width: header.getSize() }}
                                            scope="col"
                                            aria-sort={sortable ? (sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : 'none') : undefined}
                                        >
                                            <button
                                                type="button"
                                                className="dms-data-table__header-button"
                                                disabled={!sortable}
                                                onClick={header.column.getToggleSortingHandler()}
                                            >
                                                {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                                                {sorted === 'asc' ? ' ▲' : sorted === 'desc' ? ' ▼' : null}
                                            </button>
                                            {header.column.getCanResize() && (
                                                <div
                                                    className={`dms-data-table__resizer${header.column.getIsResizing() ? ' is-resizing' : ''}`}
                                                    onMouseDown={header.getResizeHandler()}
                                                    onTouchStart={header.getResizeHandler()}
                                                    role="separator"
                                                    aria-orientation="vertical"
                                                />
                                            )}
                                        </th>
                                    );
                                })}
                            </tr>
                        ))}
                    </thead>
                    <tbody>
                        {permissionDenied ? (
                            <tr><td colSpan={visibleColumnCount} className="dms-data-table__state">{permissionMessage}</td></tr>
                        ) : isLoading ? (
                            <tr><td colSpan={visibleColumnCount} className="dms-data-table__state">{loadingMessage}</td></tr>
                        ) : errorMessage ? (
                            <tr>
                                <td colSpan={visibleColumnCount} className="dms-data-table__state dms-data-table__state--error">
                                    <strong>{errorTitle}</strong>
                                    <span>{errorMessage}</span>
                                </td>
                            </tr>
                        ) : table.getRowModel().rows.length === 0 ? (
                            <tr><td colSpan={visibleColumnCount} className="dms-data-table__state">{emptyMessage}</td></tr>
                        ) : table.getRowModel().rows.map((row) => (
                            <tr
                                key={row.id}
                                className={onRowClick ? 'is-clickable' : undefined}
                                tabIndex={onRowClick ? 0 : undefined}
                                onClick={() => onRowClick?.(row.original)}
                                onKeyDown={(event) => activateRow(event, row.original)}
                            >
                                {row.getVisibleCells().map((cell) => (
                                    <td key={cell.id} style={{ width: cell.column.getSize() }}>
                                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                                    </td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            {!permissionDenied && !errorMessage && (
                <div className="dms-data-table__footer">
                    <span>{totalLabel(resolvedTotal)}</span>
                    <div className="dms-data-table__pagination" aria-label="Pagination">
                        <button type="button" onClick={() => table.previousPage()} disabled={!table.getCanPreviousPage()}>
                            {previousLabel}
                        </button>
                        <span>{pageLabel(resolvedPagination.pageIndex + 1, resolvedPageCount)}</span>
                        <button type="button" onClick={() => table.nextPage()} disabled={!table.getCanNextPage()}>
                            {nextLabel}
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
