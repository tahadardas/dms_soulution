import type { TFunction } from 'i18next';
import { ApiError, NetworkError } from './api';

type ValidationDetail = { field?: string; code?: string };

const CODE_KEYS: Record<string, string> = {
    BAD_REQUEST: 'errors.api.codes.badRequest',
    UNAUTHORIZED: 'errors.api.codes.unauthorized',
    FORBIDDEN: 'errors.api.codes.forbidden',
    NOT_FOUND: 'errors.api.codes.notFound',
    CONFLICT: 'errors.api.codes.conflict',
    VALIDATION_ERROR: 'errors.api.codes.validation',
    RATE_LIMITED: 'errors.api.codes.rateLimited',
    INTERNAL_ERROR: 'errors.api.codes.serverError',
    SERVICE_UNAVAILABLE: 'errors.api.codes.serviceUnavailable',
    MAINTENANCE_MODE: 'errors.api.codes.maintenance',
    INVOICE_NOT_FOUND: 'errors.api.codes.invoiceNotFound',
    INVOICE_NOT_DRAFT: 'errors.api.codes.invoiceNotDraft',
    DOCUMENT_ALREADY_POSTED: 'errors.api.codes.documentAlreadyPosted',
    PAYMENT_EXCEEDS_OUTSTANDING: 'errors.api.codes.paymentExceedsOutstanding',
    PAYMENT_ACCOUNT_INVALID: 'errors.api.codes.paymentAccountInvalid',
    PAID_INVOICE_RETURN_BLOCKED: 'errors.api.codes.paidInvoiceReturnBlocked',
    REVERSAL_REASON_REQUIRED: 'errors.api.codes.reversalReasonRequired',
    INVOICE_LINES_REQUIRED: 'errors.api.codes.invoiceLinesRequired',
    CUSTOMER_NOT_FOUND: 'errors.api.codes.customerNotFound',
    SUPPLIER_NOT_FOUND: 'errors.api.codes.supplierNotFound',
    BRANCH_NOT_FOUND: 'errors.api.codes.branchNotFound',
    INSUFFICIENT_STOCK: 'errors.api.codes.insufficientStock',
    DUPLICATE_RECORD: 'errors.api.codes.duplicateRecord',
    RELATED_RECORD_INVALID: 'errors.api.codes.relatedRecordInvalid',
    AMOUNT_INVALID: 'errors.api.codes.amountInvalid',
    PRINT_FAILED: 'errors.api.codes.printFailed',
    PRINT_ROUTE_NOT_FOUND: 'errors.api.codes.printRouteNotFound',
    DUPLICATE_REQUEST: 'errors.api.codes.duplicateRequest',
    AUTH_INVALID_CREDENTIALS: 'errors.api.codes.invalidCredentials',
    AUTH_PERMISSION_DENIED: 'errors.api.codes.forbidden',
    NETWORK_UNAVAILABLE: 'errors.api.codes.network',
    SERVER_UNREACHABLE: 'errors.api.codes.network',
    PRINTER_OFFLINE: 'errors.api.codes.printerOffline',
    PRINT_JOB_FAILED: 'errors.api.codes.printFailed',
    STOCK_INSUFFICIENT: 'errors.api.codes.insufficientStock',
    STOCK_CHANGED: 'errors.api.codes.stockChanged',
    DUPLICATE_DOCUMENT_NUMBER: 'errors.api.codes.duplicateDocumentNumber',
    SESSION_ALREADY_CLOSED: 'errors.api.codes.sessionAlreadyClosed',
    CASH_DIFFERENCE_REASON_REQUIRED: 'errors.api.codes.cashDifferenceReasonRequired',
    CASH_DIFFERENCE_MANAGER_REQUIRED: 'errors.api.codes.cashDifferenceManagerRequired',
    PENDING_DELIVERY_BLOCKS_CLOSE: 'errors.api.codes.pendingDeliveryBlocksClose',
    PENDING_DELIVERY_MANAGER_REQUIRED: 'errors.api.codes.pendingDeliveryManagerRequired',
    MANAGER_APPROVAL_REQUIRED: 'errors.api.codes.managerApprovalRequired',
    MANAGER_CREDENTIALS_INVALID: 'errors.api.codes.managerCredentialsInvalid',
    MANAGER_SELF_APPROVAL: 'errors.api.codes.managerSelfApproval',
    MANAGER_NOT_AUTHORIZED: 'errors.api.codes.managerNotAuthorized',
    CASH_AMOUNT_INVALID: 'errors.api.codes.cashAmountInvalid',
    SESSION_ALREADY_OPEN: 'errors.api.codes.sessionAlreadyOpen',
    SESSION_NOT_FOUND: 'errors.api.codes.sessionNotFound',
    SESSION_OWNERSHIP_REQUIRED: 'errors.api.codes.sessionOwnershipRequired',
    SESSION_BRANCH_FORBIDDEN: 'errors.api.codes.sessionBranchForbidden',
    USER_BRANCH_REQUIRED: 'errors.api.codes.userBranchRequired',
    USER_BRANCH_MISMATCH: 'errors.api.codes.userBranchMismatch',
    USER_INACTIVE: 'errors.api.codes.userInactive',
    OPENING_CASH_INVALID: 'errors.api.codes.openingCashInvalid',
    NO_ACTIVE_SESSION: 'errors.api.codes.noActiveSession',
    MAINTENANCE_MODE_REQUIRED: 'errors.api.codes.maintenanceModeRequired',
    TABLE_ALREADY_OCCUPIED: 'errors.api.codes.tableAlreadyOccupied',
    TABLE_NOT_AVAILABLE: 'errors.api.codes.tableNotAvailable',
    TABLE_SESSION_NOT_FOUND: 'errors.api.codes.tableSessionNotFound',
    TABLE_TRANSFER_OCCUPIED: 'errors.api.codes.tableTransferOccupied',
    TABLE_TRANSFER_DISABLED: 'errors.api.codes.tableTransferDisabled',
    TABLE_MERGE_MIN_REQUIRED: 'errors.api.codes.tableMergeMinRequired',
    TABLE_MERGE_TARGET_INVALID: 'errors.api.codes.tableMergeTargetInvalid',
    TABLE_MERGE_ALL_OPEN_REQUIRED: 'errors.api.codes.tableMergeAllOpenRequired',
    TABLE_MERGE_BILLS_REQUIRED: 'errors.api.codes.tableMergeBillsRequired',
    TABLE_ALREADY_HAS_OPEN_ORDER: 'errors.api.codes.tableAlreadyHasOpenOrder',
    TABLE_ARCHIVE_BLOCKED: 'errors.api.codes.tableArchiveBlocked',
    TABLE_CLOSE_UNPAID_CHECK: 'errors.api.codes.tableCloseUnpaidCheck',
    TABLE_NOT_FOUND: 'errors.api.codes.tableNotFound',
    AREA_NOT_FOUND: 'errors.api.codes.areaNotFound',
    TABLE_FIELD_REQUIRED: 'errors.api.codes.tableFieldRequired',
    ORDER_ALREADY_PAID: 'errors.api.codes.orderAlreadyPaid',
    ORDER_EDIT_EXPIRED: 'errors.api.codes.orderEditExpired',
    ORDER_NOT_FOUND: 'errors.api.codes.orderNotFound',
    DISCOUNT_LIMIT_EXCEEDED: 'errors.api.codes.discountLimitExceeded',
    COUPON_INVALID_OR_EXPIRED: 'errors.api.codes.couponInvalidOrExpired',
    COUPON_LIMIT_EXCEEDED: 'errors.api.codes.couponLimitExceeded',
    CASH_MOVEMENT_REASON_REQUIRED: 'errors.api.codes.cashMovementReasonRequired',
    JOURNAL_MIN_LINES_REQUIRED: 'errors.api.codes.journalMinLinesRequired',
    ACCOUNT_NOT_FOUND: 'errors.api.codes.accountNotFound',
    JOURNAL_UNBALANCED: 'errors.api.codes.journalUnbalanced',
    JOURNAL_ALREADY_POSTED: 'errors.api.codes.journalAlreadyPosted',
    FISCAL_YEAR_CLOSED: 'errors.api.codes.fiscalYearClosed',
    WASTE_QUANTITY_INVALID: 'errors.api.codes.wasteQuantityInvalid',
    WASTE_REASON_REQUIRED: 'errors.api.codes.wasteReasonRequired',
    STOCK_TRANSFER_SAME_BRANCH: 'errors.api.codes.stockTransferSameBranch',
    COURIER_NOT_FOUND: 'errors.api.codes.courierNotFound',
    COURIER_ORDER_ALREADY_ASSIGNED: 'errors.api.codes.courierOrderAlreadyAssigned',
    SETTINGS_CATEGORY_FORBIDDEN: 'errors.api.codes.settingsCategoryForbidden',
    SETTINGS_CATEGORY_NOT_FOUND: 'errors.api.codes.settingsCategoryNotFound',
    PASSWORD_WEAK: 'errors.api.codes.passwordWeak',
    LAST_ACTIVE_ADMIN_REQUIRED: 'errors.api.codes.lastActiveAdminRequired',
    PERMISSION_MANAGEMENT_REQUIRED: 'errors.api.codes.permissionManagementRequired',
    ROLE_MANAGEMENT_REQUIRED: 'errors.api.codes.roleManagementRequired',
    ROLE_NOT_FOUND: 'errors.api.codes.roleNotFound',
    SELF_ACCOUNT_MUTATION_FORBIDDEN: 'errors.api.codes.selfAccountMutationForbidden',
    SELF_DELETE_FORBIDDEN: 'errors.api.codes.selfDeleteForbidden',
    SELF_PERMISSION_MUTATION_FORBIDDEN: 'errors.api.codes.selfPermissionMutationForbidden',
    USER_NOT_FOUND: 'errors.api.codes.userNotFound',
    USER_PASSWORD_REQUIRED: 'errors.api.codes.userPasswordRequired',
    WHATSAPP_DISABLED: 'errors.api.codes.whatsappDisabled',
    WHATSAPP_PHONE_REQUIRED: 'errors.api.codes.whatsappPhoneRequired',
    WHATSAPP_PHONE_INVALID: 'errors.api.codes.whatsappPhoneInvalid',
    ORDER_BRANCH_FORBIDDEN: 'errors.api.codes.orderBranchForbidden',
    ORDER_OWNERSHIP_REQUIRED: 'errors.api.codes.orderOwnershipRequired',
    SESSION_STATE_CHANGED: 'errors.api.codes.sessionStateChanged',
    RECOVERY_NOT_CONFIGURED: 'errors.api.codes.recoveryNotConfigured',
    RESTORE_ROLLBACK_FAILED: 'errors.api.codes.restoreRollbackFailed',
    CURRENCY_HISTORICAL_MISMATCH: 'errors.api.codes.currencyHistoricalMismatch',
    PRODUCT_INACTIVE: 'errors.api.codes.productInactive',
    IDEMPOTENCY_OWNERSHIP_REVIEW_REQUIRED: 'errors.api.codes.idempotencyOwnershipReviewRequired',
    OPERATION_UNCERTAIN: 'errors.api.codes.operationUncertain',
    IDEMPOTENCY_SCOPE_MISMATCH: 'errors.api.codes.idempotencyScopeMismatch',
    ORDER_HAS_EXISTING_RETURNS: 'errors.api.codes.orderHasExistingReturns',
    RETURN_PAYMENT_RECONCILIATION_REQUIRED: 'errors.api.codes.returnPaymentReconciliationRequired',
    HISTORICAL_SNAPSHOT_UNAVAILABLE: 'errors.api.codes.historicalSnapshotUnavailable',
    DATABASE_EPOCH_MISMATCH: 'errors.api.codes.databaseEpochMismatch',
    DATABASE_EPOCH_UNVERIFIED: 'errors.api.codes.databaseEpochUnverified',
    DURABLE_OPERATION_STORAGE_UNAVAILABLE: 'errors.api.codes.durableOperationStorageUnavailable',
    OPERATION_ALREADY_SUBMITTING: 'errors.api.codes.operationAlreadySubmitting',
    OPERATION_IN_PROGRESS: 'errors.api.codes.operationInProgress',
    OPERATION_PREVIOUSLY_REJECTED: 'errors.api.codes.operationPreviouslyRejected',
    INVENTORY_LINEAGE_REVIEW_REQUIRED: 'errors.api.codes.inventoryLineageReviewRequired',
    ADMIN_ACCOUNT_PROTECTED: 'errors.api.codes.adminAccountProtected',
    TARGET_PRIVILEGE_EXCEEDS_ACTOR: 'errors.api.codes.targetPrivilegeExceedsActor',
    TARGET_PRIVILEGE_EXCEEDED_ACTOR: 'errors.api.codes.targetPrivilegeExceedsActor',
    BACKUP_PATH_NOT_ALLOWED: 'errors.api.codes.backupPathNotAllowed',
    BACKUP_ARTIFACT_UNVERIFIED: 'errors.api.codes.backupArtifactUnverified',
    JOURNAL_ACCOUNT_BRANCH_MISMATCH: 'errors.api.codes.journalAccountBranchMismatch',
    JOURNAL_SOURCE_FORBIDDEN: 'errors.api.codes.journalSourceForbidden',
    AUTH_SESSION_EPOCH_MISMATCH: 'errors.api.codes.authSessionEpochMismatch',
    PAIRING_RATE_LIMIT_EXCEEDED: 'errors.api.codes.pairingRateLimitExceeded',
    RESTORE_RECOVERY_REQUIRED: 'errors.api.codes.restoreRecoveryRequired',
    JOURNAL_CANCELLED: 'errors.api.codes.journalCancelled',
    SECURE_RANDOM_UNAVAILABLE: 'errors.api.codes.secureRandomUnavailable',
    DATABASE_UPGRADE_REQUIRED: 'errors.api.codes.databaseUpgradeRequired',
    HISTORICAL_ACCOUNT_RECONCILIATION_REQUIRED: 'errors.api.codes.historicalAccountReconciliationRequired',
    OUTBOX_SCOPE_UNVERIFIED: 'errors.api.codes.outboxScopeUnverified',
    WORKSTATION_REPAIRING_REQUIRED: 'errors.api.codes.workstationRepairingRequired'
};

