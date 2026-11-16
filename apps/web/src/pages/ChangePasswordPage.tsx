import React, { useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Input, PageHeader, useToast } from '@dms/ui';
import { useAuth } from '../context/AuthContext';
import { useTranslation } from 'react-i18next';
import { ShieldAlert } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { getFallbackPathForAccess } from '../routes';
import '../styles/LoginPage.css';

const ChangePasswordPage: React.FC = () => {
    const { changePassword, logout, isLoading, user, permissions } = useAuth();
    const navigate = useNavigate();
    const toast = useToast();
    const { t } = useTranslation();

    const [currentPassword, setCurrentPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [error, setError] = useState('');

    const canSubmit = currentPassword.trim().length > 0 && newPassword.trim().length > 0 && confirmPassword.trim().length > 0;

    const handleSubmit = async (event: React.FormEvent) => {
        event.preventDefault();
        setError('');

        if (newPassword.length < 8) {
            const msg = t('errors.auth.passwordTooShort', 'يجب أن تتكون كلمة المرور الجديدة من 8 أحرف على الأقل.');
            setError(msg);
            toast.error(msg);
            return;
        }

        if (newPassword !== confirmPassword) {
            const msg = t('errors.auth.passwordsDoNotMatch', 'كلمة المرور الجديدة وتأكيدها غير متطابقين.');
            setError(msg);
            toast.error(msg);
            return;
        }

        if (newPassword === 'admin123') {
            const msg = t('errors.auth.cannotUseDefaultPassword', 'لا يمكن إعادة استخدام كلمة المرور الافتراضية.');
            setError(msg);
            toast.error(msg);
            return;
        }

        try {
            await changePassword(currentPassword, newPassword);
            toast.success(t('toast.auth.passwordChangedSuccess', 'تم تغيير كلمة المرور بنجاح!'));
            navigate(getFallbackPathForAccess(permissions, user?.role), { replace: true });
        } catch (err: any) {
            const msg = err?.message || t('errors.auth.passwordChangeFailed', 'فشل تغيير كلمة المرور. يرجى التحقق من المدخلات.');
            setError(msg);
            toast.error(msg);
        }
    };

    return (
        <div className="login-page">
            <PageHeader
                title={t('common.changePassword.title', 'تغيير كلمة المرور')}
                subtitle={t('common.changePassword.subtitle', 'يجب تغيير كلمة المرور الافتراضية قبل المتابعة لتأمين حسابك.')}
            />
            <Card className="login-card" padding="lg">
                <CardHeader>
                    <CardTitle>
                        <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <ShieldAlert className="text-warning animate-pulse" size={20} />
                            {t('common.changePassword.cardTitle', 'إعداد كلمة مرور جديدة')}
                        </span>
                    </CardTitle>
                </CardHeader>
                <CardContent>
                    <form className="login-form" onSubmit={handleSubmit}>
                        <Input
                            label={t('common.changePassword.currentPassword', 'كلمة المرور الحالية')}
                            type="password"
                            value={currentPassword}
                            onChange={(event) => setCurrentPassword(event.target.value)}
                            autoComplete="current-password"
                            placeholder="••••••••"
                        />
                        <Input
                            label={t('common.changePassword.newPassword', 'كلمة المرور الجديدة')}
                            type="password"
                            value={newPassword}
                            onChange={(event) => setNewPassword(event.target.value)}
                            autoComplete="new-password"
                            placeholder="••••••••"
                        />
                        <Input
                            label={t('common.changePassword.confirmPassword', 'تأكيد كلمة المرور الجديدة')}
                            type="password"
                            value={confirmPassword}
                            onChange={(event) => setConfirmPassword(event.target.value)}
                            autoComplete="new-password"
                            placeholder="••••••••"
                        />

                        {error && (
                            <div className="login-error" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <ShieldAlert size={16} />
                                <span>{error}</span>
                            </div>
                        )}

                        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginTop: '8px' }}>
                            <Button type="submit" size="lg" isLoading={isLoading} disabled={!canSubmit}>
                                {t('common.changePassword.submit', 'تحديث كلمة المرور')}
                            </Button>
                            
                            <Button type="button" variant="ghost" size="sm" onClick={() => logout()}>
                                {t('common.changePassword.logout', 'تسجيل الخروج والعودة')}
                            </Button>
                        </div>
                    </form>
                </CardContent>
            </Card>
        </div>
    );
};

export default ChangePasswordPage;
