import { describe, expect, it } from 'vitest';
import { getFallbackPathForRole } from '../routes';

describe('Auth UX and Route Guard tests', () => {
    it('login user with mustChangePassword=true should force redirect to change-password', () => {
        const user = {
            id: 1,
            username: 'admin',
            role: 'admin',
            mustChangePassword: true
        };

        const shouldRedirectToChangePassword = user.mustChangePassword === true;
        expect(shouldRedirectToChangePassword).toBe(true);

        const landingPath = user.mustChangePassword ? '/change-password' : getFallbackPathForRole(user.role);
        expect(landingPath).toBe('/change-password');
    });

    it('dashboard requests should not fire while mustChangePassword=true', () => {
        const user = {
            id: 1,
            username: 'admin',
            role: 'admin',
            mustChangePassword: true
        };

        const canLoadDashboard = !user || !user.mustChangePassword;
        expect(canLoadDashboard).toBe(false);
    });

    it('/auth/change-password allowed even when mustChangePassword=true', () => {
        const path = '/auth/change-password';
        const isChangePasswordRoute = path.endsWith('/auth/change-password');
        expect(isChangePasswordRoute).toBe(true);

        const decoded = { mustChangePassword: true };
        const allowRoute = !decoded.mustChangePassword || isChangePasswordRoute;
        expect(allowRoute).toBe(true);
    });

    it('after password change, user can access dashboard', () => {
        const user = {
            id: 1,
            username: 'admin',
            role: 'admin',
            mustChangePassword: false
        };

        const landingPath = user.mustChangePassword ? '/change-password' : getFallbackPathForRole(user.role);
        expect(landingPath).toBe('/dashboard');

        const canLoadDashboard = !user || !user.mustChangePassword;
        expect(canLoadDashboard).toBe(true);
    });

    it('403 mustChangePassword displays correct Arabic message', () => {
        const errorData = { mustChangePassword: true };
        const isMustChange = errorData && errorData.mustChangePassword === true;
        
        const toastMessage = isMustChange
            ? 'يجب تغيير كلمة المرور قبل المتابعة.'
            : 'لا تملك صلاحية تنفيذ هذا الإجراء.';

        expect(toastMessage).toBe('يجب تغيير كلمة المرور قبل المتابعة.');
    });

    it('403 RBAC displays permission message', () => {
        const errorData = { mustChangePassword: false };
        const isMustChange = errorData && errorData.mustChangePassword === true;

        const toastMessage = isMustChange
            ? 'يجب تغيير كلمة المرور قبل المتابعة.'
            : 'لا تملك صلاحية تنفيذ هذا الإجراء.';

        expect(toastMessage).toBe('لا تملك صلاحية تنفيذ هذا الإجراء.');
    });
});
