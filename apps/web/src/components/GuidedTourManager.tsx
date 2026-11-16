import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { driver, type DriveStep, type Driver } from 'driver.js';
import 'driver.js/dist/driver.css';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useToast } from '@dms/ui';
import { useAuth } from '../context/AuthContext';
import { PERMISSIONS } from '../lib/permissions';
import './GuidedTourManager.css';

type TourId = 'pos' | 'inventory' | 'kds' | 'dashboard' | 'printing';

interface TourDefinition {
    id: TourId;
    version: number;
    path: (pathname: string) => boolean;
    allowed: () => boolean;
    steps: () => DriveStep[];
}

const stateKey = (userId: number, tour: Pick<TourDefinition, 'id' | 'version'>) => `dms:tour:${userId}:${tour.id}:v${tour.version}`;

export const GuidedTourManager: React.FC = () => {
    const { t } = useTranslation();
    const { user, hasPermission } = useAuth();
    const location = useLocation();
    const toast = useToast();
    const activeDriverRef = useRef<Driver | null>(null);
    const completionRef = useRef<'completed' | 'skipped' | null>(null);

    const definitions = useMemo<TourDefinition[]>(() => [
        {
            id: 'pos', version: 1, path: path => path === '/pos',
            allowed: () => hasPermission(PERMISSIONS.POS_SALE),
            steps: () => [
                { element: '[data-tour="pos-categories"]', popover: { title: t('ux.tours.pos.categoryTitle', 'الأقسام'), description: t('ux.tours.pos.categoryDescription', 'اختر القسم لتصفية منتجات نقطة البيع.') } },
                { element: '.pos-products__grid', popover: { title: t('ux.tours.pos.productsTitle', 'المنتجات'), description: t('ux.tours.pos.productsDescription', 'اضغط على المنتج لإضافته. لن تنفذ هذه الجولة عملية بيع.') } },
                { element: '[data-tour="pos-cart-items"]', popover: { title: t('ux.tours.pos.cartTitle', 'السلة والكميات'), description: t('ux.tours.pos.cartDescription', 'راجع الأصناف، عدّل الكمية، وأضف ملاحظة لكل صنف.') } },
                { element: '[data-tour="pos-cart-summary"]', popover: { title: t('ux.tours.pos.reviewTitle', 'مراجعة الطلب'), description: t('ux.tours.pos.reviewDescription', 'تحقق من الإجمالي والحسم ووسيلة الدفع.') } },
                { element: '[data-tour="pos-submit"]', popover: { title: t('ux.tours.pos.saveTitle', 'حفظ الطلب'), description: t('ux.tours.pos.saveDescription', 'يحفظ الطلب مرة واحدة. الاختصار الافتراضي F8.') } },
                { element: '[data-tour="pos-printing"]', popover: { title: t('ux.tours.pos.printTitle', 'الطباعة'), description: t('ux.tours.pos.printDescription', 'من هنا تطبع الإيصال أو ترسل الطلب إلى المطبخ.') } }
            ]
        },
        {
            id: 'inventory', version: 1, path: path => path.startsWith('/inventory'),
            allowed: () => hasPermission(PERMISSIONS.INV_VIEW) || hasPermission(PERMISSIONS.INV_ADJUST),
            steps: () => [
                { element: '.dms-page-header', popover: { title: t('ux.tours.inventory.title', 'إدارة المخزون'), description: t('ux.tours.inventory.header', 'استخدم العنوان والإجراءات للوصول إلى الجرد والحركات.') } },
                { element: 'table', popover: { title: t('ux.tours.inventory.table', 'بيانات المخزون'), description: t('ux.tours.inventory.tableDescription', 'راجع الكمية وحالة الصنف، واستخدم البحث للوصول السريع.') } }
            ]
        },
        {
            id: 'kds', version: 1, path: path => path === '/kds',
            allowed: () => hasPermission(PERMISSIONS.KDS_VIEW),
            steps: () => [
                { element: '[data-tour="kds-page"]', popover: { title: t('ux.tours.kds.title', 'شاشة المطبخ'), description: t('ux.tours.kds.description', 'تظهر الطلبات حسب القسم والحالة دون عرض أسعار الزبائن.') } },
                { element: '[data-tour="kds-orders"]', popover: { title: t('ux.tours.kds.orders', 'بطاقات الطلبات'), description: t('ux.tours.kds.ordersDescription', 'تابع الوقت والملاحظات ثم حدّث حالة الطلب.') } }
            ]
        },
        {
            id: 'dashboard', version: 1, path: path => path === '/dashboard',
            allowed: () => hasPermission(PERMISSIONS.RPT_VIEW) || hasPermission(PERMISSIONS.ACC_VIEW_REPORTS),
            steps: () => [
                { element: '[data-tour="dashboard-page"]', popover: { title: t('ux.tours.dashboard.title', 'لوحة المدير'), description: t('ux.tours.dashboard.description', 'ملخص تشغيلي يعرض المبيعات والتنبيهات حسب صلاحياتك.') } },
                { element: '[data-tour="dashboard-filters"]', popover: { title: t('ux.tours.dashboard.filters', 'فترة التقرير'), description: t('ux.tours.dashboard.filtersDescription', 'غيّر الفترة لتحديث الأرقام من الخادم دون إعادة تحميل الصفحة.') } }
            ]
        },
        {
            id: 'printing', version: 1, path: path => path.startsWith('/printers'),
            allowed: () => hasPermission(PERMISSIONS.SET_MANAGE_PRINTERS),
            steps: () => [
                { element: '.dms-page-header', popover: { title: t('ux.tours.printing.title', 'إعداد الطباعة'), description: t('ux.tours.printing.description', 'ابدأ بتعريف الطابعة، ثم اربط المسار واختبر مهمة طباعة حقيقية.') } },
                { element: 'table', popover: { title: t('ux.tours.printing.devices', 'الطابعات والحالة'), description: t('ux.tours.printing.devicesDescription', 'تحقق من النوع والعرض والجهاز المتصل قبل إرسال الاختبار.') } }
            ]
        }
    ], [hasPermission, t]);

    const currentTour = useMemo(() => definitions.find(definition => definition.path(location.pathname) && definition.allowed()), [definitions, location.pathname]);

    const startTour = useCallback((tour: TourDefinition, manual = false) => {
        if (!user || document.documentElement.dataset.dmsCriticalModalOpen === 'true') return;
        const steps = tour.steps().filter(step => {
            if (!step.element || typeof step.element !== 'string') return true;
            return Boolean(document.querySelector(step.element));
        });
        if (steps.length === 0) {
            if (manual) toast.info(t('ux.tours.notAvailable', 'لا توجد خطوات تعليمية متاحة في هذه الشاشة.'));
            return;
        }
        completionRef.current = null;
        activeDriverRef.current?.destroy();
        const instance = driver({
            steps,
            animate: true,
            smoothScroll: true,
            allowClose: true,
            allowKeyboardControl: true,
            disableActiveInteraction: true,
            overlayClickBehavior: 'close',
            skipMissingElement: true,
            showProgress: true,
            showButtons: ['previous', 'next', 'close'],
            nextBtnText: t('ux.tours.next', 'التالي'),
            prevBtnText: t('ux.tours.previous', 'السابق'),
            doneBtnText: t('ux.tours.finish', 'إنهاء'),
            progressText: t('ux.tours.progress', '{{current}} من {{total}}'),
            popoverClass: 'dms-guided-tour',
            onPopoverRender: popover => {
                popover.closeButton.textContent = t('ux.tours.skip', 'تخطي الجولة');
                popover.closeButton.setAttribute('aria-label', t('ux.tours.skip', 'تخطي الجولة'));
            },
            onCloseClick: (_element, _step, options) => {
                completionRef.current = 'skipped';
                localStorage.setItem(stateKey(user.id, tour), JSON.stringify({ status: 'skipped', version: tour.version, at: new Date().toISOString() }));
                options.driver.destroy();
            },
            onDoneClick: (_element, _step, options) => {
                completionRef.current = 'completed';
                localStorage.setItem(stateKey(user.id, tour), JSON.stringify({ status: 'completed', version: tour.version, at: new Date().toISOString() }));
                options.driver.destroy();
            },
            onDestroyed: () => { activeDriverRef.current = null; }
        });
        activeDriverRef.current = instance;
        instance.drive();
    }, [t, toast, user]);

    useEffect(() => {
        const handleManualStart = () => {
            if (currentTour) startTour(currentTour, true);
            else toast.info(t('ux.tours.notAvailable', 'لا توجد جولة مرتبطة بهذه الشاشة.'));
        };
        window.addEventListener('dms:tour-start', handleManualStart);
        return () => window.removeEventListener('dms:tour-start', handleManualStart);
    }, [currentTour, startTour, t, toast]);

    useEffect(() => {
        if (!user || !currentTour || localStorage.getItem(stateKey(user.id, currentTour))) return;
        const timer = window.setTimeout(() => {
            if (!document.documentElement.dataset.dmsModalOpen) startTour(currentTour);
        }, 1600);
        return () => window.clearTimeout(timer);
    }, [currentTour, startTour, user]);

    useEffect(() => () => activeDriverRef.current?.destroy(), []);
    return null;
};

export default GuidedTourManager;
