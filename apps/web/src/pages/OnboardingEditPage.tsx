import React, { useEffect, useState } from 'react';
import { Button, LoadingState } from '@dms/ui';
import { useNavigate } from 'react-router-dom';
import { FirstRunWizard } from '../components/FirstRunWizard';
import { useAppConfig } from '../context/AppConfigContext';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';

const OnboardingEditPage: React.FC = () => {
    const { apiUrl } = useAppConfig();
    const { accessToken } = useAuth();
    const navigate = useNavigate();
    const [status, setStatus] = useState<any>(null);
    const [error, setError] = useState('');

    const load = async () => {
        setError('');
        setStatus(null);
        try {
            await apiFetch(apiUrl, '/onboarding/reopen', { method: 'POST' }, accessToken);
            setStatus(await apiFetch(apiUrl, '/onboarding/edit-status', {}, accessToken));
        } catch (cause: any) {
            setError(cause?.message || 'تعذر فتح مراجعة إعدادات المطعم.');
        }
    };

    useEffect(() => { void load(); }, [apiUrl, accessToken]);

    if (!status && !error) return <LoadingState fullPage />;
    if (error) return <div className="first-run__fatal"><strong>{error}</strong><div><Button variant="secondary" onClick={() => navigate('/settings')}>العودة للإعدادات</Button> <Button onClick={() => void load()}>إعادة المحاولة</Button></div></div>;
    return <FirstRunWizard initialStatus={status} editMode onCompleted={() => undefined} />;
};

export default OnboardingEditPage;
