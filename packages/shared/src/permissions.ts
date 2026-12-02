export const PERMISSIONS = {
    // POS
    POS_SALE: 'POS.Sale',
    POS_VOID: 'POS.Void',
    POS_DISCOUNT: 'POS.Discount',
    POS_CLOSE_SESSION: 'POS.CloseSession',
    POS_SESSION_VIEW_ALL: 'POS.SessionViewAll',
    POS_SESSION_ADMIN_CLOSE: 'POS.SessionAdminClose',
    POS_RETURNS: 'POS.Returns',
    POS_ORDER_VOID: 'POS.OrderVoid',
    POS_RETURN_CREATE: 'POS.ReturnCreate',
    POS_DELIVERY_COLLECT: 'POS.DeliveryCollect',
    POS_CASH_IN: 'POS.CashIn',
    POS_CASH_OUT: 'POS.CashOut',
    POS_ORDER_PRINT: 'POS.OrderPrint',
    POS_ORDER_REPRINT: 'POS.OrderReprint',
    POS_ORDER_SPLIT: 'POS.OrderSplit',
    POS_ORDER_MERGE: 'POS.OrderMerge',
    POS_ORDER_TRANSFER_TABLE: 'POS.OrderTransferTable',
    POS_COUPON_APPLY: 'POS.CouponApply',

    // Restaurant Tables
    REST_TABLE_VIEW: 'REST.TableView',
    REST_TABLE_MANAGE: 'REST.TableManage',
    REST_TABLE_OPEN: 'REST.TableOpen',
    REST_TABLE_TRANSFER: 'REST.TableTransfer',
    REST_TABLE_MERGE: 'REST.TableMerge',
    REST_TABLE_CLOSE: 'REST.TableClose',

    // Kitchen Display System
    KDS_VIEW: 'KDS.View',
    KDS_UPDATE: 'KDS.Update',
    KDS_MANAGE_STATIONS: 'KDS.ManageStations',

    // Inventory
    INV_VIEW: 'INV.View',
    INV_ADJUST: 'INV.Adjust',
    INV_TRANSFER: 'INV.Transfer',
    INV_TRANSFER_CROSS_BRANCH: 'INV.TransferCrossBranch',
    INV_PURCHASE: 'INV.Purchase',
    INV_SALES_INV: 'INV.SalesInvoice',
    INV_WASTE_CREATE: 'INV.WasteCreate',
    INV_WASTE_VIEW: 'INV.WasteView',

    // Products
    PRD_VIEW: 'PRD.View',
    PRD_CREATE: 'PRD.Create',
    PRD_EDIT: 'PRD.Edit',

    // Accounting
    ACC_VIEW_COA: 'ACC.ViewCOA',
    ACC_EDIT_COA: 'ACC.EditCOA',
    ACC_CREATE_JOURNAL: 'ACC.CreateJournal',
    ACC_POST_JOURNAL: 'ACC.PostJournal',
    ACC_REVERSE_JOURNAL: 'ACC.ReverseJournal',
    ACC_VIEW_REPORTS: 'ACC.ViewReports',

    // Reporting
    RPT_VIEW: 'RPT.View',
    RPT_WASTE_VIEW: 'RPT.WasteView',
    REPORT_VIEW_DASHBOARD: 'REPORT.ViewDashboard',
    REPORT_VIEW_SALES: 'REPORT.ViewSales',

    // Settings / Administration
    SET_MANAGE_PRINTERS: 'SET.ManagePrinters',
    SET_MANAGE_SETTINGS: 'SET.ManageSettings',
    SET_MANAGE_USERS: 'SET.ManageUsers',
    SET_MANAGE_ROLES: 'SET.ManageRoles',
    SET_VIEW_AUDIT: 'SET.ViewAudit',
    SET_MANAGE_DISCOUNTS: 'SET.ManageDiscounts',
    INSIGHTS_REVIEW: 'INSIGHTS.Review',

    // Printing
    PRINTING_MANAGE: 'PRINTING.Manage',
    PRINTER_TEST: 'PRINTER.Test',
    LAN_MANAGE_DEVICES: 'LAN.ManageDevices',
    LAN_MAINTENANCE: 'LAN.Maintenance',

    // Manager Approval
    MANAGER_APPROVAL: 'MANAGER.Approval',
    POS_SESSION_CLOSE_APPROVE: 'POS.SessionCloseApprove',
    POS_RETURN_APPROVE: 'POS.ReturnApprove',
    POS_ORDER_VOID_APPROVE: 'POS.OrderVoidApprove',
    POS_REPRINT_APPROVE: 'POS.ReprintApprove',
    POS_DISCOUNT_APPROVE: 'POS.DiscountApprove',
    POS_CASH_OUT_APPROVE: 'POS.CashOutApprove',

    // Delivery Couriers
    DELIVERY_COURIER_VIEW: 'DELIVERY_COURIER_VIEW',
    DELIVERY_COURIER_CREATE: 'DELIVERY_COURIER_CREATE',
    DELIVERY_COURIER_UPDATE: 'DELIVERY_COURIER_UPDATE',
    DELIVERY_COURIER_REPORT: 'DELIVERY_COURIER_REPORT',
    DELIVERY_COURIER_COMMISSION_PAY: 'DELIVERY_COURIER_COMMISSION_PAY',

    // POS Layout Builder
    POS_LAYOUT_VIEW: 'POS.LayoutView',
    POS_LAYOUT_MANAGE: 'POS.LayoutManage',
    POS_LAYOUT_ASSIGN: 'POS.LayoutAssign',
    POS_LAYOUT_EDIT_LOCKED: 'POS.LayoutEditLocked',
    POS_LAYOUT_RESET: 'POS.LayoutReset',

    // Backup & Recovery
    BACKUP_VIEW: 'BACKUP.View',
    BACKUP_CREATE: 'BACKUP.Create',
    BACKUP_RESTORE: 'BACKUP.Restore',
    BACKUP_DELETE: 'BACKUP.Delete',
    BACKUP_CONFIGURE: 'BACKUP.Configure'
} as const;

