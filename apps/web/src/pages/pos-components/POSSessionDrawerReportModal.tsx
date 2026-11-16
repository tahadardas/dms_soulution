import React, { useEffect, useState, useCallback } from 'react';
import { Button, Modal, LoadingState } from '@dms/ui';
import { useApi } from '../../hooks/useApi';
import { useCurrencyFormatter } from '../../hooks/useCurrencyFormatter';
import './POSSessionDrawerReportModal.css';

interface POSSessionDrawerReportModalProps {
    isOpen: boolean;
    onClose: () => void;
    sessionId: string | null;
}

export const POSSessionDrawerReportModal: React.FC<POSSessionDrawerReportModalProps> = ({
    isOpen,
    onClose,
    sessionId
}) => {
    const api = useApi();
    const { formatCurrency } = useCurrencyFormatter();

    const [stats, setStats] = useState<any>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    const loadStats = useCallback(async (id: string) => {
        setLoading(true);
        setError('');
        try {
            const data = await api<any>(`/pos/sessions/${encodeURIComponent(id)}/stats`);
            setStats(data);
        } catch (err: any) {
            setError(err.message || 'فشل تحميل بيانات الصندوق للجلسة.');
        } finally {
            setLoading(false);
        }
    }, [api]);

    useEffect(() => {
        if (isOpen && sessionId) {
            loadStats(sessionId);
        } else {
            setStats(null);
        }
    }, [isOpen, sessionId, loadStats]);

    const handlePrint = () => {
        window.print();
    };

    if (!isOpen) return null;

    const sInfo = stats?.sessionInfo || {};
    const isOpenSession = sInfo.status === 'OPEN' || !sInfo.end_time;
    const openingCash = Number(stats?.openingCash || 0);
    const cashSales = Number(stats?.cashPayments || 0);
    const cashIn = Number(stats?.cashIn || 0);
    const cashOut = Number(stats?.cashOut || 0);
    const cashReturns = Number(stats?.totalReturns || 0);
    const expectedCash = Number(stats?.expectedCash || 0);
    const actualCash = stats?.actualCash != null ? Number(stats.actualCash) : null;
    const cashDifference = stats?.cashDifference != null ? Number(stats.cashDifference) : null;

    const cardSales = Number(stats?.cardPayments || 0);
    const transferSales = Number(stats?.transferPayments || 0);
    const creditSales = Number(stats?.creditPayments || 0);

    const totalSales = Number(stats?.totalSales || 0);
    const netSales = Number(stats?.netAmount || 0);
    const discounts = Number(stats?.totalDiscounts || 0);
    const salesCount = Number(stats?.salesCount || 0);
    const avgOrderValue = salesCount > 0 ? totalSales / salesCount : 0;
    const cogs = Number(stats?.cogs || 0);
    const grossMargin = Number(stats?.grossMargin || 0);

    const movements: Array<any> = stats?.cashMovements || [];

    return (
        <Modal
            isOpen={isOpen}
            onClose={onClose}
            title="📊 تقرير الصندوق والوردية الكامل (Z-Report / X-Report)"
            subtitle="جرد النقدية وحركات الدرج والمبيعات التفصيلية للجلسة"
            size="lg"
            footer={(
                <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%' }}>
                    <Button type="button" variant="primary" onClick={handlePrint}>
                        🖨️ طباعة تقرير الصندوق
                    </Button>
                    <Button type="button" variant="secondary" onClick={onClose}>
                        إغلاق
                    </Button>
                </div>
            )}
        >
            {loading && <LoadingState message="جاري جرد وحساب بيانات الصندوق..." />}

            {error && <div className="pos-operation-error" role="alert">{error}</div>}

            {!loading && stats && (
                <div className="pos-drawer-report pos-drawer-report-printable">
                    {/* Header Block */}
                    <div className="pos-drawer-report__header">
                        <div className="pos-drawer-report__title-block">
                            <h2>تقرير الصندوق والوردية</h2>
                            <p>نظام إدارة المبيعات ونقاط البيع - DMS SOULUTION</p>
                        </div>
                        <div>
                            <span className={`pos-drawer-report__badge ${
                                isOpenSession ? 'pos-drawer-report__badge--open' : 'pos-drawer-report__badge--closed'
                            }`}>
                                {isOpenSession ? '🟢 وردية جارية (X-Report)' : '🔒 وردية مغلقة (Z-Report)'}
                            </span>
                        </div>
                    </div>

                    {/* Meta Grid */}
                    <div className="pos-drawer-report__meta-grid">
                        <div className="pos-drawer-report__meta-item">
                            <span className="pos-drawer-report__meta-label">رقم الجلسة:</span>
                            <span className="pos-drawer-report__meta-val">{sInfo.id ? String(sInfo.id).slice(0, 8) : sessionId}</span>
                        </div>
                        <div className="pos-drawer-report__meta-item">
                            <span className="pos-drawer-report__meta-label">الكاشير / المستخدم:</span>
                            <span className="pos-drawer-report__meta-val">{sInfo.user_name || 'كاشير'}</span>
                        </div>
                        <div className="pos-drawer-report__meta-item">
                            <span className="pos-drawer-report__meta-label">المحطة / الجهاز:</span>
                            <span className="pos-drawer-report__meta-val">{sInfo.station_id || 'المحطة الرئيسية'}</span>
                        </div>
                        <div className="pos-drawer-report__meta-item">
                            <span className="pos-drawer-report__meta-label">الفرع:</span>
                            <span className="pos-drawer-report__meta-val">{sInfo.branch_name || 'الفرع الرئيسي'}</span>
                        </div>
                        <div className="pos-drawer-report__meta-item">
                            <span className="pos-drawer-report__meta-label">وقت البدء:</span>
                            <span className="pos-drawer-report__meta-val">{sInfo.start_time || '-'}</span>
                        </div>
                        <div className="pos-drawer-report__meta-item">
                            <span className="pos-drawer-report__meta-label">وقت الإغلاق:</span>
                            <span className="pos-drawer-report__meta-val">{sInfo.end_time || (isOpenSession ? 'مستمرة حتى الآن' : '-')}</span>
                        </div>
                    </div>

                    {/* Core Cash Drawer Reconciliation Box */}
                    <div className="pos-drawer-report__cash-card">
                        <div className="pos-drawer-report__cash-title">
                            💵 جرد ومطابقة النقدية في الصندوق (Cash Drawer Reconciliation)
                        </div>
                        <div className="pos-drawer-report__reconciliation-list">
                            <div className="pos-drawer-report__recon-row">
                                <span><span className="pos-drawer-report__op">+</span> رصيد بداية الجلسة (الافتتاح):</span>
                                <strong>{formatCurrency(openingCash)}</strong>
                            </div>
                            <div className="pos-drawer-report__recon-row pos-drawer-report__recon-row--highlight">
                                <span><span className="pos-drawer-report__op">+</span> المبيعات النقدية المباشرة (كاش):</span>
                                <strong>{formatCurrency(cashSales)}</strong>
                            </div>
                            <div className="pos-drawer-report__recon-row">
                                <span><span className="pos-drawer-report__op">+</span> إيداعات الصندوق (Cash In):</span>
                                <strong>{formatCurrency(cashIn)}</strong>
                            </div>
                            <div className="pos-drawer-report__recon-row">
                                <span><span className="pos-drawer-report__op">-</span> مسحوبات ومصاريف الصندوق (Cash Out):</span>
                                <strong style={{ color: '#b91c1c' }}>{formatCurrency(cashOut)}</strong>
                            </div>
                            <div className="pos-drawer-report__recon-row">
                                <span><span className="pos-drawer-report__op">-</span> المرتجعات النقدية المدفوعة:</span>
                                <strong style={{ color: '#b91c1c' }}>{formatCurrency(cashReturns)}</strong>
                            </div>

                            {/* Expected Cash in Drawer */}
                            <div className="pos-drawer-report__recon-row pos-drawer-report__recon-row--total">
                                <span>🏦 إجمالي النقد المتوقع في الدرج:</span>
                                <span>{formatCurrency(expectedCash)}</span>
                            </div>

                            {actualCash != null && (
                                <div className="pos-drawer-report__recon-row" style={{ background: '#fef3c7', fontWeight: 700 }}>
                                    <span>💰 النقد الفعلي المعدود عند الإغلاق:</span>
                                    <span>{formatCurrency(actualCash)}</span>
                                </div>
                            )}

                            {cashDifference != null && (
                                <div className={`pos-drawer-report__recon-row ${
                                    Math.abs(cashDifference) > 0.001
                                        ? 'pos-drawer-report__recon-row--diff-danger'
                                        : 'pos-drawer-report__recon-row--diff-success'
                                }`}>
                                    <span>
                                        ⚖️ الفارق في الصندوق: {cashDifference < -0.001 ? '(عجز نقص)' : cashDifference > 0.001 ? '(زيادة فضل)' : '(مطابق تماماً)'}
                                    </span>
                                    <span>{formatCurrency(cashDifference)}</span>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Secondary Grids: Non-Cash Payments & KPIs */}
                    <div className="pos-drawer-report__grid-2">
                        {/* Non-Cash Payments */}
                        <div className="pos-drawer-report__sub-card">
                            <div className="pos-drawer-report__section-title">💳 وسائل الدفع الإلكترونية والآجلة</div>
                            <div className="pos-drawer-report__sub-list">
                                <div className="pos-drawer-report__sub-item">
                                    <span>شبكة / بطاقات بنكية:</span>
                                    <strong>{formatCurrency(cardSales)}</strong>
                                </div>
                                <div className="pos-drawer-report__sub-item">
                                    <span>حوالات ومصارف:</span>
                                    <strong>{formatCurrency(transferSales)}</strong>
                                </div>
                                <div className="pos-drawer-report__sub-item">
                                    <span>آجل / ذمم عملاء:</span>
                                    <strong>{formatCurrency(creditSales)}</strong>
                                </div>
                                <div className="pos-drawer-report__sub-item" style={{ fontWeight: 700, paddingTop: '0.35rem' }}>
                                    <span>إجمالي المدفوعات غير النقدية:</span>
                                    <strong>{formatCurrency(cardSales + transferSales + creditSales)}</strong>
                                </div>
                            </div>
                        </div>

                        {/* Performance & Order KPIs */}
                        <div className="pos-drawer-report__sub-card">
                            <div className="pos-drawer-report__section-title">📈 أداء المبيعات والطلبات</div>
                            <div className="pos-drawer-report__sub-list">
                                <div className="pos-drawer-report__sub-item">
                                    <span>إجمالي المبيعات الإجمالية:</span>
                                    <strong>{formatCurrency(totalSales)}</strong>
                                </div>
                                <div className="pos-drawer-report__sub-item">
                                    <span>إجمالي الخصومات والتسويات:</span>
                                    <strong style={{ color: '#b91c1c' }}>{formatCurrency(discounts)}</strong>
                                </div>
                                <div className="pos-drawer-report__sub-item">
                                    <span>صافي المبيعات:</span>
                                    <strong style={{ color: '#0369a1' }}>{formatCurrency(netSales)}</strong>
                                </div>
                                <div className="pos-drawer-report__sub-item">
                                    <span>عدد الطلبات / الفواتير:</span>
                                    <strong>{salesCount} طلب</strong>
                                </div>
                                <div className="pos-drawer-report__sub-item">
                                    <span>متوسط قيمة الطلب:</span>
                                    <strong>{formatCurrency(avgOrderValue)}</strong>
                                </div>
                                {cogs > 0 && (
                                    <div className="pos-drawer-report__sub-item">
                                        <span>هامش الربح الإجمالي:</span>
                                        <strong style={{ color: '#16a34a' }}>{formatCurrency(grossMargin)}</strong>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Cash In / Out Log if available */}
                    {movements.length > 0 && (
                        <div>
                            <div className="pos-drawer-report__section-title">📋 سجل حركات الإيداع والسحب النقدي</div>
                            <div className="pos-drawer-report__table-wrap">
                                <table className="pos-drawer-report__table">
                                    <thead>
                                        <tr>
                                            <th>النوع</th>
                                            <th>المبلغ</th>
                                            <th>السبب / البيان</th>
                                            <th>الوقت</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {movements.map((m, idx) => (
                                            <tr key={idx}>
                                                <td>
                                                    <span style={{
                                                        color: m.type === 'CASH_IN' ? '#15803d' : '#b91c1c',
                                                        fontWeight: 700
                                                    }}>
                                                        {m.type === 'CASH_IN' ? '📥 إيداع نقدي' : '📤 سحب نقدي'}
                                                    </span>
                                                </td>
                                                <td><strong>{formatCurrency(Number(m.amount || 0))}</strong></td>
                                                <td>{m.reason || '-'}</td>
                                                <td>{m.created_at || '-'}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}
                </div>
            )}
        </Modal>
    );
};

export default POSSessionDrawerReportModal;
