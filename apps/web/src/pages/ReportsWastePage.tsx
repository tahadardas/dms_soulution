import React, { useEffect, useState } from 'react';
import { Button, Input } from '@dms/ui';
import { useApi } from '../hooks/useApi';
import '../styles/InventoryPage.css';

type WasteSummary = {
    reason_code: string;
    count: number;
    quantity: number;
    total_cost: number;
};

const ReportsWastePage: React.FC = () => {
    const api = useApi();
    const [startDate, setStartDate] = useState('');
    const [endDate, setEndDate] = useState('');
    const [rows, setRows] = useState<WasteSummary[]>([]);
    const [totalCost, setTotalCost] = useState(0);

    const load = async () => {
        const params = new URLSearchParams();
        if (startDate) params.set('startDate', startDate);
        if (endDate) params.set('endDate', endDate);
        const data = await api<{ total: { total_cost: number }; byReason: WasteSummary[] }>(`/reports/waste${params.toString() ? `?${params}` : ''}`);
        setRows(data.byReason || []);
        setTotalCost(Number(data.total?.total_cost || 0));
    };

    useEffect(() => {
        load().catch(() => undefined);
    }, []);

    return (
        <div className="inventory-page" dir="rtl">
            <div className="inventory-page__header">
                <div>
                    <h1>تقرير الهدر</h1>
                    <p>تحليل تكلفة الهدر حسب السبب والفترة.</p>
                </div>
            </div>
            <div className="inventory-page__filters">
                <Input label="من تاريخ" type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} />
                <Input label="إلى تاريخ" type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} />
                <Button onClick={load}>تحديث التقرير</Button>
            </div>
            <div className="inventory-page__summary">
                <div className="inventory-page__summary-item">
                    <span className="inventory-page__summary-label">إجمالي تكلفة الهدر</span>
                    <span className="inventory-page__summary-value">{totalCost.toFixed(2)}</span>
                </div>
            </div>
            {rows.length === 0 ? (
                <div className="inventory-page__empty">لا توجد بيانات ضمن الفترة المحددة.</div>
            ) : rows.map(row => (
                <div key={row.reason_code} className="inventory-page__summary-item">
                    <span className="inventory-page__summary-label">{row.reason_code}</span>
                    <span className="inventory-page__summary-value">{Number(row.total_cost || 0).toFixed(2)}</span>
                    <span className="inventory-page__summary-hint">عدد العمليات: {row.count} - الكمية: {row.quantity}</span>
                </div>
            ))}
        </div>
    );
};

export default ReportsWastePage;
