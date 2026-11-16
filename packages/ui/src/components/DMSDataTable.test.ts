import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DMSDataTable, type DMSColumnDef } from './DMSDataTable';

type Row = { id: string; name: string; amount: string };

const columns: DMSColumnDef<Row>[] = [
    { accessorKey: 'name', header: 'الصنف' },
    { accessorKey: 'amount', header: 'المبلغ' }
];

describe('DMSDataTable', () => {
    it('renders keyboard-accessible rows and controlled column visibility', () => {
        const html = renderToStaticMarkup(React.createElement(DMSDataTable<Row>, {
            data: [{ id: '1', name: 'شاورما عربي', amount: '9999-marker' }],
            columns,
            getRowId: (row) => row.id,
            onRowClick: () => undefined,
            columnVisibility: { amount: false },
            columnSettingsLabel: 'الأعمدة'
        }));

        expect(html).toContain('tabindex="0"');
        expect(html).toContain('شاورما عربي');
        expect(html).not.toContain('9999-marker');
        expect(html).toContain('الأعمدة');
    });

    it('renders explicit loading and permission states instead of an empty body', () => {
        const loading = renderToStaticMarkup(React.createElement(DMSDataTable<Row>, {
            data: [], columns, isLoading: true, loadingMessage: 'تحميل آمن'
        }));
        const denied = renderToStaticMarkup(React.createElement(DMSDataTable<Row>, {
            data: [], columns, permissionDenied: true, permissionMessage: 'غير مصرح'
        }));

        expect(loading).toContain('تحميل آمن');
        expect(denied).toContain('غير مصرح');
    });
});
