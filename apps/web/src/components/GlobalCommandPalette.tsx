import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Command } from 'cmdk';
import { Modal } from '@dms/ui';
import { FileText, PackageSearch, Search, Truck, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useApi } from '../hooks/useApi';
import { APP_ROUTES, getRouteById } from '../routes';
import { ROUTE_ICONS } from '../features/navigation/routeIcons';
import { PERMISSIONS } from '../lib/permissions';
import { useDMSHotkey } from '../shortcuts/DMSShortcutProvider';
import './GlobalCommandPalette.css';

type SearchKind = 'product' | 'invoice' | 'customer' | 'supplier';

interface ServerResult {
    id: string;
    kind: SearchKind;
    label: string;
    description: string;
    path: string;
}

const NAVIGATION_ROUTE_IDS = [
    'pos', 'dashboard', 'inventory', 'products', 'inventory-stocktake',
    'purchase-invoices', 'sales-invoices', 'customers', 'suppliers',
    'accounts', 'reports', 'printers', 'users', 'settings'
] as const;

const SEARCH_MIN_LENGTH = 2;
const RESULT_LIMIT = 6;

const paletteStateKey = (userId: number) => `dms:command-palette:${userId}`;

const safeReadUsage = (userId: number): Record<string, number> => {
    try {
        const value = JSON.parse(sessionStorage.getItem(paletteStateKey(userId)) || '{}');
        return value && typeof value === 'object' ? value : {};
    } catch {
        return {};
    }
};

const routeIsAllowed = (permissions: string[], role: string | undefined, routeId: string) => {
    const route = getRouteById(routeId);
    if (!route) return false;
    if (role?.toLowerCase() === 'admin') return true;
    return !route.permissions?.length || route.permissions.some(permission => permissions.includes(permission));
};

const includesQuery = (values: Array<string | undefined>, query: string) => {
    if (!query) return true;
    const normalized = query.toLocaleLowerCase();
    return values.some(value => String(value || '').toLocaleLowerCase().includes(normalized));
};

