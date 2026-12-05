import React, { useCallback, useEffect, useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, PageHeader, Input, Select, useToast } from '@dms/ui';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useApi } from '../hooks/useApi';
import { useFinancialSubmission } from '../hooks/useFinancialSubmission';
import { useTranslation } from 'react-i18next';
import { toLocalDateInputValue } from '../utils/format';
import { BackButton } from '../components/BackButton';
import { Supplier } from '../types/invoices';
import { Account } from '../types/accounting';
import { Branch } from '../types/inventory';

export const SupplierPaymentPage: React.FC = () => {
    const { id } = useParams<{ id: string }>();
    const [searchParams] = useSearchParams();
    const supplierIdFromQuery = searchParams.get('supplierId');
    const requestedReturnTo = searchParams.get('returnTo');
    const returnTo = requestedReturnTo?.startsWith('/') ? requestedReturnTo : '';
    const api = useApi();
    const navigate = useNavigate();
    const { t } = useTranslation();
    const { success, info, error: showError } = useToast();
    const submitFinancial = useFinancialSubmission();
    const [isSaving, setIsSaving] = useState(false);
    
    const [suppliers, setSuppliers] = useState<Supplier[]>([]);
    const [accounts, setAccounts] = useState<Account[]>([]);
    const [branches, setBranches] = useState<Branch[]>([]);

    const [formData, setFormData] = useState({
        supplier_id: id || supplierIdFromQuery || '',
        branch_id: '',
        account_id: '', // Source account (Cash/Bank)
        amount: 0,
        date: toLocalDateInputValue(),
        payment_method: 'CASH',
        reference_number: '',
        notes: ''
    });

    const loadData = useCallback(async () => {
        try {
            const [supData, accData, branchData] = await Promise.all([
                api<{ items: Supplier[] }>('/suppliers'),
                api<{ items: Account[] }>('/suppliers/payment-accounts'),
                api<{ items: Branch[] }>('/branches')
            ]);
            
            setSuppliers(supData.items);
            setAccounts(accData.items);
            setBranches(branchData.items);
            
            if (branchData.items.length > 0 && !formData.branch_id) {
                setFormData(prev => ({ ...prev, branch_id: String(branchData.items[0].id) }));
            }

            // Default account: try to find "Cash"
            if (accData.items.length > 0 && !formData.account_id) {
                const cashAcc = accData.items.find(a => a.code === '1010' || a.name.includes('Cash') || a.name.includes('صندوق'));
                if (cashAcc) {
                    setFormData(prev => ({ ...prev, account_id: String(cashAcc.id) }));
                }
            }
        } catch (err: any) {
            showError(err?.message || t('suppliers.payment.errors.load'));
        }
    }, [api, showError, t]);

    useEffect(() => {
        loadData();
    }, [loadData]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!formData.supplier_id || !formData.account_id || !formData.amount || !formData.branch_id) {
            showError(t('suppliers.payment.errors.required'));
            return;
        }

        setIsSaving(true);
        try {
            const outcome = await submitFinancial({
                operationType: 'SUPPLIER_PAYMENT',
                resourceId: formData.supplier_id,
                branchId: Number(formData.branch_id),
                payload: {
                    ...formData,
                    supplier_id: Number(formData.supplier_id),
                    branch_id: Number(formData.branch_id),
                    account_id: Number(formData.account_id),
                    amount: Number(formData.amount)
                }
            });
            if (outcome.status === 'PREVIOUS_CONFIRMED') info(outcome.message);
            else success(t('suppliers.payment.messages.recorded'));
            navigate(returnTo || `/suppliers/${formData.supplier_id}/statement`);
        } catch (err: any) {
            showError(err?.message || t('suppliers.payment.errors.save'));
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div className="supplier-payment-page">
            <PageHeader
                title={t('suppliers.actions.recordPayment')}
                backButton={<BackButton />}
            />

            <form onSubmit={handleSubmit} className="max-w-4xl">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <Card>
                        <CardHeader>
                            <CardTitle>{t('suppliers.payment.details')}</CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            <Select
                                label={t('suppliers.fields.name')}
                                value={formData.supplier_id}
                                onChange={(e) => setFormData({ ...formData, supplier_id: e.target.value })}
                                required
                                disabled={!!id}
                            >
                                <option value="">{t('common.select')}</option>
                                {suppliers.map(s => (
                                    <option key={s.id} value={s.id}>{s.name}</option>
                                ))}
                            </Select>

                            <Select
                                label={t('common.branch')}
                                value={formData.branch_id}
                                onChange={(e) => setFormData({ ...formData, branch_id: e.target.value })}
                                required
                            >
                                <option value="">{t('common.select')}</option>
                                {branches.map(b => (
                                    <option key={b.id} value={b.id}>{b.name}</option>
                                ))}
                            </Select>

                            <Input
                                label={t('common.date')}
                                type="date"
                                value={formData.date}
                                onChange={(e) => setFormData({ ...formData, date: e.target.value })}
                                required
                            />

                            <Input
                                label={t('suppliers.fields.amount')}
                                type="number"
                                step="0.01"
                                value={formData.amount}
                                onChange={(e) => setFormData({ ...formData, amount: Number(e.target.value) })}
                                required
                            />
                        </CardContent>
                    </Card>

                    <Card>
                        <CardHeader>
                            <CardTitle>{t('suppliers.payment.method')}</CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            <Select
                                label={t('suppliers.fields.sourceAccount')}
                                value={formData.account_id}
                                onChange={(e) => setFormData({ ...formData, account_id: e.target.value })}
                                required
                                hint={t('suppliers.hints.sourceAccount')}
                            >
                                <option value="">{t('common.select')}</option>
                                {accounts.map(a => (
                                    <option key={a.id} value={a.id}>{a.code} - {a.name}</option>
                                ))}
                            </Select>

                            <Select
                                label={t('suppliers.fields.paymentMethod')}
                                value={formData.payment_method}
                                onChange={(e) => {
                                    const paymentMethod = e.target.value;
                                    const preferredCode = paymentMethod === 'CASH' ? '1010' : '1020';
                                    const preferredAccount = accounts.find(account => account.code === preferredCode);
                                    setFormData({
                                        ...formData,
                                        payment_method: paymentMethod,
                                        account_id: preferredAccount ? String(preferredAccount.id) : formData.account_id
                                    });
                                }}
                            >
                                <option value="CASH">{t('suppliers.paymentMethods.cash')}</option>
                                <option value="BANK">{t('suppliers.paymentMethods.bank')}</option>
                                <option value="CHECK">{t('suppliers.paymentMethods.check')}</option>
                            </Select>

                            <Input
                                label={t('suppliers.fields.referenceNumber')}
                                value={formData.reference_number}
                                onChange={(e) => setFormData({ ...formData, reference_number: e.target.value })}
                                placeholder={t('suppliers.payment.referencePlaceholder')}
                            />

                            <Input
                                label={t('common.notes')}
                                value={formData.notes}
                                onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                            />
                        </CardContent>
                    </Card>
                </div>

                <div className="flex justify-end gap-3 mt-6">
                    <Button variant="ghost" onClick={() => navigate(returnTo || '/suppliers')} disabled={isSaving}>
                        {t('common.cancel')}
                    </Button>
                    <Button variant="primary" type="submit" isLoading={isSaving}>
                        {t('suppliers.actions.recordPayment')}
                    </Button>
                </div>
            </form>
        </div>
    );
};

export default SupplierPaymentPage;
