import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ProductCategoryTabs } from './ProductCategoryTabs';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key })
}));

describe('ProductCategoryTabs', () => {
    it('renders the saved category color as CSS variables on its POS tab', () => {
        const markup = renderToStaticMarkup(React.createElement(ProductCategoryTabs, {
            categories: [{ id: 7, name: 'الشاورما', color: '#dc2626' }],
            selectedCategoryId: 7,
            onChange: () => undefined
        }));

        expect(markup).toContain('data-category-color="#dc2626"');
        expect(markup).toContain('--pos-category-color:#dc2626');
        expect(markup).toContain('--pos-category-text-color:#ffffff');
        expect(markup).toContain('pos-products__cat-btn--colored');
    });
});
