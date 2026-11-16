import React, { Suspense, lazy } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import AppLayout from './components/AppLayout';
import { useAuth } from './context/AuthContext';
import { useApi } from './hooks/useApi';
import { setStoredCurrency, setStoredRestaurantTimeZone } from './utils/format';
import { APP_ROUTES, getFallbackPathForAccess } from './routes';
import { PermissionCode } from './lib/permissions';
import { LoadingState } from '@dms/ui';
import { ApiError } from './lib/api';
import i18n from './i18n';
import { FirstRunGate } from './components/FirstRunWizard';
import { LanSetupGate } from './components/LanSetupGate';
import { NetworkStatusBanner } from './components/NetworkStatusBanner';

// Essential pages for errors/guards (not lazily loaded to avoid circularity or early failures)
const NoAccessPage = lazy(() => import('./pages/NoAccessPage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));
const DeviceConfigPage = lazy(() => import('./pages/DeviceConfigPage'));
const ChangePasswordPage = lazy(() => import('./pages/ChangePasswordPage'));
const GlobalCommandPalette = lazy(() => import('./components/GlobalCommandPalette'));
const GuidedTourManager = lazy(() => import('./components/GuidedTourManager'));

const RequireAuth: React.FC<{ children: React.ReactElement }> = ({ children }) => {
    const { user } = useAuth();
    const location = useLocation();
    if (!user) {
        return <Navigate to="/login" replace />;
    }
    if (user.mustChangePassword && location.pathname !== '/change-password') {
        return <Navigate to="/change-password" replace />;
    }
    return children;
};

const RequirePermissions: React.FC<{ permissions?: PermissionCode[]; children: React.ReactElement }> = ({ permissions, children }) => {
    const { hasPermission } = useAuth();
    if (!permissions || permissions.length === 0) return children;
    const allowed = permissions.some(permission => hasPermission(permission));
    if (allowed) return children;
    return <NoAccessPage requiredPermissions={permissions} />;
};

const PublicOnly: React.FC<{ children: React.ReactElement }> = ({ children }) => {
    const { user, permissions } = useAuth();
    if (user) {
        if (user.mustChangePassword) {
            return <Navigate to="/change-password" replace />;
        }
        return <Navigate to={getFallbackPathForAccess(permissions, user.role)} replace />;
    }
    return children;
};

const AppConfigLoader: React.FC<{ children: React.ReactElement }> = ({ children }) => {
    const { accessToken, logout, user } = useAuth();
    const api = useApi();

    React.useEffect(() => {
        if (!accessToken || user?.mustChangePassword) return;
        const loadGlobalSettings = async () => {
            try {
                const settings = await api<any>('/settings');
                if (settings?.accounting?.currencyCode) {
                    setStoredCurrency(settings.accounting.currencyCode);
                }
                if (settings?.business?.timeZone) {
                    setStoredRestaurantTimeZone(settings.business.timeZone);
                }
            } catch (err) {
                if (err instanceof ApiError && err.status === 401) {
                    logout(i18n.t('errors.api.sessionExpired', 'انتهت الجلسة، الرجاء تسجيل الدخول مجدداً.'));
                }
            }
        };
        loadGlobalSettings();
    }, [accessToken, api, logout, user?.mustChangePassword]);

    return <>
        <NetworkStatusBanner />
        {user && !user.mustChangePassword && <Suspense fallback={null}><GlobalCommandPalette /></Suspense>}
        {user && !user.mustChangePassword && <Suspense fallback={null}><GuidedTourManager /></Suspense>}
        {children}
    </>;
};

const App = () => {
    const { user, permissions } = useAuth();
    const landingPath = user ? (user.mustChangePassword ? '/change-password' : getFallbackPathForAccess(permissions, user.role)) : '/login';

    const renderRoute = (route: typeof APP_ROUTES[0]) => {
        const Component = route.component;
        const element = (
            <RequirePermissions permissions={route.permissions}>
                <Component />
            </RequirePermissions>
        );

        if (route.layout === 'public') {
            return (
                <Route
                    key={route.id}
                    path={route.path}
                    element={<PublicOnly>{element}</PublicOnly>}
                />
            );
        }

        return (
            <Route
                key={route.id}
                path={route.path}
                element={<RequireAuth>{element}</RequireAuth>}
            />
        );
    };

    const adminRoutes = APP_ROUTES.filter(r => r.layout === 'admin');
    const posRoutes = APP_ROUTES.filter(r => r.layout === 'pos');
    const publicRoutes = APP_ROUTES.filter(r => r.layout === 'public');

    return (
        <LanSetupGate><FirstRunGate>
        <AppConfigLoader>
            <Suspense fallback={<LoadingState fullPage />}>
                <Routes>
                    {/* Device Config is special, no auth required */}
                    <Route path="/device-config" element={<DeviceConfigPage />} />

                    {/* Change Password Route */}
                    <Route
                        path="/change-password"
                        element={
                            <RequireAuth>
                                <Suspense fallback={<LoadingState fullPage />}>
                                    <ChangePasswordPage />
                                </Suspense>
                            </RequireAuth>
                        }
                    />

                    {/* Admin Layout Routes */}
                    <Route element={<RequireAuth><AppLayout /></RequireAuth>}>
                        {adminRoutes.map(renderRoute)}
                        <Route path="*" element={<NotFoundPage />} />
                    </Route>

                    {/* POS Routes (usually have their own layout internally or use POSLayout) */}
                    {posRoutes.map(renderRoute)}

                    {/* Public Routes */}
                    {publicRoutes.map(renderRoute)}

                    <Route path="/" element={<Navigate to={landingPath} replace />} />
                </Routes>
            </Suspense>
        </AppConfigLoader>
        </FirstRunGate></LanSetupGate>
    );
};

export default App;