export type PermissionCode = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

/**
 * User-facing Arabic names for the permission catalog. Permission codes remain
 * stable technical identifiers and must never be used as labels in the UI.
 */
export const ARABIC_PERMISSION_LABELS: Record<PermissionCode, string> = {
    [PERMISSIONS.POS_SALE]: 'البيع واستخدام نقطة البيع',
    [PERMISSIONS.POS_VOID]: 'إلغاء عمليات نقطة البيع',
    [PERMISSIONS.POS_DISCOUNT]: 'تطبيق الخصومات',
    [PERMISSIONS.POS_CLOSE_SESSION]: 'إغلاق جلسة الصندوق',
    [PERMISSIONS.POS_SESSION_VIEW_ALL]: 'عرض جميع جلسات الصندوق',
    [PERMISSIONS.POS_SESSION_ADMIN_CLOSE]: 'إغلاق جلسة صندوق لمستخدم آخر',
    [PERMISSIONS.POS_RETURNS]: 'عرض المرتجعات',
    [PERMISSIONS.POS_ORDER_VOID]: 'إلغاء الطلبات',
    [PERMISSIONS.POS_RETURN_CREATE]: 'إنشاء مرتجع',
    [PERMISSIONS.POS_DELIVERY_COLLECT]: 'تحصيل طلبات التوصيل',
    [PERMISSIONS.POS_CASH_IN]: 'إدخال نقد إلى الصندوق',
    [PERMISSIONS.POS_CASH_OUT]: 'صرف نقد من الصندوق',
    [PERMISSIONS.POS_ORDER_PRINT]: 'طباعة الطلب',
    [PERMISSIONS.POS_ORDER_REPRINT]: 'إعادة طباعة الطلب',
    [PERMISSIONS.POS_ORDER_SPLIT]: 'تقسيم الطلب',
    [PERMISSIONS.POS_ORDER_MERGE]: 'دمج الطلبات',
    [PERMISSIONS.POS_ORDER_TRANSFER_TABLE]: 'نقل الطلب بين الطاولات',
    [PERMISSIONS.POS_COUPON_APPLY]: 'تطبيق القسائم',
    [PERMISSIONS.REST_TABLE_VIEW]: 'عرض الطاولات والصالة',
    [PERMISSIONS.REST_TABLE_MANAGE]: 'إدارة الطاولات والصالة',
    [PERMISSIONS.REST_TABLE_OPEN]: 'فتح طاولة',
    [PERMISSIONS.REST_TABLE_TRANSFER]: 'نقل الطاولة',
    [PERMISSIONS.REST_TABLE_MERGE]: 'دمج الطاولات',
    [PERMISSIONS.REST_TABLE_CLOSE]: 'إغلاق الطاولة',
    [PERMISSIONS.KDS_VIEW]: 'عرض شاشة المطبخ',
    [PERMISSIONS.KDS_UPDATE]: 'تحديث حالة طلبات المطبخ',
    [PERMISSIONS.KDS_MANAGE_STATIONS]: 'إدارة محطات المطبخ',
    [PERMISSIONS.INV_VIEW]: 'عرض المخزون',
    [PERMISSIONS.INV_ADJUST]: 'تنفيذ تسويات المخزون',
    [PERMISSIONS.INV_TRANSFER]: 'نقل المخزون بين الفروع',
    [PERMISSIONS.INV_TRANSFER_CROSS_BRANCH]: 'نقل المخزون بين فروع مختلفة للمستخدم',
    [PERMISSIONS.INV_PURCHASE]: 'إدارة فواتير المشتريات',
    [PERMISSIONS.INV_SALES_INV]: 'إدارة فواتير المبيعات',
    [PERMISSIONS.INV_WASTE_CREATE]: 'تسجيل الهدر',
    [PERMISSIONS.INV_WASTE_VIEW]: 'عرض سجلات الهدر',
    [PERMISSIONS.PRD_VIEW]: 'عرض المنتجات',
    [PERMISSIONS.PRD_CREATE]: 'إضافة المنتجات',
    [PERMISSIONS.PRD_EDIT]: 'تعديل المنتجات وترتيبها',
    [PERMISSIONS.ACC_VIEW_COA]: 'عرض دليل الحسابات',
    [PERMISSIONS.ACC_EDIT_COA]: 'تعديل دليل الحسابات',
    [PERMISSIONS.ACC_CREATE_JOURNAL]: 'إنشاء قيد يومية',
    [PERMISSIONS.ACC_POST_JOURNAL]: 'ترحيل قيود اليومية',
    [PERMISSIONS.ACC_REVERSE_JOURNAL]: 'عكس قيود اليومية',
    [PERMISSIONS.ACC_VIEW_REPORTS]: 'عرض التقارير المحاسبية',
    [PERMISSIONS.RPT_VIEW]: 'عرض التقارير',
    [PERMISSIONS.RPT_WASTE_VIEW]: 'عرض تقارير الهدر',
    [PERMISSIONS.REPORT_VIEW_DASHBOARD]: 'عرض لوحة التقارير',
    [PERMISSIONS.REPORT_VIEW_SALES]: 'عرض تقارير المبيعات',
    [PERMISSIONS.SET_MANAGE_PRINTERS]: 'إدارة الطابعات',
    [PERMISSIONS.SET_MANAGE_SETTINGS]: 'إدارة إعدادات النظام',
    [PERMISSIONS.SET_MANAGE_USERS]: 'إدارة المستخدمين',
    [PERMISSIONS.SET_MANAGE_ROLES]: 'إدارة الأدوار والصلاحيات',
    [PERMISSIONS.SET_VIEW_AUDIT]: 'عرض سجل المراجعة',
    [PERMISSIONS.SET_MANAGE_DISCOUNTS]: 'إدارة الخصومات',
    [PERMISSIONS.INSIGHTS_REVIEW]: 'مراجعة واعتماد الاقتراحات الذكية',
    [PERMISSIONS.PRINTING_MANAGE]: 'إدارة نظام الطباعة',
    [PERMISSIONS.PRINTER_TEST]: 'اختبار الطابعات',
    [PERMISSIONS.LAN_MANAGE_DEVICES]: 'إدارة محطات الشبكة وربطها',
    [PERMISSIONS.LAN_MAINTENANCE]: 'إدارة صيانة خادم المطعم',
    [PERMISSIONS.MANAGER_APPROVAL]: 'منح موافقات المدير',
    [PERMISSIONS.POS_SESSION_CLOSE_APPROVE]: 'الموافقة على إغلاق الجلسة',
    [PERMISSIONS.POS_RETURN_APPROVE]: 'الموافقة على المرتجعات',
    [PERMISSIONS.POS_ORDER_VOID_APPROVE]: 'الموافقة على إلغاء الطلب',
    [PERMISSIONS.POS_REPRINT_APPROVE]: 'الموافقة على إعادة الطباعة',
    [PERMISSIONS.POS_DISCOUNT_APPROVE]: 'الموافقة على الخصم',
    [PERMISSIONS.POS_CASH_OUT_APPROVE]: 'الموافقة على صرف النقد',
    [PERMISSIONS.DELIVERY_COURIER_VIEW]: 'عرض مندوبي التوصيل',
    [PERMISSIONS.DELIVERY_COURIER_CREATE]: 'إضافة مندوبي التوصيل',
    [PERMISSIONS.DELIVERY_COURIER_UPDATE]: 'تعديل مندوبي التوصيل',
    [PERMISSIONS.DELIVERY_COURIER_REPORT]: 'عرض تقارير مندوبي التوصيل',
    [PERMISSIONS.DELIVERY_COURIER_COMMISSION_PAY]: 'دفع عمولات مندوبي التوصيل',
    [PERMISSIONS.POS_LAYOUT_VIEW]: 'عرض تخطيط نقطة البيع',
    [PERMISSIONS.POS_LAYOUT_MANAGE]: 'إدارة تخطيط نقطة البيع',
    [PERMISSIONS.POS_LAYOUT_ASSIGN]: 'تعيين تخطيط نقطة البيع',
    [PERMISSIONS.POS_LAYOUT_EDIT_LOCKED]: 'تعديل التخطيط المقفل',
    [PERMISSIONS.POS_LAYOUT_RESET]: 'إعادة ضبط تخطيط نقطة البيع',
    [PERMISSIONS.BACKUP_VIEW]: 'عرض النسخ الاحتياطية',
    [PERMISSIONS.BACKUP_CREATE]: 'إنشاء نسخة احتياطية',
    [PERMISSIONS.BACKUP_RESTORE]: 'استعادة نسخة احتياطية',
    [PERMISSIONS.BACKUP_DELETE]: 'حذف نسخة احتياطية',
    [PERMISSIONS.BACKUP_CONFIGURE]: 'إعدادات النسخ الاحتياطي'
};

