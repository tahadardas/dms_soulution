import React from 'react';
import ReactDOM from 'react-dom/client';
import { ThemeProvider, ToastProvider } from '@dms/ui';
import { BrowserRouter, HashRouter } from 'react-router-dom';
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

const RuntimeRouter = window.electronAPI ? HashRouter : BrowserRouter;

ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
        <QueryClientProvider client={dmsQueryClient}>
            <RuntimeRouter>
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
            </RuntimeRouter>
        </QueryClientProvider>
    </React.StrictMode>,
);
