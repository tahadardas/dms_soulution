import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../lib/api';
import { mapErrorToLocalizedMessage } from '../lib/errorMessages';
import { submitFinancialOperation, type TrackedSubmission } from '../services/trackedOperationService';

/** The tracked counterpart of useApi: server rejections reach the page as the same localized text. */
export const useFinancialSubmission = () => {
    const { t } = useTranslation();
    return useCallback(async (submission: TrackedSubmission) => {
        try {
            return await submitFinancialOperation(submission);
        } catch (error) {
            if (error instanceof ApiError) error.message = mapErrorToLocalizedMessage(error, t);
            throw error;
        }
    }, [t]);
};
