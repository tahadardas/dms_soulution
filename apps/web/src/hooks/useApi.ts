import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useToast } from '@dms/ui';
import { ApiError, NetworkError, apiFetch } from '../lib/api';
import { useAppConfig } from '../context/AppConfigContext';
import { useAuth } from '../context/AuthContext';

export const useApi = () => {
    const { apiUrl } = useAppConfig();
    const { accessToken } = useAuth();
    const { error: toastError } = useToast();
    const { t } = useTranslation();

    return useCallback(
        async <T>(path: string, options: RequestInit = {}) => {
            try {
                return await apiFetch<T>(apiUrl, path, options, accessToken);
            } catch (err: any) {
                const isAuthPath = path.startsWith('/auth/');

                if (err instanceof NetworkError) {
                    toastError(err.isTimeout
                        ? t('errors.api.timeout', 'انتهت مهلة طلب API. يرجى المحاولة مجدداً.')
                        : t('errors.api.network', 'تعذر الاتصال بخادم API. تحقق من الشبكة أو عنوان API.'));
                } else if (err instanceof ApiError && err.status === 401 && !isAuthPath) {
                    toastError(t('errors.api.sessionExpired', 'انتهت الجلسة، الرجاء تسجيل الدخول مجدداً.'));
                } else if (err instanceof ApiError && err.status === 403) {
                    const isMustChange = err.data && typeof err.data === 'object' && (err.data as any).mustChangePassword === true;
                    if (isMustChange) {
                        toastError(t('errors.api.mustChangePassword', 'يجب تغيير كلمة المرور قبل المتابعة.'));
                    } else {
                        toastError(t('errors.api.forbidden', 'لا تملك صلاحية تنفيذ هذا الإجراء.'));
                    }
                } else if (err instanceof ApiError && err.status >= 500) {
                    toastError(t('errors.api.serverError', 'حدث خطأ في الخادم. يرجى المحاولة لاحقاً.'));
                } else if (!isAuthPath) {
                    const msg = err?.data?.message || err?.message || t('errors.api.generic', 'تعذر تنفيذ الطلب. يرجى المحاولة مجدداً.');
                    toastError(msg);
                }

                throw err;
            }
        },
        [apiUrl, accessToken, toastError, t]
    );
};
