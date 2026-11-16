import React from 'react';
import { useTranslation } from 'react-i18next';
import { getCategoryAppearance } from './categoryAppearance';

type Category = {
    id: number;
    name: string;
    color?: string | null;
};

type ProductCategoryTabsProps = {
    categories: Category[];
    selectedCategoryId: number | null;
    onChange: (id: number | null) => void;
    isLoading?: boolean;
};

export const ProductCategoryTabs: React.FC<ProductCategoryTabsProps> = ({
    categories,
    selectedCategoryId,
    onChange,
    isLoading
}) => {
    const { t } = useTranslation();

    if (isLoading) {
        return null;
    }

    if (!categories || categories.length === 0) {
        return null;
    }

    return (
        <div className="pos-products__categories" data-tour="pos-categories" role="tablist" aria-label={t('pos.productCategories')}>
            <button
                type="button"
                role="tab"
                aria-selected={selectedCategoryId === null}
                className={`pos-products__cat-btn ${selectedCategoryId === null ? 'pos-products__cat-btn--active' : ''}`}
                onClick={() => onChange(null)}
            >
                <span>{t('pos.allProducts')}</span>
            </button>
            {categories.map(category => {
                const appearance = getCategoryAppearance(category.color);
                const categoryStyle = appearance
                    ? ({
                        '--pos-category-color': appearance.backgroundColor,
                        '--pos-category-text-color': appearance.textColor
                    } as React.CSSProperties)
                    : undefined;

                return (
                    <button
                        key={category.id}
                        type="button"
                        role="tab"
                        aria-selected={selectedCategoryId === category.id}
                        className={`pos-products__cat-btn ${appearance ? 'pos-products__cat-btn--colored' : ''} ${selectedCategoryId === category.id ? 'pos-products__cat-btn--active' : ''}`}
                        style={categoryStyle}
                        data-category-color={appearance?.backgroundColor}
                        onClick={() => onChange(category.id)}
                    >
                        <span>{category.name}</span>
                    </button>
                );
            })}
        </div>
    );
};
