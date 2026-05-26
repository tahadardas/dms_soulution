import React from 'react';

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
    if (isLoading) {
        return null;
    }

    if (!categories || categories.length === 0) {
        return null;
    }

    return (
        <div className="pos-products__categories">
            {categories.map(category => (
                <button
                    key={category.id}
                    className={`pos-products__cat-btn ${selectedCategoryId === category.id ? 'pos-products__cat-btn--active' : ''}`}
                    onClick={() => onChange(category.id)}
                >
                    <span>{category.name}</span>
                </button>
            ))}
        </div>
    );
};
