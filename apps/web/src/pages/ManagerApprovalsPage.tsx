import React, { useEffect, useState } from 'react';
import { parseServerDate } from '../lib/serverDate';
import { useApi } from '../hooks/useApi';
import '../styles/InventoryPage.css';

interface Approval {
    id: number;
    action: string;
    entity_type: string;
    entity_id: string;
    requested_by: number;
    approved_by: number;
    reason: string | null;
    created_at: string;
    requested_by_name: string | null;
    approved_by_name: string | null;
}

const ManagerApprovalsPage: React.FC = () => {
    const api = useApi();
    const [approvals, setApprovals] = useState<Approval[]>([]);
    const [total, setTotal] = useState(0);
    const [loading, setLoading] = useState(true);
    const [actionFilter, setActionFilter] = useState('');
    const [page, setPage] = useState(0);
    const pageSize = 50;

    const load = async () => {
        setLoading(true);
        try {
            const params = new URLSearchParams({ limit: String(pageSize), offset: String(page * pageSize) });
            if (actionFilter) params.set('action', actionFilter);
            const data = await api<{ data: Approval[]; total: number }>(`/admin/manager-approvals?${params}`);
            setApprovals(data.data || []);
            setTotal(data.total || 0);
        } catch {
            setApprovals([]);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        load();
    }, [page, actionFilter]);

    const actionLabels: Record<string, string> = {
        'POS_DISCOUNT_APPROVE': 'موافقة خصم',
        'POS_SESSION_CLOSE_APPROVE': 'موافقة إغلاق جلسة',
        'POS_RETURN_APPROVE': 'موافقة إرجاع',
        'POS_ORDER_VOID_APPROVE': 'موافقة إلغاء طلب',
        'POS_REPRINT_APPROVE': 'موافقة إعادة طباعة',
        'POS_CASH_OUT_APPROVE': 'موافقة إخراج نقد',
        'POS_COUPON_APPROVAL': 'موافقة كوبون'
    };

    return (
        <div className="inventory-page">
            <div className="inventory-page__header">
                <h1>موافقات المديرين</h1>
                <span className="inventory-page__count">{total} سجل</span>
            </div>

            <div className="inventory-page__filters">
                <select value={actionFilter} onChange={(e) => { setActionFilter(e.target.value); setPage(0); }}>
                    <option value="">كل العمليات</option>
                    {Object.entries(actionLabels).map(([key, label]) => (
                        <option key={key} value={key}>{label}</option>
                    ))}
                </select>
            </div>

            {loading ? (
                <div className="inventory-page__loading">جاري التحميل...</div>
            ) : (
                <>
                    <table className="inventory-page__table">
                        <thead>
                            <tr>
                                <th>العملية</th>
                                <th>النوع</th>
                                <th>المرجع</th>
                                <th>طالب الموافقة</th>
                                <th>الموافق</th>
                                <th>السبب</th>
                                <th>التاريخ</th>
                            </tr>
                        </thead>
                        <tbody>
                            {approvals.length === 0 ? (
                                <tr><td colSpan={7} className="inventory-page__empty">لا توجد موافقات</td></tr>
                            ) : approvals.map((a) => (
                                <tr key={a.id}>
                                    <td>{actionLabels[a.action] || a.action}</td>
                                    <td>{a.entity_type}</td>
                                    <td>{a.entity_id}</td>
                                    <td>{a.requested_by_name || `#${a.requested_by}`}</td>
                                    <td>{a.approved_by_name || `#${a.approved_by}`}</td>
                                    <td>{a.reason || '-'}</td>
                                    <td>{parseServerDate(a.created_at).toLocaleString('ar-SA')}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>

                    <div className="inventory-page__pagination">
                        <button disabled={page === 0} onClick={() => setPage(p => p - 1)}>السابق</button>
                        <span>الصفحة {page + 1} / {Math.ceil(total / pageSize) || 1}</span>
                        <button disabled={(page + 1) * pageSize >= total} onClick={() => setPage(p => p + 1)}>التالي</button>
                    </div>
                </>
            )}
        </div>
    );
};

export default ManagerApprovalsPage;
