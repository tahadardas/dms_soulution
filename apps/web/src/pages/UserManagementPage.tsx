import React, { useEffect, useMemo, useState } from 'react';
import {
    Button, Card, CardContent, CardHeader, Input, Modal, PageHeader,
    Select, StatusBadge, Table, useToast, useConfirmDialog, type Column
} from '@dms/ui';
import { useApi } from '../hooks/useApi';
import { useTranslation } from 'react-i18next';
import { BackButton } from '../components/BackButton';
import {
    ARABIC_PERMISSION_LABELS,
    ARABIC_ROLE_LABELS,
    type PermissionCode
} from '../lib/permissions';
import './UserManagementPage.css';

interface User {
    id: number;
    username: string;
    role_id: string;
    branch_id: number | null;
    created_at: string;
    settings: Record<string, unknown>;
    is_active: number;
    effective_permissions: string[];
    has_custom_permissions: boolean;
}

interface Role {
    id: string;
    name: string;
    description: string;
    permissions: string[];
}

interface PermissionItem {
    code: string;
    description?: string | null;
}

interface UserForm {
    username: string;
    password: string;
    role_id: string;
    branch_id: string | number;
    is_active: boolean;
    custom_permissions: boolean;
    permissions: string[];
}

const EMPTY_FORM: UserForm = {
    username: '', password: '', role_id: '', branch_id: '',
    is_active: true, custom_permissions: false, permissions: []
};

const permissionGroup = (code: string) => {
    if (code.startsWith('POS.')) return 'نقطة البيع';
    if (code.startsWith('REST.')) return 'الطاولات والصالة';
    if (code.startsWith('KDS.')) return 'المطبخ';
    if (code.startsWith('INV.')) return 'المخزون';
    if (code.startsWith('PRD.')) return 'المنتجات';
    if (code.startsWith('ACC.')) return 'المحاسبة';
    if (code.startsWith('RPT.') || code.startsWith('REPORT.')) return 'التقارير';
    if (code.startsWith('PRINT') || code.startsWith('PRINTER')) return 'الطباعة';
    if (code.startsWith('DELIVERY')) return 'التوصيل';
    if (code.startsWith('SET.')) return 'الإدارة والإعدادات';
    if (code.startsWith('MANAGER.') || code.includes('Approve')) return 'موافقات المدير';
    return 'صلاحيات أخرى';
};

const permissionArabicLabel = (code: string, fallback?: string | null) =>
    ARABIC_PERMISSION_LABELS[code as PermissionCode]
    || (fallback && /[\u0600-\u06ff]/.test(fallback) ? fallback : 'صلاحية نظام إضافية');

const roleArabicLabel = (roleId: string, fallback?: string | null) =>
    ARABIC_ROLE_LABELS[roleId] || fallback || 'دور مستخدم';

const branchArabicLabel = (name?: string | null) =>
    name === 'Main Branch' ? 'الفرع الرئيسي' : (name || 'فرع غير مسمى');

