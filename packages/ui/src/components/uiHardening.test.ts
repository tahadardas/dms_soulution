import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Button } from './Button';
import { Input } from './Input';
import { Select } from './Select';
import { EmptyState, LoadingState } from './LoadingState';

describe('@dms/ui Phase 5 hardening', () => {
    it('renders accessible Button defaults and busy/touch attributes', () => {
        const html = renderToStaticMarkup(React.createElement(Button, {
            isLoading: true,
            touchTarget: true,
            variant: 'primary'
        }, 'حفظ'));

        expect(html).toContain('type="button"');
        expect(html).toContain('aria-busy="true"');
        expect(html).toContain('dms-btn--touch');
        expect(html).toContain('disabled');
    });

    it('links Input and Select errors with aria-invalid and role=alert', () => {
        const inputHtml = renderToStaticMarkup(React.createElement(Input, {
            label: 'المبلغ',
            error: 'قيمة غير صالحة'
        }));
        const selectHtml = renderToStaticMarkup(React.createElement(Select, {
            label: 'الفرع',
            error: 'الفرع مطلوب'
        }, React.createElement('option', { value: '1' }, 'الرئيسي')));

        expect(inputHtml).toContain('aria-invalid="true"');
        expect(inputHtml).toContain('role="alert"');
        expect(inputHtml).toContain('aria-describedby=');
        expect(selectHtml).toContain('aria-invalid="true"');
        expect(selectHtml).toContain('role="alert"');
    });

    it('renders LoadingState and all 6 EmptyState kinds consistently', () => {
        const loadingHtml = renderToStaticMarkup(React.createElement(LoadingState, { message: 'جاري التحميل' }));
        expect(loadingHtml).toContain('role="status"');
        expect(loadingHtml).toContain('aria-live="polite"');

        const kinds = [
            'no-records',
            'no-search-results',
            'loading',
            'permission-denied',
            'connection-failure',
            'server-error'
        ] as const;

        for (const kind of kinds) {
            const html = renderToStaticMarkup(React.createElement(EmptyState, {
                kind,
                title: `State ${kind}`,
                description: `Details ${kind}`
            }));
            if (kind === 'loading') {
                expect(html).toContain('dms-loading-state');
                expect(html).toContain('Details loading');
            } else {
                expect(html).toContain(`dms-empty-state--${kind}`);
                expect(html).toContain(`State ${kind}`);
            }
        }
    });
});
