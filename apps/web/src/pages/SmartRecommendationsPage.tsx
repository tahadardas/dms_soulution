import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { parseServerDate } from '../lib/serverDate';
import type { SmartRecommendation, SmartRecommendationsResponse } from '@dms/shared';
import { Button, Card, CardContent, Modal, PageHeader, StatusBadge, useToast } from '@dms/ui';
import { BackButton } from '../components/BackButton';
import { useApi } from '../hooks/useApi';
import '../styles/SmartRecommendationsPage.css';

type ReviewAction = 'apply' | 'dismiss';

const typeLabels: Record<SmartRecommendation['type'], string> = {
    ANOMALY: 'تغير غير معتاد',
    CLASSIFICATION: 'تصنيف مقترح',
    FORECAST: 'توقع'
};

const sourceLabels: Record<string, string> = {
    product: 'منتج',
    account: 'حساب'
};

const displayValue = (value: unknown) => {
    if (value === null || value === undefined || value === '') return 'غير متوفر';
    if (typeof value === 'number') return value.toLocaleString('en-US', { maximumFractionDigits: 3 });
    return String(value);
};

const SmartRecommendationsPage: React.FC = () => {
    const api = useApi();
    const toast = useToast();
    const [items, setItems] = useState<SmartRecommendation[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [details, setDetails] = useState<SmartRecommendation | null>(null);
    const [review, setReview] = useState<{ item: SmartRecommendation; action: ReviewAction } | null>(null);
    const [busyId, setBusyId] = useState<string | null>(null);

    const load = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const response = await api<SmartRecommendationsResponse>('/insights/pending');
            setItems(response.items || []);
        } catch (err: any) {
            setError(err?.message || 'تعذر تحميل الاقتراحات الذكية.');
        } finally {
            setLoading(false);
        }
    }, [api]);

    useEffect(() => {
        void load();
    }, [load]);

    const summary = useMemo(() => ({
        total: items.length,
        cost: items.filter(item => item.type === 'ANOMALY').length,
        classification: items.filter(item => item.type === 'CLASSIFICATION').length
    }), [items]);

    const confirmReview = async () => {
        if (!review || busyId) return;
        setBusyId(review.item.id);
        try {
            await api(`/insights/${review.item.id}/${review.action}`, { method: 'POST', body: JSON.stringify({}) });
            toast.success(review.action === 'apply' ? 'تم اعتماد الاقتراح وتسجيل التغيير.' : 'تم رفض الاقتراح مع الاحتفاظ بسجل المراجعة.');
            setReview(null);
            setDetails(null);
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'تعذر إتمام مراجعة الاقتراح.');
        } finally {
            setBusyId(null);
        }
    };

    return (
        <div className="smart-recommendations-page" dir="rtl">
            <PageHeader
                title="الاقتراحات الذكية"
                subtitle="اقتراحات آلية للمراجعة البشرية؛ لا يُطبق أي تغيير مالي دون اعتماد صريح"
                backButton={<BackButton />}
                actions={<Button variant="secondary" onClick={() => void load()} isLoading={loading}>تحديث</Button>}
            />

            <div className="smart-recommendations-page__notice">
                هذه نتائج قواعد مساعدة وليست حقائق مؤكدة. راجع القيمة الحالية والأثر المتوقع قبل الاعتماد.
            </div>

            <div className="smart-recommendations-page__summary">
                <div><span>بانتظار المراجعة</span><strong>{summary.total}</strong></div>
                <div><span>تغيرات تكلفة</span><strong>{summary.cost}</strong></div>
                <div><span>تصنيف حسابات</span><strong>{summary.classification}</strong></div>
            </div>

            {error && <div className="smart-recommendations-page__error">{error}</div>}
            {loading ? (
                <div className="smart-recommendations-page__empty">جاري تحميل الاقتراحات...</div>
            ) : items.length === 0 ? (
                <Card><CardContent><div className="smart-recommendations-page__empty">لا توجد اقتراحات معلقة حاليًا.</div></CardContent></Card>
            ) : (
                <div className="smart-recommendations-page__grid">
                    {items.map(item => (
                        <Card key={item.id}>
                            <CardContent>
                                <article className="smart-recommendation-card">
                                    <div className="smart-recommendation-card__header">
                                        <div>
                                            <span>{sourceLabels[item.sourceType] || item.sourceType}: {item.sourceName}</span>
                                            <h2>{item.title}</h2>
                                        </div>
                                        <StatusBadge variant={item.type === 'ANOMALY' ? 'warning' : 'info'} size="sm">
                                            {typeLabels[item.type]}
                                        </StatusBadge>
                                    </div>
                                    <p>{item.reason}</p>
                                    <div className="smart-recommendation-card__comparison">
                                        <div><span>القيمة الحالية</span><strong dir="auto">{displayValue(item.currentValue)}</strong></div>
                                        <div><span>القيمة المقترحة</span><strong dir="auto">{displayValue(item.suggestedValue)}</strong></div>
                                        <div><span>الأثر التقديري</span><strong dir="auto">{displayValue(item.estimatedEffect)}</strong></div>
                                    </div>
                                    <div className="smart-recommendation-card__meta">
                                        أُنشئ في {parseServerDate(item.createdAt).toLocaleString('ar-SY')}
                                    </div>
                                    <div className="smart-recommendation-card__actions">
                                        <Button variant="ghost" size="sm" onClick={() => setDetails(item)}>عرض التفاصيل</Button>
                                        <Button variant="secondary" size="sm" onClick={() => setReview({ item, action: 'dismiss' })}>رفض</Button>
                                        <Button size="sm" onClick={() => setReview({ item, action: 'apply' })}>معاينة واعتماد</Button>
                                    </div>
                                </article>
                            </CardContent>
                        </Card>
                    ))}
                </div>
            )}

            <Modal isOpen={Boolean(details)} onClose={() => setDetails(null)} title="تفاصيل الاقتراح" size="lg">
                {details && (
                    <div className="smart-recommendation-details">
                        <div><span>النوع</span><strong>{typeLabels[details.type]}</strong></div>
                        <div><span>المصدر</span><strong>{sourceLabels[details.sourceType] || details.sourceType}: {details.sourceName}</strong></div>
                        <div><span>السبب</span><strong>{details.reason}</strong></div>
                        <div><span>الدليل المتاح</span><strong>{details.supportingEvidence}</strong></div>
                        <div><span>الحالة</span><strong>بانتظار المراجعة</strong></div>
                    </div>
                )}
            </Modal>

            <Modal
                isOpen={Boolean(review)}
                onClose={() => setReview(null)}
                title={review?.action === 'apply' ? 'تأكيد اعتماد الاقتراح' : 'تأكيد رفض الاقتراح'}
                subtitle={review?.action === 'apply' ? 'سيُطبق التغيير الموضح أدناه ويُسجل اسم المراجع ووقت التنفيذ.' : 'لن تتغير البيانات التشغيلية وسيُحفظ قرار الرفض في السجل.'}
                footer={(
                    <div className="smart-recommendation-card__actions">
                        <Button variant="secondary" onClick={() => setReview(null)}>إلغاء</Button>
                        <Button
                            variant={review?.action === 'apply' ? 'primary' : 'danger'}
                            isLoading={busyId === review?.item.id}
                            onClick={() => void confirmReview()}
                        >
                            {review?.action === 'apply' ? 'اعتماد التغيير' : 'رفض الاقتراح'}
                        </Button>
                    </div>
                )}
            >
                {review && (
                    <div className="smart-recommendation-card__comparison">
                        <div><span>القيمة الحالية</span><strong>{displayValue(review.item.currentValue)}</strong></div>
                        <div><span>القيمة بعد الاعتماد</span><strong>{displayValue(review.item.suggestedValue)}</strong></div>
                        <div><span>الأثر التقديري</span><strong>{displayValue(review.item.estimatedEffect)}</strong></div>
                    </div>
                )}
            </Modal>
        </div>
    );
};

export default SmartRecommendationsPage;
