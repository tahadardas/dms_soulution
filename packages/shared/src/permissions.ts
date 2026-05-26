export const PERMISSIONS = {
    // POS
    POS_SALE: 'POS.Sale',
    POS_VOID: 'POS.Void',
    POS_DISCOUNT: 'POS.Discount',
    POS_CLOSE_SESSION: 'POS.CloseSession',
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

    // Printing
    PRINTING_MANAGE: 'PRINTING.Manage',
    PRINTER_TEST: 'PRINTER.Test',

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
    DELIVERY_COURIER_COMMISSION_PAY: 'DELIVERY_COURIER_COMMISSION_PAY'
} as const;

export type PermissionCode = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ROLE_PRESETS = {
    ADMIN: {
        name: 'Admin',
        description: 'Full system access',
        permissions: Object.values(PERMISSIONS)
    },
    CASHIER: {
        name: 'Cashier',
        description: 'Standard POS operations',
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
            PERMISSIONS.DELIVERY_COURIER_VIEW,
            PERMISSIONS.DELIVERY_COURIER_CREATE
        ]
    },
    SUPERVISOR: {
        name: 'Supervisor',
        description: 'POS management and overrides',
        permissions: [
            PERMISSIONS.POS_SALE,
            PERMISSIONS.POS_VOID,
            PERMISSIONS.POS_DISCOUNT,
            PERMISSIONS.POS_CLOSE_SESSION,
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
            PERMISSIONS.DELIVERY_COURIER_REPORT
        ]
    },
    ACCOUNTANT: {
        name: 'Accountant',
        description: 'Financial reporting and posting',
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
        name: 'Kitchen',
        description: 'Kitchen display operations',
        permissions: [
            PERMISSIONS.KDS_VIEW,
            PERMISSIONS.KDS_UPDATE
        ]
    }
};
