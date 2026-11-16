import React from 'react';
import { useTranslation } from 'react-i18next';
import { POSLayoutWidgetType } from '@dms/shared';

interface PaletteItem {
    type: POSLayoutWidgetType;
    labelKey: string;
    icon: string;
}

const PALETTE_ITEMS: PaletteItem[] = [
    { type: 'POS_STATUS_BAR', labelKey: 'posLayout.widgets.statusBar', icon: '●' },
    { type: 'QUICK_ACTIONS', labelKey: 'posLayout.widgets.quickActions', icon: '⚡' },
    { type: 'DELIVERY_PANEL', labelKey: 'posLayout.widgets.deliveryPanel', icon: '🚚' },
    { type: 'CUSTOMER_SELECTOR', labelKey: 'posLayout.widgets.customerSelector', icon: '👤' },
    { type: 'SESSION_SUMMARY', labelKey: 'posLayout.widgets.sessionSummary', icon: '📊' }
];

interface POSWidgetPaletteProps {
    onAddWidget: (type: POSLayoutWidgetType) => void;
    existingTypes: POSLayoutWidgetType[];
}

export const POSWidgetPalette: React.FC<POSWidgetPaletteProps> = ({ onAddWidget, existingTypes }) => {
    const { t } = useTranslation();

    const availableItems = PALETTE_ITEMS.filter(item => !existingTypes.includes(item.type));

    return (
        <div className="pos-layout-editor__palette">
            <div className="pos-layout-palette__title">
                {t('posLayout.paletteTitle', 'Available Widgets')}
            </div>
            <div className="pos-layout-palette__list">
                {availableItems.length === 0 && (
                    <div style={{ fontSize: 12, color: 'var(--pos-text-secondary)', padding: 8 }}>
                        {t('posLayout.noAvailableWidgets', 'No available widgets')}
                    </div>
                )}
                {availableItems.map(item => (
                    <div
                        key={item.type}
                        className="pos-layout-palette__item"
                        onClick={() => onAddWidget(item.type)}
                        draggable
                        onDragStart={(e) => {
                            e.dataTransfer.setData('text/plain', item.type);
                        }}
                    >
                        <span className="pos-layout-palette__item-icon">{item.icon}</span>
                        <span>{t(item.labelKey, item.type)}</span>
                    </div>
                ))}
            </div>
        </div>
    );
};