const FIELD_KEYS: Record<string, string> = {
    customer_id: 'errors.api.fields.customer',
    supplier_id: 'errors.api.fields.supplier',
    branch_id: 'errors.api.fields.branch',
    product_id: 'errors.api.fields.product',
    account_id: 'errors.api.fields.account',
    stocktakeId: 'errors.api.fields.stocktake',
    date: 'errors.api.fields.date',
    lines: 'errors.api.fields.lines',
    items: 'errors.api.fields.items',
    quantity: 'errors.api.fields.quantity',
    unit_price: 'errors.api.fields.unitPrice',
    tax_amount: 'errors.api.fields.tax',
    discount_rate: 'errors.api.fields.discount',
    amount: 'errors.api.fields.amount',
    reason: 'errors.api.fields.reason',
    body: 'errors.api.fields.body'
};

const statusKey = (status: number) => CODE_KEYS[`HTTP_${status}`] || ({
    400: 'errors.api.codes.badRequest',
    401: 'errors.api.codes.unauthorized',
    403: 'errors.api.codes.forbidden',
    404: 'errors.api.codes.notFound',
    409: 'errors.api.codes.conflict',
    422: 'errors.api.codes.validation',
    429: 'errors.api.codes.rateLimited',
    500: 'errors.api.codes.serverError'
} as Record<number, string>)[status] || (status >= 500 ? 'errors.api.codes.serverError' : 'errors.api.codes.generic');