const UserManagementPage: React.FC = () => {
    const { t } = useTranslation();
    const api = useApi();
    const toast = useToast();
    const { confirm, confirmationDialog } = useConfirmDialog();
    const [users, setUsers] = useState<User[]>([]);
    const [roles, setRoles] = useState<Role[]>([]);
    const [permissions, setPermissions] = useState<PermissionItem[]>([]);
    const [branches, setBranches] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [searchTerm, setSearchTerm] = useState('');
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const [editingUser, setEditingUser] = useState<User | null>(null);
    const [formData, setFormData] = useState<UserForm>(EMPTY_FORM);

    const fetchData = async () => {
        try {
            const [userRows, roleRows, branchRows, permissionRows] = await Promise.all([
                api<User[]>('/users'), api<Role[]>('/users/roles'), api<{ items: any[] }>('/branches'),
                api<{ items: PermissionItem[] }>('/users/permissions')
            ]);
            setUsers(userRows || []);
            setRoles(roleRows || []);
            setBranches(branchRows.items || []);
            setPermissions(permissionRows.items || []);
        } catch (err: any) {
            toast.error(err?.message || t('errors.users.fetchFailed'));
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => { void fetchData(); }, []);

    const rolePermissions = (roleId: string) => roles.find(role => role.id === roleId)?.permissions || [];

    const handleOpenAddModal = () => {
        const role = roles.find(item => item.id === 'cashier') || roles.find(item => item.id !== 'admin') || roles[0];
        setEditingUser(null);
        setFormData({ ...EMPTY_FORM, role_id: role?.id || '', permissions: role?.permissions || [] });
        setIsModalOpen(true);
    };

    const handleOpenEditModal = (user: User) => {
        setEditingUser(user);
        setFormData({
            username: user.username, password: '', role_id: user.role_id,
            branch_id: user.branch_id || '', is_active: Number(user.is_active) !== 0,
            custom_permissions: user.has_custom_permissions,
            permissions: user.effective_permissions || rolePermissions(user.role_id)
        });
        setIsModalOpen(true);
    };

    const handleRoleChange = (roleId: string) => {
        setFormData(previous => ({
            ...previous,
            role_id: roleId,
            custom_permissions: roleId === 'admin' ? false : previous.custom_permissions,
            permissions: previous.custom_permissions && roleId !== 'admin' ? previous.permissions : rolePermissions(roleId)
        }));
    };

    const togglePermission = (code: string) => {
        setFormData(previous => ({
            ...previous,
            permissions: previous.permissions.includes(code)
                ? previous.permissions.filter(item => item !== code)
                : [...previous.permissions, code]
        }));
    };

    const handleSubmit = async () => {
        if (!formData.username.trim()) return toast.error(t('settings.users.usernameRequired', 'اسم المستخدم مطلوب'));
        if (!editingUser && !formData.password.trim()) return toast.error(t('settings.users.passwordRequired', 'كلمة المرور مطلوبة'));
        setIsSaving(true);
        try {
            const payload = {
                username: formData.username.trim(), role_id: formData.role_id,
                branch_id: formData.branch_id === '' ? null : Number(formData.branch_id),
                is_active: formData.is_active,
                ...(formData.password.trim() ? { password: formData.password } : {})
            };
            let userId = editingUser?.id;
            if (editingUser) {
                await api(`/users/${editingUser.id}`, { method: 'PUT', body: JSON.stringify(payload) });
            } else {
                const created = await api<{ id: number }>('/users', { method: 'POST', body: JSON.stringify(payload) });
                userId = Number(created.id);
            }
            if (!userId) throw new Error('تعذر تحديد المستخدم بعد الحفظ.');
            await api(`/users/${userId}/permissions`, {
                method: 'PUT',
                body: JSON.stringify({ permissions: formData.custom_permissions ? formData.permissions : null })
            });
            toast.success(editingUser ? t('toast.users.updated') : t('toast.users.created'));
            setIsModalOpen(false);
            await fetchData();
        } catch (err: any) {
            toast.error(err?.message || t('errors.users.saveFailed'));
        } finally {
            setIsSaving(false);
        }
    };

    const handleDelete = async (user: User) => {
        if (!await confirm({
            title: t('common.delete'),
            message: t('common.confirmDelete', 'هل تريد حذف هذا المستخدم؟'),
            confirmLabel: t('common.delete'),
            cancelLabel: t('common.cancel'),
            destructive: true
        })) return;
        try {
            await api(`/users/${user.id}`, { method: 'DELETE' });
            toast.success(t('toast.users.deleted'));
            await fetchData();
        } catch (err: any) {
            toast.error(err?.message || t('errors.users.deleteFailed'));
        }
    };

    const groupedPermissions = useMemo(() => {
        const groups = new Map<string, PermissionItem[]>();
        for (const permission of permissions) {
            const group = permissionGroup(permission.code);
            groups.set(group, [...(groups.get(group) || []), permission]);
        }
        return Array.from(groups.entries());
    }, [permissions]);

    const filteredUsers = users.filter(user => {
        const normalizedSearch = searchTerm.trim().toLocaleLowerCase('ar');
        const role = roles.find(item => item.id === user.role_id);
        return user.username.toLocaleLowerCase('ar').includes(normalizedSearch)
            || roleArabicLabel(user.role_id, role?.name).toLocaleLowerCase('ar').includes(normalizedSearch);
    });

    const columns: Column<User>[] = useMemo(() => [
        { header: t('settings.users.username'), accessorKey: 'username', cell: row => <strong>{row.username}</strong> },
        { header: t('settings.users.role'), accessorKey: 'role_id', cell: row => <StatusBadge variant="info" size="sm">{roleArabicLabel(row.role_id, roles.find(role => role.id === row.role_id)?.name)}</StatusBadge> },
        { header: t('settings.users.branch'), accessorKey: 'branch_id', cell: row => row.branch_id ? branchArabicLabel(branches.find(branch => branch.id === row.branch_id)?.name) : t('settings.users.allBranches') },
        { header: 'الوصول', cell: row => <span className="user-access-summary">{row.role_id === 'admin' ? 'كامل' : row.has_custom_permissions ? `مخصص · ${row.effective_permissions.length}` : `حسب الدور · ${row.effective_permissions.length}`}</span> },
        { header: 'الحالة', accessorKey: 'is_active', cell: row => <StatusBadge variant={Number(row.is_active) !== 0 ? 'success' : 'danger'} size="sm">{Number(row.is_active) !== 0 ? 'نشط' : 'موقوف'}</StatusBadge> },
        { header: t('common.actions'), cell: row => <div className="user-actions"><Button variant="ghost" size="sm" onClick={() => handleOpenEditModal(row)}>{t('common.edit')}</Button><Button variant="danger" size="sm" onClick={() => handleDelete(row)}>{t('common.delete')}</Button></div> }
    ], [branches, roles, t]);

    const isAdminRole = formData.role_id === 'admin';

    return (
        <div className="users-page">
            {confirmationDialog}
            <PageHeader title={t('settings.users.title')} subtitle="إدارة الحسابات والصلاحيات والتبويبات التي تظهر لكل مستخدم" backButton={<BackButton />} actions={<Button variant="primary" onClick={handleOpenAddModal}>＋ {t('settings.users.addUser')}</Button>} />
            <Card><CardHeader><Input placeholder={t('common.search')} value={searchTerm} onChange={event => setSearchTerm(event.target.value)} /></CardHeader><CardContent><Table data={filteredUsers} columns={columns} isLoading={loading} /></CardContent></Card>

            <Modal isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} title={editingUser ? t('settings.users.editUser') : t('settings.users.addUser')} footer={<div className="user-modal__footer"><Button variant="secondary" onClick={() => setIsModalOpen(false)}>{t('common.cancel')}</Button><Button variant="primary" onClick={handleSubmit} disabled={isSaving}>{isSaving ? 'جاري الحفظ...' : t('common.save')}</Button></div>}>
                <div className="user-form">
                    <div className="user-form__grid">
                        <Input label={t('settings.users.username')} required autoComplete="off" value={formData.username} onChange={event => setFormData(previous => ({ ...previous, username: event.target.value }))} />
                        <Input label={t('settings.users.password')} type="password" autoComplete="new-password" placeholder={editingUser ? t('settings.users.leaveBlankToKeep') : ''} required={!editingUser} value={formData.password} onChange={event => setFormData(previous => ({ ...previous, password: event.target.value }))} />
                        <Select label={t('settings.users.role')} required value={formData.role_id} onChange={event => handleRoleChange(event.target.value)}>{roles.map(role => <option key={role.id} value={role.id}>{roleArabicLabel(role.id, role.name)}</option>)}</Select>
                        <Select label={t('settings.users.branch')} value={formData.branch_id} onChange={event => setFormData(previous => ({ ...previous, branch_id: event.target.value }))}><option value="">{t('settings.users.allBranches')}</option>{branches.map(branch => <option key={branch.id} value={branch.id}>{branchArabicLabel(branch.name)}</option>)}</Select>
                    </div>

                    <label className="user-form__switch"><input type="checkbox" checked={formData.is_active} onChange={event => setFormData(previous => ({ ...previous, is_active: event.target.checked }))} /><span><strong>الحساب نشط</strong><small>إيقافه يمنع تسجيل الدخول ويلغي الجلسات الحالية.</small></span></label>
                    <label className={`user-form__switch ${isAdminRole ? 'is-disabled' : ''}`}><input type="checkbox" disabled={isAdminRole} checked={formData.custom_permissions} onChange={event => setFormData(previous => ({ ...previous, custom_permissions: event.target.checked, permissions: event.target.checked ? previous.permissions : rolePermissions(previous.role_id) }))} /><span><strong>تخصيص الصلاحيات والتبويبات لهذا المستخدم</strong><small>{isAdminRole ? 'حساب المدير الكامل يحتفظ بجميع الصلاحيات للحماية من فقدان الوصول.' : 'عند التفعيل، لا يرى المستخدم إلا الأقسام التي تمنحها له هنا.'}</small></span></label>

                    {formData.custom_permissions && !isAdminRole && (
                        <div className="permission-editor">
                            <div className="permission-editor__summary"><strong>{formData.permissions.length}</strong> صلاحية محددة <Button variant="ghost" size="sm" onClick={() => setFormData(previous => ({ ...previous, permissions: [] }))}>إلغاء تحديد الكل</Button></div>
                            {groupedPermissions.map(([group, items]) => (
                                <section key={group} className="permission-group"><h4>{group}</h4><div className="permission-group__grid">{items.map(permission => <label key={permission.code} className={`permission-option ${formData.permissions.includes(permission.code) ? 'is-selected' : ''}`}><input type="checkbox" checked={formData.permissions.includes(permission.code)} onChange={() => togglePermission(permission.code)} /><span><strong>{permissionArabicLabel(permission.code, permission.description)}</strong></span></label>)}</div></section>
                            ))}
                        </div>
                    )}
                </div>
            </Modal>
        </div>
    );
};

export default UserManagementPage;
