import React from 'react';
import { Input } from '@dms/ui';
import { useTranslation } from 'react-i18next';
import { usePOS } from '../../context/POSContext';
import { CourierSelector } from './CourierSelector';
import './DeliveryPanel.css';

export const DeliveryPanel: React.FC = () => {
    const { t } = useTranslation();
    const { deliveryInfo, setDeliveryInfo } = usePOS();

    return (
        <div className="delivery-panel">
            <h3 className="delivery-panel__title">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="1" y="3" width="15" height="13"></rect>
                    <polygon points="16 8 20 8 23 11 23 16 16 16 16 8"></polygon>
                    <circle cx="5.5" cy="18.5" r="2.5"></circle>
                    <circle cx="18.5" cy="18.5" r="2.5"></circle>
                </svg>
                {t('pos.delivery.title', 'تفاصيل التوصيل والزبون')}
            </h3>

            <div className="delivery-panel__grid">
                <Input
                    label={t('pos.delivery.customerName', 'اسم الزبون')}
                    placeholder={t('pos.delivery.customerNamePlaceholder', 'أدخل اسم الزبون')}
                    value={deliveryInfo.customerName || ''}
                    onChange={(e) => setDeliveryInfo({ customerName: e.target.value })}
                />
                <Input
                    label={t('pos.delivery.customerPhone', 'رقم الهاتف')}
                    placeholder="09xxxxxxxx"
                    value={deliveryInfo.customerPhone || ''}
                    onChange={(e) => setDeliveryInfo({ customerPhone: e.target.value })}
                    dir="ltr"
                />
            </div>

            <div className="delivery-panel__grid">
                <Input
                    label={t('pos.delivery.address', 'عنوان التوصيل')}
                    placeholder={t('pos.delivery.addressPlaceholder', 'أدخل عنوان التوصيل بالتفصيل')}
                    value={deliveryInfo.address || ''}
                    onChange={(e) => setDeliveryInfo({ address: e.target.value })}
                />
                <Input
                    label={t('pos.delivery.notes', 'ملاحظات التوصيل')}
                    placeholder={t('pos.delivery.notesPlaceholder', 'ملاحظات خاصة بالتوصيل')}
                    value={deliveryInfo.notes || ''}
                    onChange={(e) => setDeliveryInfo({ notes: e.target.value })}
                />
            </div>

            <div className="delivery-panel__section">
                <CourierSelector />
            </div>
        </div>
    );
};
