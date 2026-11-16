import React, { useState, useEffect, useRef } from 'react';
import { Input } from '@dms/ui';
import { useTranslation } from 'react-i18next';
import { usePOS } from '../../context/POSContext';
import { useApi } from '../../hooks/useApi';
import './CustomerSelector.css';

interface CustomerSuggestion {
    id: number;
    name: string;
    phone?: string | null;
    address?: string | null;
    receivable_account_id?: number | null;
}

export const CustomerSelector: React.FC = () => {
    const { t } = useTranslation();
    const { customerId, setCustomerId, orderType, setDeliveryInfo, deliveryInfo } = usePOS();
    const api = useApi();
    
    const [searchQuery, setSearchQuery] = useState('');
    const [selectedCustomer, setSelectedCustomer] = useState<CustomerSuggestion | null>(null);
    const [suggestions, setSuggestions] = useState<CustomerSuggestion[]>([]);
    const [showSuggestions, setShowSuggestions] = useState(false);
    const [loading, setLoading] = useState(false);
    const [activeIndex, setActiveIndex] = useState(-1);
    
    const suggestionsRef = useRef<HTMLDivElement>(null);

    // Load initial customer if customerId exists
    useEffect(() => {
        if (customerId && !selectedCustomer) {
            api<CustomerSuggestion>(`/customers/${customerId}`)
                .then(data => {
                    setSelectedCustomer(data);
                    setSearchQuery(data.name);
                })
                .catch(err => console.error('Failed to load customer', err));
        } else if (!customerId) {
            setSelectedCustomer(null);
            setSearchQuery('');
        }
    }, [customerId, api, selectedCustomer]);

    useEffect(() => {
        const normalizedQuery = searchQuery.trim();
        if (normalizedQuery.length >= 1 && (!selectedCustomer || searchQuery !== selectedCustomer.name)) {
            let cancelled = false;
            const timeoutId = setTimeout(async () => {
                setLoading(true);
                try {
                    const results = await api<{ items: CustomerSuggestion[] }>(`/customers?search=${encodeURIComponent(normalizedQuery)}&pageSize=100`);
                    if (cancelled) return;
                    setSuggestions(results.items || []);
                    setActiveIndex((results.items || []).length > 0 ? 0 : -1);
                    setShowSuggestions(true);
                } catch (err) {
                    if (!cancelled) {
                        console.error('Failed to search customers', err);
                        setSuggestions([]);
                        setShowSuggestions(true);
                    }
                } finally {
                    if (!cancelled) setLoading(false);
                }
            }, 220);
            return () => {
                cancelled = true;
                clearTimeout(timeoutId);
            };
        } else {
            setSuggestions([]);
            setShowSuggestions(false);
            setActiveIndex(-1);
        }
    }, [searchQuery, api, selectedCustomer]);

    const handleSelectCustomer = (customer: CustomerSuggestion) => {
        setCustomerId(customer.id);
        setSelectedCustomer(customer);
        setSearchQuery(customer.name);
        setShowSuggestions(false);
        if (orderType === 'DELIVERY') {
            setDeliveryInfo({
                customerName: customer.name,
                customerPhone: customer.phone || deliveryInfo.customerPhone || '',
                address: customer.address || deliveryInfo.address || ''
            });
        }
    };


    const handleClearCustomer = () => {
        setCustomerId(null);
        setSelectedCustomer(null);
        setSearchQuery('');
    };

    const handleInputBlur = () => {
        // Small delay to allow clicking a suggestion
        setTimeout(() => setShowSuggestions(false), 200);
    };

    const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'ArrowDown' && suggestions.length > 0) {
            event.preventDefault();
            setShowSuggestions(true);
            setActiveIndex(index => Math.min(index + 1, suggestions.length - 1));
        } else if (event.key === 'ArrowUp' && suggestions.length > 0) {
            event.preventDefault();
            setActiveIndex(index => Math.max(index - 1, 0));
        } else if (event.key === 'Enter' && showSuggestions && activeIndex >= 0) {
            event.preventDefault();
            handleSelectCustomer(suggestions[activeIndex]);
        } else if (event.key === 'Escape') {
            setShowSuggestions(false);
        }
    };

    return (
        <div className="pos-customer-selector">
            <div className="pos-customer-selector__input-wrapper">
                <Input
                    label={t('pos.customerSelection', 'Select Customer')}
                    placeholder={t('pos.customerSearchPlaceholder', 'Search by name or phone...')}
                    value={searchQuery}
                    onChange={(e) => {
                        setSearchQuery(e.target.value);
                        if (selectedCustomer && e.target.value !== selectedCustomer.name) {
                            setSelectedCustomer(null);
                            setCustomerId(null);
                        }
                    }}
                    onKeyDown={handleKeyDown}
                    onBlur={handleInputBlur}
                    onFocus={() => searchQuery.trim().length >= 1 && setShowSuggestions(true)}
                    role="combobox"
                    aria-expanded={showSuggestions}
                    aria-controls="pos-customer-suggestions"
                    autoComplete="off"
                />
                {selectedCustomer && (
                    <button className="pos-customer-selector__clear" onClick={handleClearCustomer} title={t('common.clear', 'Clear')}>
                        ✕
                    </button>
                )}
                {loading && <div className="pos-customer-selector__spinner" />}
            </div>

            {showSuggestions && (
                <div className="pos-customer-selector__suggestions" ref={suggestionsRef} id="pos-customer-suggestions" role="listbox">
                    <div className="pos-customer-selector__result-count">
                        {loading
                            ? t('common.loading', 'جاري البحث...')
                            : t('pos.customerMatches', '{{count}} زبون مطابق', { count: suggestions.length })}
                    </div>
                    {suggestions.map((customer) => (
                        <div 
                            key={customer.id} 
                            className={`pos-customer-selector__suggestion-item ${suggestions[activeIndex]?.id === customer.id ? 'is-active' : ''}`}
                            role="option"
                            aria-selected={suggestions[activeIndex]?.id === customer.id}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => handleSelectCustomer(customer)}
                        >
                            <div className="pos-customer-suggestion-name">{customer.name}</div>
                            {customer.phone && <div className="pos-customer-suggestion-phone">{customer.phone}</div>}
                            {customer.address && <div className="pos-customer-suggestion-address">{customer.address}</div>}
                        </div>
                    ))}
                    {!loading && suggestions.length === 0 && (
                        <div className="pos-customer-selector__empty">
                            {t('pos.noMatchingCustomers', 'لا يوجد زبون مطابق لهذا الاسم أو الرقم')}
                        </div>
                    )}
                </div>
            )}
            
            {selectedCustomer && (
                <div className="pos-customer-selected-info">
                    <span className="pos-customer-tag">
                        👤 {selectedCustomer.name}
                    </span>
                    {selectedCustomer.receivable_account_id && (
                        <span className="pos-customer-account-tag" title={t('customers.accountLinked', 'Account Linked')}>
                            ✅ {t('customers.accountLinked', 'Account Linked')}
                        </span>
                    )}
                </div>
            )}
        </div>
    );
};
