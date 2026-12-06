import React from 'react';
import ReactDOM from 'react-dom/client';
import { ThemeProvider, ToastProvider } from '@dms/ui';
import { createBrowserRouter, createHashRouter, RouterProvider } from 'react-router-dom';
import './index.css';
import App from './App';
import ErrorBoundary from './components/ErrorBoundary';
import { POSProvider } from './context/POSContext';
import { AuthProvider } from './context/AuthContext';
import { AppConfigProvider } from './context/AppConfigContext';
import { I18nextProvider } from 'react-i18next';
import i18n from './i18n';
import { QueryClientProvider } from '@tanstack/react-query';
import { dmsQueryClient } from './query/queryClient';
import { QueryScopeGuard } from './query/QueryScopeGuard';
import { DMSShortcutProvider } from './shortcuts/DMSShortcutProvider';

// A data router with a single splat route: App keeps declaring its own routes, while editors can
// use the router's navigation blocker.
const createRuntimeRouter = window.electronAPI ? createHashRouter : createBrowserRouter;
const router = createRuntimeRouter([{
    path: '*',
    element: (
        <ThemeProvider>
            <ToastProvider>
                <AppConfigProvider>
                    <I18nextProvider i18n={i18n}>
                        <AuthProvider>
                            <DMSShortcutProvider>
                                <QueryScopeGuard>
                                    <POSProvider>
                                        <ErrorBoundary>
                                            <App />
                                        </ErrorBoundary>
                                    </POSProvider>
                                </QueryScopeGuard>
                            </DMSShortcutProvider>
                        </AuthProvider>
                    </I18nextProvider>
                </AppConfigProvider>
            </ToastProvider>
        </ThemeProvider>
    )
}]);

ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
        <QueryClientProvider client={dmsQueryClient}>
            <RouterProvider router={router} />
        </QueryClientProvider>
    </React.StrictMode>,
);
