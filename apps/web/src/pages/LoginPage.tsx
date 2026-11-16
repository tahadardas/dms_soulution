import React, { useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Input, PageHeader, useToast } from '@dms/ui';
import { useAuth } from '../context/AuthContext';
import { BackButton } from '../components/BackButton';
import { useTranslation } from 'react-i18next';
import '../styles/LoginPage.css';

type PageMode = 'login' | 'forgot' | 'reset';

const LoginPage: React.FC = () => {
    const { login, isLoading, sessionMessage, clearSessionMessage, forgotPassword, resetPassword } = useAuth();
    const toast = useToast();
    const { t } = useTranslation();
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [mode, setMode] = useState<PageMode>('login');
    const [recoveryCode, setRecoveryCode] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [recoveryStep, setRecoveryStep] = useState<'code' | 'newPassword'>('code');

    const canSubmit = username.trim().length > 0 && password.trim().length > 0;

    const handleSubmit = async (event: React.FormEvent) => {
        event.preventDefault();
        clearSessionMessage();
        setError('');
        try {
            const loggedInUser = await login(username, password);
            if (loggedInUser?.mustChangePassword) {
                toast.warning(t('errors.api.mustChangePassword', 'يجب تغيير كلمة المرور قبل المتابعة.'));
            } else {
                toast.success(t('toast.auth.loginSuccess'));
            }
        } catch (err: any) {
            const message = err?.message || t('errors.auth.loginFailed');
            setError(message);
            toast.error(message);
        }
    };

    const handleForgotPassword = async () => {
        setError('');
        const normalizedUsername = username.trim();
        if (!normalizedUsername) {
            const message = t('common.login.usernameRequired', 'أدخل اسم المستخدم أولاً.');
            setError(message);
            toast.error(message);
            return;
        }
        try {
            await forgotPassword(normalizedUsername, recoveryCode);
            setRecoveryStep('newPassword');
            toast.success(t('common.login.recoveryCodeVerified', 'تم التحقق من الرمز.'));
        } catch (err: any) {
            setError(err?.message || 'فشل التحقق.');
            toast.error(err?.message || 'فشل التحقق.');
        }
    };

    const handleResetPassword = async () => {
        setError('');
        if (newPassword !== confirmPassword) {
            const msg = t('common.login.passwordsDoNotMatch', 'كلمتا المرور غير متطابقتين.');
            setError(msg);
            toast.error(msg);
            return;
        }
        try {
            await resetPassword(username, recoveryCode, newPassword);
            toast.success(t('common.login.passwordResetSuccess', 'تم إعادة تعيين كلمة المرور بنجاح.'));
            setMode('login');
            setRecoveryCode('');
            setNewPassword('');
            setConfirmPassword('');
            setRecoveryStep('code');
            setPassword('');
        } catch (err: any) {
            setError(err?.message || 'فشل إعادة تعيين كلمة المرور.');
            toast.error(err?.message || 'فشل إعادة تعيين كلمة المرور.');
        }
    };

    if (mode === 'forgot' || mode === 'reset') {
        return (
            <div className="login-page">
                <PageHeader
                    title={t('common.login.forgotPassword', 'استرجاع كلمة المرور')}
                    subtitle={t('common.login.forgotPasswordSubtitle', 'أدخل رمز الاسترجاع المرسل من المدير')}
                    backButton={
                        <Button size="sm" variant="ghost" onClick={() => { setMode('login'); setRecoveryStep('code'); setError(''); }}>
                            {t('common.back', 'رجوع')}
                        </Button>
                    }
                />
                <Card className="login-card" padding="lg">
                    <CardHeader>
                        <CardTitle>
                            {recoveryStep === 'code'
                                ? t('common.login.enterRecoveryCode', 'إدخال رمز الاسترجاع')
                                : t('common.login.enterNewPassword', 'إدخال كلمة مرور جديدة')}
                        </CardTitle>
                    </CardHeader>
                    <CardContent>
                        <form className="login-form" onSubmit={(e) => {
                            e.preventDefault();
                            if (recoveryStep === 'code') handleForgotPassword();
                            else handleResetPassword();
                        }}>
                            <Input
                                label={t('common.login.username')}
                                value={username}
                                onChange={(event) => setUsername(event.target.value)}
                                autoComplete="username"
                                placeholder={t('common.login.usernamePlaceholder')}
                            />
                            {recoveryStep === 'code' ? (
                                <Input
                                    label={t('common.login.recoveryCode', 'رمز الاسترجاع')}
                                    value={recoveryCode}
                                    onChange={(event) => setRecoveryCode(event.target.value)}
                                    placeholder="XXXX-XXXX"
                                    dir="ltr"
                                />
                            ) : (
                                <>
                                    <Input
                                        label={t('common.login.newPassword', 'كلمة المرور الجديدة')}
                                        type="password"
                                        value={newPassword}
                                        onChange={(event) => setNewPassword(event.target.value)}
                                        autoComplete="new-password"
                                        placeholder={t('common.login.passwordPlaceholder')}
                                    />
                                    <Input
                                        label={t('common.login.confirmPassword', 'تأكيد كلمة المرور')}
                                        type="password"
                                        value={confirmPassword}
                                        onChange={(event) => setConfirmPassword(event.target.value)}
                                        autoComplete="new-password"
                                        placeholder={t('common.login.passwordPlaceholder')}
                                    />
                                </>
                            )}
                            {error && <div className="login-error">{error}</div>}
                            <Button type="submit" size="lg" isLoading={isLoading}>
                                {recoveryStep === 'code'
                                    ? t('common.login.verify', 'تحقق')
                                    : t('common.login.resetPassword', 'إعادة تعيين')}
                            </Button>
                        </form>
                    </CardContent>
                </Card>
            </div>
        );
    }

    return (
        <div className="login-page">
            <PageHeader
                title={t('common.login.title')}
                subtitle={t('common.login.subtitle')}
                backButton={<BackButton />}
            />
            <Card className="login-card" padding="lg">
                <CardHeader>
                    <CardTitle>{t('common.login.cardTitle')}</CardTitle>
                </CardHeader>
                <CardContent>
                    <form className="login-form" onSubmit={handleSubmit}>
                        <Input
                            label={t('common.login.username')}
                            value={username}
                            onChange={(event) => setUsername(event.target.value)}
                            autoComplete="username"
                            placeholder={t('common.login.usernamePlaceholder')}
                        />
                        <Input
                            label={t('common.login.password')}
                            type="password"
                            value={password}
                            onChange={(event) => setPassword(event.target.value)}
                            autoComplete="current-password"
                            placeholder={t('common.login.passwordPlaceholder')}
                        />
                        {sessionMessage && <div className="login-error">{sessionMessage}</div>}
                        {error && <div className="login-error">{error}</div>}
                        <Button type="submit" size="lg" isLoading={isLoading} disabled={!canSubmit}>
                            {t('common.login.signIn')}
                        </Button>
                    </form>
                    <div className="login-forgot">
                        <button
                            type="button"
                            onClick={() => { setMode('forgot'); setError(''); }}
                        >
                            {t('common.login.forgotPasswordLink', 'نسيت كلمة المرور؟')}
                        </button>
                    </div>
                </CardContent>
            </Card>
        </div>
    );
};

export default LoginPage;
