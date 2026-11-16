import React from 'react';
import './Table.css';

export interface Column<T> {
    header: string;
    accessorKey?: keyof T;
    cell?: (item: T) => React.ReactNode;
    width?: string;
    type?: 'numeric' | 'text';
}

export interface TableProps<T> {
    data: T[];
    columns: Column<T>[];
    onRowClick?: (item: T) => void;
    isLoading?: boolean;
    loadingMessage?: string;
    emptyMessage?: string;
    stickyHeader?: boolean;
    stickyFirstColumn?: boolean;
    footer?: React.ReactNode;
    density?: 'compact' | 'comfortable';
}

const STICKY_HEADER_ROW_THRESHOLD = 15;

export function Table<T extends { id?: string | number }>({
    data,
    columns,
    onRowClick,
    isLoading,
    loadingMessage = 'جاري التحميل...',
    emptyMessage = 'لا توجد بيانات',
    stickyHeader,
    stickyFirstColumn = false,
    footer,
    density = 'comfortable'
}: TableProps<T>) {
    const headerSticks = stickyHeader ?? data.length > STICKY_HEADER_ROW_THRESHOLD;
    const containerClassName = [
        'dms-table-container',
        headerSticks ? 'dms-table-container--sticky' : '',
        stickyFirstColumn ? 'dms-table-container--sticky-first' : ''
    ].filter(Boolean).join(' ');

    const tableClassName = [
        'dms-table',
        density === 'compact' ? 'dms-table--compact' : ''
    ].filter(Boolean).join(' ');

    return (
        <div className={containerClassName}>
            <table className={tableClassName}>
                <thead>
                    <tr>
                        {columns.map((col, idx) => (
                            <th
                                key={idx}
                                style={{ width: col.width }}
                                className={col.type === 'numeric' ? 'numeric' : ''}
                            >
                                {col.header}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {isLoading ? (
                        <tr>
                            <td colSpan={columns.length} className="dms-table-loading">{loadingMessage}</td>
                        </tr>
                    ) : data.length === 0 ? (
                        <tr>
                            <td colSpan={columns.length} className="dms-table-empty">{emptyMessage}</td>
                        </tr>
                    ) : (
                        data.map((row, rowIdx) => (
                            <tr
                                key={row.id || rowIdx}
                                onClick={() => onRowClick?.(row)}
                                className={onRowClick ? 'clickable' : ''}
                            >
                                {columns.map((col, colIdx) => (
                                    <td key={colIdx} className={col.type === 'numeric' ? 'numeric' : ''}>
                                        {col.cell ? col.cell(row) : (row as any)[col.accessorKey as string]}
                                    </td>
                                ))}
                            </tr>
                        ))
                    )}
                </tbody>
                {footer && (
                    <tfoot className="dms-table-footer">
                        {footer}
                    </tfoot>
                )}
            </table>
        </div>
    );
}