export const GlobalCommandPalette: React.FC = () => {
    const { t, i18n } = useTranslation();
    const { user, permissions, hasPermission } = useAuth();
    const api = useApi();
    const navigate = useNavigate();
    const location = useLocation();
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [loading, setLoading] = useState(false);
    const [searchFailed, setSearchFailed] = useState(false);
    const [serverResults, setServerResults] = useState<ServerResult[]>([]);
    const [usage, setUsage] = useState<Record<string, number>>(() => user ? safeReadUsage(user.id) : {});
    const requestSequence = useRef(0);

    const canOpen = useCallback(() => document.documentElement.dataset.dmsCriticalModalOpen !== 'true', []);
    const openPalette = useCallback(() => {
        if (!user || !canOpen()) return;
        setOpen(true);
    }, [canOpen, user]);

    useDMSHotkey('global.search', () => openPalette(), { enabled: Boolean(user) }, [openPalette, user]);

    useEffect(() => {
        const handleOpen = () => openPalette();
        window.addEventListener('dms:command-palette-open', handleOpen);
        return () => window.removeEventListener('dms:command-palette-open', handleOpen);
    }, [openPalette]);

    useEffect(() => {
        const handleLogout = () => {
            if (user) sessionStorage.removeItem(paletteStateKey(user.id));
            setOpen(false);
            setQuery('');
            setUsage({});
            setServerResults([]);
        };
        window.addEventListener('dms:auth-logout', handleLogout);
        return () => window.removeEventListener('dms:auth-logout', handleLogout);
    }, [user]);

    useEffect(() => {
        if (!user) return;
        const route = APP_ROUTES.find(candidate => candidate.path === location.pathname);
        if (!route) return;
        setUsage(previous => {
            const next = { ...previous, [route.id]: (previous[route.id] || 0) + 1 };
            sessionStorage.setItem(paletteStateKey(user.id), JSON.stringify(next));
            return next;
        });
    }, [location.pathname, user]);

    const navigationCommands = useMemo(() => NAVIGATION_ROUTE_IDS
        .map(id => getRouteById(id))
        .filter((route): route is NonNullable<typeof route> => route !== undefined)
        .filter(route => routeIsAllowed(permissions, user?.role, route.id))
        .filter(route => includesQuery([
            t(route.titleKey),
            route.navLabelKey ? t(route.navLabelKey) : undefined,
            route.id
        ], query))
        .sort((a, b) => (usage[b.id] || 0) - (usage[a.id] || 0)), [permissions, query, t, usage, user?.role]);

    useEffect(() => {
        const trimmed = query.trim();
        if (!open || trimmed.length < SEARCH_MIN_LENGTH) {
            setServerResults([]);
            setLoading(false);
            setSearchFailed(false);
            return;
        }

        const controller = new AbortController();
        const sequence = ++requestSequence.current;
        const timer = window.setTimeout(async () => {
            setLoading(true);
            setSearchFailed(false);
            const encoded = encodeURIComponent(trimmed);
            const branchSuffix = user?.branch_id ? `&branchId=${user.branch_id}` : '';
            const requests: Array<Promise<ServerResult[]>> = [];

            if (hasPermission(PERMISSIONS.PRD_VIEW)) {
                requests.push(api<{ items: Array<{ id: number; name: string; sku?: string }> }>(
                    `/inventory/products?search=${encoded}&page=1&pageSize=${RESULT_LIMIT}`,
                    { signal: controller.signal }
                ).then(result => (result.items || []).map(item => ({
                    id: `product-${item.id}`, kind: 'product' as const, label: item.name,
                    description: item.sku || '', path: `/products/${item.id}`
                }))));
            }
            if (hasPermission(PERMISSIONS.INV_SALES_INV)) {
                requests.push(api<{ items: Array<{ id: string; invoice_number: string; customer_name?: string }> }>(
                    `/sales-invoices?search=${encoded}&page=1&pageSize=${RESULT_LIMIT}${branchSuffix}`,
                    { signal: controller.signal }
                ).then(result => (result.items || []).map(item => ({
                    id: `invoice-${item.id}`, kind: 'invoice' as const, label: item.invoice_number,
                    description: item.customer_name || '', path: `/sales-invoices/${item.id}`
                }))));
                requests.push(api<{ items: Array<{ id: number; name: string; phone?: string }> }>(
                    `/customers?search=${encoded}&pageSize=${RESULT_LIMIT}`,
                    { signal: controller.signal }
                ).then(result => (result.items || []).map(item => ({
                    id: `customer-${item.id}`, kind: 'customer' as const, label: item.name,
                    description: item.phone || '', path: `/customers/${item.id}`
                }))));
            }
            if (hasPermission(PERMISSIONS.INV_PURCHASE)) {
                requests.push(api<{ items: Array<{ id: number; name: string; phone?: string }> }>(
                    `/suppliers?search=${encoded}&pageSize=${RESULT_LIMIT}`,
                    { signal: controller.signal }
                ).then(result => (result.items || []).map(item => ({
                    id: `supplier-${item.id}`, kind: 'supplier' as const, label: item.name,
                    description: item.phone || '', path: `/suppliers/${item.id}`
                }))));
            }

            try {
                const settled = await Promise.allSettled(requests);
                if (controller.signal.aborted || sequence !== requestSequence.current) return;
                const results = settled.flatMap(result => result.status === 'fulfilled' ? result.value : []);
                setServerResults(results);
                setSearchFailed(settled.some(result => result.status === 'rejected'));
            } finally {
                if (!controller.signal.aborted && sequence === requestSequence.current) setLoading(false);
            }
        }, 280);

        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [api, hasPermission, open, query, user?.branch_id]);

    const goTo = (path: string, commandId: string) => {
        if (user) {
            setUsage(previous => {
                const next = { ...previous, [commandId]: (previous[commandId] || 0) + 1 };
                sessionStorage.setItem(paletteStateKey(user.id), JSON.stringify(next));
                return next;
            });
        }
        setOpen(false);
        setQuery('');
        navigate(path);
    };

    const iconFor = (kind: SearchKind) => ({
        product: PackageSearch,
        invoice: FileText,
        customer: UserRound,
        supplier: Truck
    }[kind]);

    return <Modal
        isOpen={open}
        onClose={() => { setOpen(false); setQuery(''); }}
        title={t('ux.command.title', 'البحث والأوامر')}
        subtitle={t('ux.command.subtitle', 'انتقل إلى الصفحات أو ابحث في السجلات المسموحة.')}
        size="lg"
        className="dms-command-modal"
        bodyClassName="dms-command-modal__body"
        closeLabel={t('common.close')}
    >
        <Command className="dms-command" shouldFilter={false} loop label={t('ux.command.title')}>
            <div className="dms-command__search">
                <Search aria-hidden="true" />
                <Command.Input
                    autoFocus
                    value={query}
                    onValueChange={setQuery}
                    placeholder={t('ux.command.placeholder', 'ابحث عن صفحة، منتج، فاتورة، زبون أو مورد…')}
                    dir={i18n.dir()}
                />
                <kbd>Esc</kbd>
            </div>
            <Command.List className="dms-command__list" aria-label={t('ux.command.results', 'نتائج البحث')}>
                {navigationCommands.length > 0 && <Command.Group heading={query ? t('ux.command.pages', 'الصفحات') : t('ux.command.frequent', 'الأكثر استخدامًا')}>
                    {navigationCommands.map(route => {
                        const RouteIcon = ROUTE_ICONS[route.id] || FileText;
                        return <Command.Item
                            key={route.id}
                            value={`route-${route.id}`}
                            onSelect={() => goTo(route.path, route.id)}
                        >
                            <RouteIcon aria-hidden="true" />
                            <span><strong>{route.navLabelKey ? t(route.navLabelKey) : t(route.titleKey)}</strong><small>{t(route.subtitleKey || route.titleKey)}</small></span>
                        </Command.Item>;
                    })}
                </Command.Group>}

                {query.trim().length > 0 && query.trim().length < SEARCH_MIN_LENGTH && <div className="dms-command__hint">{t('ux.command.minimum', 'اكتب حرفين على الأقل للبحث في السجلات.')}</div>}
                {loading && <Command.Loading><div className="dms-command__state">{t('common.loading')}</div></Command.Loading>}
                {serverResults.length > 0 && <Command.Group heading={t('ux.command.records', 'السجلات')}>
                    {serverResults.map(result => {
                        const ResultIcon = iconFor(result.kind);
                        return <Command.Item key={result.id} value={result.id} onSelect={() => goTo(result.path, result.id)}>
                            <ResultIcon aria-hidden="true" />
                            <span><strong>{result.label}</strong><small>{result.description || t(`ux.command.kinds.${result.kind}`)}</small></span>
                        </Command.Item>;
                    })}
                </Command.Group>}
                {!loading && query.trim().length >= SEARCH_MIN_LENGTH && serverResults.length === 0 && navigationCommands.length === 0 && <Command.Empty>{t('common.noResults', 'لا توجد نتائج مطابقة.')}</Command.Empty>}
                {searchFailed && <div className="dms-command__warning" role="status">{t('ux.command.partialFailure', 'تعذر البحث في بعض السجلات، ويمكنك متابعة العمل.')}</div>}
            </Command.List>
        </Command>
    </Modal>;
};

export default GlobalCommandPalette;
