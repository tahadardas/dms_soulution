import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../lib/api';
import { mapErrorToLocalizedMessage } from '../lib/errorMessages';
import { useAppConfig } from '../context/AppConfigContext';
import { useAuth } from '../context/AuthContext';

export const useApi = () => {
    const { apiUrl } = useAppConfig();
    const { accessToken } = useAuth();
    const { t } = useTranslation();

    return useCallback(
        async <T>(path: string, options: RequestInit = {}) => {
            try {
                return await apiFetch<T>(apiUrl, path, options, accessToken);
            } catch (err: any) {
                // Pages own presentation (toast, inline error, or modal). This hook only
                // converts the stable server contract to a localized safe message.
                err.message = mapErrorToLocalizedMessage(err, t);
                throw err;
            }
        },
        [apiUrl, accessToken, t]
    );
};
