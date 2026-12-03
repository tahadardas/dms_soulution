import React, { useState, useEffect, useRef } from 'react';
import { Input } from '@dms/ui';
import { useTranslation } from 'react-i18next';
import { usePOS } from '../../context/POSContext';
import { useApi } from '../../hooks/useApi';
import './CustomerSelector.css';
import type { SelectedPOSCustomer } from './posCustomerState';

type CustomerSuggestion = SelectedPOSCustomer;

export const CustomerSelector: React.FC = () => {
    const { t } = useTranslation();
    const { customerId, selectedCustomer, selectCustomer } = usePOS();
    const api = useApi();
    
    const [searchQuery, setSearchQuery] = useState(selectedCustomer?.name ?? '');
    const [suggestions, setSuggestions] = useState<CustomerSuggestion[]>([]);
    const [showSuggestions, setShowSuggestions] = useState(false);
    const [loading, setLoading] = useState(false);
    const [activeIndex, setActiveIndex] = useState(-1);
    
    const suggestionsRef = useRef<HTMLDivElement>(null);
    const selectionRequestRef = useRef(0);
    const selectControllerRef = useRef<AbortController | null>(null);
    const blurTimerRef = useRef<number | null>(null);

    useEffect(() => () => {
        selectControllerRef.current?.abort();
        if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
    }, []);

    // Load initial customer if customerId exists
    useEffect(() => {
        if (customerId && !selectedCustomer) {
            const requestNumber = ++selectionRequestRef.current;
            api<CustomerSuggestion>(`/customers/${customerId}`)
                .then(data => {
                    if (selectionRequestRef.current !== requestNumber) return;
                    selectCustomer(data);
                    setSearchQuery(data.name);
                })
                .catch(err => console.error('Failed to load customer', err));
        }
    }, [customerId, api, selectedCustomer, selectCustomer]);

    useEffect(() => {
        const normalizedQuery = searchQuery.trim();
        if (normalizedQuery.length >= 1 && (!selectedCustomer || searchQuery !== selectedCustomer.name)) {
            const controller = new AbortController();
            const timeoutId = setTimeout(async () => {
                setLoading(true);
                try {
                    const results = await api<{ items: CustomerSuggestion[] }>(
                        `/customers?search=${encodeURIComponent(normalizedQuery)}&pageSize=100`,
                        { signal: controller.signal }
                    );
                    if (controller.signal.aborted) return;
                    setSuggestions(results.items || []);
                    setActiveIndex((results.items || []).length > 0 ? 0 : -1);
                    setShowSuggestions(true);
                } catch (err: any) {
                    if (!controller.signal.aborted && err?.name !== 'AbortError') {
                        console.error('Failed to search customers', err);
                        setSuggestions([]);
                        setShowSuggestions(true);
                    }
                } finally {
                    if (!controller.signal.aborted) setLoading(false);
                }
            }, 220);
            return () => {
                controller.abort();
                clearTimeout(timeoutId);
            };
        } else {
            setSuggestions([]);
            setShowSuggestions(false);
            setActiveIndex(-1);
        }
    }, [searchQuery, api, selectedCustomer]);

    const handleSelectCustomer = async (customer: CustomerSuggestion) => {
        const requestNumber = ++selectionRequestRef.current;
        selectControllerRef.current?.abort();
        const controller = new AbortController();
        selectControllerRef.current = controller;
        setShowSuggestions(false);
        setLoading(true);
        try {
            const authoritative = await api<CustomerSuggestion>(`/customers/${customer.id}`, {
                signal: controller.signal
            });
            if (controller.signal.aborted || selectionRequestRef.current !== requestNumber) return;
            selectCustomer(authoritative);
            setSearchQuery(authoritative.name);
        } catch (err: any) {
            if (controller.signal.aborted || err?.name === 'AbortError' || selectionRequestRef.current !== requestNumber) return;
            selectCustomer(customer);
            setSearchQuery(customer.name);
        } finally {
            if (selectionRequestRef.current === requestNumber) setLoading(false);
        }
    };


    const handleClearCustomer = () => {
        selectionRequestRef.current += 1;
        selectControllerRef.current?.abort();
        selectCustomer(null);
        setSearchQuery('');
    };

    const handleInputBlur = () => {
        if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
        blurTimerRef.current = window.setTimeout(() => setShowSuggestions(false), 200);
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
                            selectionRequestRef.current += 1;
                            selectCustomer(null);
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
                            onClick={() => void handleSelectCustomer(customer)}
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
                    {selectedCustomer.phone && <span className="pos-customer-detail" dir="ltr">{selectedCustomer.phone}</span>}
                    {selectedCustomer.address && <span className="pos-customer-detail">{selectedCustomer.address}</span>}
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
