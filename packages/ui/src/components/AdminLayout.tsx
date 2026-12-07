import React from 'react';
import './AdminLayout.css';

export interface AdminLayoutProps {
    sidebar: React.ReactNode;
    topbar?: React.ReactNode;
    children: React.ReactNode;
    skipToContentLabel?: string;
}

export const AdminLayout: React.FC<AdminLayoutProps> = ({ sidebar, topbar, children, skipToContentLabel = 'تخطي إلى المحتوى الرئيسي' }) => {
    return (
        <div className="dms-admin-layout">
            <a href="#dms-main-content" className="dms-skip-link">{skipToContentLabel}</a>
            {sidebar}
            <div className="dms-admin-layout__main">
                {topbar}
                <main id="dms-main-content" className="dms-admin-layout__content" tabIndex={-1}>
                    {children}
                </main>
            </div>
        </div>
    );
};