function localizedField(field: string | undefined, t: TFunction): string | null {
    if (!field) return null;
    const parts = field.split('.');
    const meaningful = [...parts].reverse().find(part => !/^\d+$/.test(part)) || field;
    return t(FIELD_KEYS[meaningful] || 'errors.api.fields.unknown');
}

export function mapErrorToLocalizedMessage(error: unknown, t: TFunction): string {
    if (error instanceof NetworkError) {
        return t(error.isTimeout ? 'errors.api.codes.timeout' : 'errors.api.codes.network');
    }
    if (!(error instanceof ApiError)) return t('errors.api.codes.generic');

    const hasKnownCode = Boolean(CODE_KEYS[error.code]);
    const key = CODE_KEYS[error.code] || statusKey(error.status);
    let message = t(key);
    if (error.code === 'VALIDATION_ERROR' && Array.isArray(error.details)) {
        const first = (error.details as ValidationDetail[])[0];
        const field = localizedField(first?.field, t);
        if (field) message = t('errors.api.validationField', { field, reason: message });
    }
    // A request reference helps support diagnose server/unknown failures, but is
    // noise for ordinary business validation and previously produced alarming
    // stacks of nearly identical red toasts.
    if (error.requestId && (error.status >= 500 || !hasKnownCode)) {
        message = `${message}\n${t('errors.api.requestReference', { requestId: error.requestId })}`;
    }
    return message;
}