export const ARABIC_ROLE_LABELS: Record<string, string> = {
    admin: 'مدير النظام',
    cashier: 'أمين الصندوق',
    supervisor: 'مشرف نقطة البيع',
    accountant: 'محاسب',
    kitchen: 'موظف المطبخ'
};

export const ARABIC_ROLE_DESCRIPTIONS: Record<string, string> = {
    admin: 'وصول كامل إلى جميع أقسام النظام',
    cashier: 'عمليات البيع الأساسية وإدارة الطلبات',
    supervisor: 'إدارة نقطة البيع والموافقات التشغيلية',
    accountant: 'التقارير المالية والقيود المحاسبية',
    kitchen: 'متابعة طلبات المطبخ وتحديث حالتها'
};

export const ROLE_PRESETS = {
    ADMIN: {
        name: ARABIC_ROLE_LABELS.admin,
        description: ARABIC_ROLE_DESCRIPTIONS.admin,
        permissions: Object.values(PERMISSIONS)
    },
    CASHIER: {
        name: ARABIC_ROLE_LABELS.cashier,
        description: ARABIC_ROLE_DESCRIPTIONS.cashier,
        permissions: [
            PERMISSIONS.POS_SALE,
            PERMISSIONS.POS_CLOSE_SESSION,
            PERMISSIONS.POS_DELIVERY_COLLECT,
            PERMISSIONS.POS_ORDER_PRINT,
            PERMISSIONS.POS_ORDER_TRANSFER_TABLE,
            PERMISSIONS.POS_COUPON_APPLY,
            PERMISSIONS.REST_TABLE_VIEW,
            PERMISSIONS.REST_TABLE_OPEN,
            PERMISSIONS.REST_TABLE_CLOSE,
            PERMISSIONS.REST_TABLE_TRANSFER,
            PERMISSIONS.REST_TABLE_MERGE,
            PERMISSIONS.POS_ORDER_SPLIT,
            PERMISSIONS.POS_ORDER_MERGE,
            PERMISSIONS.POS_CASH_IN,
            PERMISSIONS.POS_CASH_OUT,
            PERMISSIONS.POS_DISCOUNT,
            PERMISSIONS.POS_VOID,
            PERMISSIONS.PRD_VIEW,
            PERMISSIONS.DELIVERY_COURIER_VIEW,
            PERMISSIONS.DELIVERY_COURIER_CREATE
        ]
    },
    SUPERVISOR: {
        name: ARABIC_ROLE_LABELS.supervisor,
        description: ARABIC_ROLE_DESCRIPTIONS.supervisor,
        permissions: [
            PERMISSIONS.POS_SALE,
            PERMISSIONS.POS_VOID,
            PERMISSIONS.POS_DISCOUNT,
            PERMISSIONS.POS_CLOSE_SESSION,
            PERMISSIONS.POS_SESSION_VIEW_ALL,
            PERMISSIONS.POS_SESSION_ADMIN_CLOSE,
            PERMISSIONS.POS_RETURNS,
            PERMISSIONS.POS_ORDER_VOID,
            PERMISSIONS.POS_RETURN_CREATE,
            PERMISSIONS.POS_DELIVERY_COLLECT,
            PERMISSIONS.POS_CASH_IN,
            PERMISSIONS.POS_CASH_OUT,
            PERMISSIONS.POS_ORDER_SPLIT,
            PERMISSIONS.POS_ORDER_MERGE,
            PERMISSIONS.POS_ORDER_TRANSFER_TABLE,
            PERMISSIONS.POS_COUPON_APPLY,
            PERMISSIONS.INV_VIEW,
            PERMISSIONS.INV_WASTE_CREATE,
            PERMISSIONS.INV_WASTE_VIEW,
            PERMISSIONS.PRD_VIEW,
            PERMISSIONS.MANAGER_APPROVAL,
            PERMISSIONS.POS_SESSION_CLOSE_APPROVE,
            PERMISSIONS.POS_RETURN_APPROVE,
            PERMISSIONS.POS_ORDER_VOID_APPROVE,
            PERMISSIONS.POS_REPRINT_APPROVE,
            PERMISSIONS.POS_DISCOUNT_APPROVE,
            PERMISSIONS.POS_CASH_OUT_APPROVE,
            PERMISSIONS.POS_ORDER_PRINT,
            PERMISSIONS.POS_ORDER_REPRINT,
            PERMISSIONS.REST_TABLE_VIEW,
            PERMISSIONS.REST_TABLE_OPEN,
            PERMISSIONS.REST_TABLE_CLOSE,
            PERMISSIONS.REST_TABLE_TRANSFER,
            PERMISSIONS.REST_TABLE_MERGE,
            PERMISSIONS.KDS_VIEW,
            PERMISSIONS.KDS_UPDATE,
            PERMISSIONS.KDS_MANAGE_STATIONS,
            PERMISSIONS.RPT_WASTE_VIEW,
            PERMISSIONS.SET_MANAGE_DISCOUNTS,
            PERMISSIONS.DELIVERY_COURIER_VIEW,
            PERMISSIONS.DELIVERY_COURIER_CREATE,
            PERMISSIONS.DELIVERY_COURIER_UPDATE,
            PERMISSIONS.DELIVERY_COURIER_REPORT,
            PERMISSIONS.POS_LAYOUT_VIEW,
            PERMISSIONS.POS_LAYOUT_MANAGE,
            PERMISSIONS.POS_LAYOUT_ASSIGN,
            PERMISSIONS.SET_MANAGE_PRINTERS,
            PERMISSIONS.PRINTING_MANAGE,
            PERMISSIONS.PRINTER_TEST,
            PERMISSIONS.LAN_MANAGE_DEVICES
        ]
    },
    ACCOUNTANT: {
        name: ARABIC_ROLE_LABELS.accountant,
        description: ARABIC_ROLE_DESCRIPTIONS.accountant,
        permissions: [
            PERMISSIONS.ACC_VIEW_COA,
            PERMISSIONS.ACC_CREATE_JOURNAL,
            PERMISSIONS.ACC_POST_JOURNAL,
            PERMISSIONS.ACC_REVERSE_JOURNAL,
            PERMISSIONS.ACC_VIEW_REPORTS,
            PERMISSIONS.RPT_VIEW,
            PERMISSIONS.RPT_WASTE_VIEW,
            PERMISSIONS.INV_VIEW,
            PERMISSIONS.INV_WASTE_VIEW,
            PERMISSIONS.INV_PURCHASE,
            PERMISSIONS.INV_SALES_INV,
            PERMISSIONS.DELIVERY_COURIER_REPORT
        ]
    },
    KITCHEN: {
        name: ARABIC_ROLE_LABELS.kitchen,
        description: ARABIC_ROLE_DESCRIPTIONS.kitchen,
        permissions: [
            PERMISSIONS.KDS_VIEW,
            PERMISSIONS.KDS_UPDATE
        ]
    }
};
