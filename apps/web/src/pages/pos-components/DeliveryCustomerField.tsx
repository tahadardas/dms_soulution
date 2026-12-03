import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Button, Input, Modal } from '@dms/ui';
import { useTranslation } from 'react-i18next';
import { usePOS } from '../../context/POSContext';
import { useApi } from '../../hooks/useApi';
import type { SelectedPOSCustomer } from './posCustomerState';

interface CustomerDraft {
    name: string;
    phone: string;
    address: string;
}

type SearchResult =
    | { query: string; customers: SelectedPOSCustomer[] }
    | { query: string; error: string };

export function DeliveryCustomerField() {
    const { t } = useTranslation();
    const api = useApi();
    const { deliveryInfo, selectedCustomer, selectCustomer, setDeliveryInfo } = usePOS();
    const [search, setSearch] = useState<SearchResult>();
    const [showResults, setShowResults] = useState(false);
    const [draft, setDraft] = useState<CustomerDraft | null>(null);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState('');
    const saveRequest = useRef<AbortController | null>(null);
    useEffect(() => () => saveRequest.current?.abort(), []);
    const formId = useId();
    const name = deliveryInfo.customerName ?? '';
    const query = showResults && !draft && !selectedCustomer ? name.trim() : '';
    const result = query && search?.query === query ? search : undefined;

    useEffect(() => {
        if (!query) {
            setSearch(undefined);
            return;
        }
        setSearch(undefined);
        const controller = new AbortController();
        const timer = setTimeout(async () => {
            try {
                const response = await api<{ items: SelectedPOSCustomer[] }>(
                    `/customers?search=${encodeURIComponent(query)}&pageSize=100&activeOnly=true`,
                    { signal: controller.signal }
                );
                if (!controller.signal.aborted) {
                    setSearch({ query, customers: response.items });
                }
            } catch (error: any) {
                if (!controller.signal.aborted && error?.name !== 'AbortError') {
                    setSearch({ query, error: error instanceof Error ? error.message : t('pos.delivery.customerLookupFailed') });
                }
            }
        }, 220);
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [api, query, t]);

    function chooseCustomer(customer: SelectedPOSCustomer) {
        selectCustomer(customer);
        setShowResults(false);
    }

    async function saveCustomer(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!draft || saveRequest.current) return;
        const payload = { name: draft.name.trim(), phone: draft.phone.trim(), address: draft.address.trim() };
        if (!payload.name || !/\p{Nd}/u.test(payload.phone) || !payload.address) {
            setSaveError(t('pos.delivery.newCustomerRequired'));
            return;
        }
        const request = new AbortController();
        saveRequest.current = request;
        setSaving(true);
        setSaveError('');
        try {
            const customer = await api<SelectedPOSCustomer>('/pos/customers', {
                method: 'POST',
                signal: request.signal,
                body: JSON.stringify(payload)
            });
            if (request.signal.aborted) return;
            chooseCustomer(customer);
            setDraft(null);
        } catch (error) {
            if (!request.signal.aborted) {
                setSaveError(error instanceof Error ? error.message : t('pos.delivery.newCustomerFailed'));
            }
        } finally {
            saveRequest.current = null;
            if (!request.signal.aborted) setSaving(false);
        }
    }

    return (
        <div className="delivery-customer">
            <Input
                label={t('pos.delivery.customerName')}
                placeholder={t('pos.customerSearchPlaceholder')}
                value={name}
                autoComplete="off"
                maxLength={200}
                onFocus={() => setShowResults(true)}
                onChange={event => {
                    const customerName = event.target.value;
                    if (selectedCustomer) {
                        selectCustomer(null);
                        setDeliveryInfo({ customerName, customerPhone: '', address: '' });
                    } else {
                        setDeliveryInfo({ customerName });
                    }
                    setShowResults(true);
                }}
                onKeyDown={event => {
                    if (event.key === 'Escape') setShowResults(false);
                }}
            />
            {query && (
                <div className="delivery-customer__results">
                    {!result && <small role="status">{t('common.loading')}</small>}
                    {result && 'error' in result && <small role="alert">{result.error}</small>}
                    {result && 'customers' in result && (
                        <>
                            {result.customers.length === 0 && <small role="status">{t('pos.noMatchingCustomers')}</small>}
                            {result.customers.map(customer => (
                                <button key={customer.id} type="button" className="delivery-customer__match" onClick={() => chooseCustomer(customer)}>
                                    <strong>{customer.name}</strong>
                                    {customer.phone && <bdi dir="ltr">{customer.phone}</bdi>}
                                    {customer.address && <span>{customer.address}</span>}
                                </button>
                            ))}
                            <Button type="button" size="sm" variant="secondary" onClick={() => {
                                setSaveError('');
                                setDraft({ name: name.trim(), phone: deliveryInfo.customerPhone ?? '', address: deliveryInfo.address ?? '' });
                            }}>
                                {t('pos.delivery.addCustomer')}
                            </Button>
                        </>
                    )}
                </div>
            )}

            <Modal
                isOpen={draft !== null}
                critical
                onClose={() => setDraft(null)}
                preventClose={saving}
                title={t('pos.delivery.addCustomer')}
                footer={
                    <>
                        <Button type="button" variant="secondary" disabled={saving} onClick={() => setDraft(null)}>{t('common.cancel')}</Button>
                        <Button type="submit" form={formId} isLoading={saving}>{t('common.save')}</Button>
                    </>
                }
            >
                {draft && (
                    <form id={formId} className="delivery-customer__form" onSubmit={saveCustomer}>
                        <Input required maxLength={200} label={t('pos.delivery.customerName')} value={draft.name} disabled={saving}
                            onChange={event => setDraft({ ...draft, name: event.target.value })} />
                        <Input required maxLength={40} type="tel" dir="ltr" label={t('pos.delivery.customerPhone')} value={draft.phone} disabled={saving}
                            onChange={event => setDraft({ ...draft, phone: event.target.value })} />
                        <Input required maxLength={500} label={t('pos.delivery.address')} value={draft.address} disabled={saving}
                            onChange={event => setDraft({ ...draft, address: event.target.value })} />
                        {saveError && <p className="pos-operation-error" role="alert">{saveError}</p>}
                    </form>
                )}
            </Modal>
        </div>
    );
}
