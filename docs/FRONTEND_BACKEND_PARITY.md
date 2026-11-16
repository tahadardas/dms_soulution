# Frontend–Backend Parity — DMS Restaurant POS

> Generated from the route modules actually registered by `apps/api/src/index.ts`, then augmented by manual tracing through services, permissions, screens and mutation handlers. Run `node scripts/generate-frontend-backend-parity.js` after adding or removing routes.

## Current result

- Registered route-method pairs: **284** (includes `/health`, `/api/health` and `/api/meta`; the production API is under `/api`, while route rows below show the application route path).
- USER_FACING routes: **154**.
- ADMIN_ONLY routes: **109**.
- DESKTOP_INTERNAL routes: **12**.
- INTERNAL_SERVICE routes: **9**.
- Routes with a detected frontend/shared-runtime binding: **242**.
- User/admin routes with no direct frontend binding detected: **28**. These are not automatically defects: detail endpoints, alternate mutations and shared worker routes may be consumed indirectly. The capability matrix below is the reviewed implementation decision.
- Reviewed capabilities: **30** — 22 COMPLETE, 4 PARTIAL, 3 BLOCKED_BY_BACKEND, 1 INTERNAL_NOT_APPLICABLE.

## Reviewed capability matrix

| Capability | Class | Backend route/service | Frontend screen/entry | Status | Evidence / decision |
|---|---|---|---|---|---|
| Authentication and session security | USER_FACING | auth routes | Login / Change Password | COMPLETE | JWT refresh, forced password change and session-only storage are wired. |
| Users, roles and permission overrides | ADMIN_ONLY | users + admin | User Management | COMPLETE | Route and action gates use the same permission catalog. |
| POS sale, notes, add-ons, coupons and order types | USER_FACING | pos + discounts + addons | POS | COMPLETE | Server remains final authority for totals. |
| Split bill by item/quantity | USER_FACING | POST /pos/orders/:orderId/split | Table Board modal | COMPLETE | Discount/fees allocated transactionally; no inventory/KDS duplication. Equal split is not claimed. |
| Merge open bills/tables | USER_FACING | POST /pos/orders/merge | Table Board modal | COMPLETE | Only unpaid open dine-in checks; historical source orders retained. |
| Table lifecycle and open checks | USER_FACING | restaurant table routes | Table Board + POS | PARTIAL | Open/add/delta KDS/transfer/settle/close are wired. Waiter, unsent count and aggregate kitchen state are not modeled by backend. |
| Partial/split tender payment | USER_FACING | No safe endpoint | Hidden | BLOCKED_BY_BACKEND | Backend deliberately supports one-tender full settlement only. |
| Returns, refund allocation and void | USER_FACING | pos returns/void | POS drawers | COMPLETE | Manager approvals and remaining quantities are enforced server-side. |
| KDS tickets/stations/realtime | USER_FACING | kds + realtime | KDS / Kitchen Stations | COMPLETE | Delta tickets prevent re-sending old items. |
| Printing, routes, templates and recovery | ADMIN_ONLY | printing routes | Printing pages | COMPLETE | Desktop worker endpoints remain internal and are not exposed as user actions. |
| Inventory stock/movements/transfers/adjustments | USER_FACING | inventory routes | Inventory pages | COMPLETE | Mutations refresh related views and remain audited. |
| Batch stocktake | USER_FACING | inventory stocktakes | Inventory Stocktake | COMPLETE | Null legacy draft id compatibility fixed; concurrency/reconciliation covered by tests. |
| Purchase invoices/posting/returns | USER_FACING | purchase-invoices | Purchase Invoices | COMPLETE | Supplier selection, raw-material filtering and posting lifecycle are wired. |
| Purchase orders and receiving documents | USER_FACING | No route/model | Hidden | BLOCKED_BY_BACKEND | No distinct purchase-order/GRN lifecycle exists; invoice is not mislabeled as a PO. |
| Suppliers, payments and statements | USER_FACING | suppliers routes | Suppliers / Statement | COMPLETE | Statements include invoice-line detail and payments. |
| Sales invoices and customer ledgers | USER_FACING | sales-invoices/customers | Sales / Customers | COMPLETE | Posting, payments, returns and receipt workflows are exposed. |
| COA, journals, ledger and trial balance | ADMIN_ONLY | accounting routes | Accounting pages | COMPLETE | Posted entries cannot be edited and reversal is permission-gated. |
| P&L, dedicated AR/AP and cash-account reports | ADMIN_ONLY | No dedicated report endpoints | Hidden | BLOCKED_BY_BACKEND | Existing ledgers are not relabeled as missing financial statements. |
| Operational and inventory reports | ADMIN_ONLY | reports routes | Reports pages | PARTIAL | Sales, margins, sessions, inventory and waste exist; product/category/discount/return drill-down reports remain absent. |
| Smart recommendations review | ADMIN_ONLY | insights routes | Smart Recommendations | COMPLETE | Dedicated approval permission, impact preview, validation and audit trail added. |
| Actionable dashboard alerts | ADMIN_ONLY | dashboard + exceptions | Dashboard | PARTIAL | Core KPIs are live; some exception cards still lack entity-level drill-down. |
| POS layout builder | ADMIN_ONLY | pos-layouts | Layout pages | PARTIAL | Validation/templates/station assignment exist; route stays experimental until full drag/drop E2E acceptance. |
| First Run and editable onboarding | ADMIN_ONLY | onboarding routes | First Run / Edit Setup | COMPLETE | Same server settings are reused; CORS mutation methods fixed. |
| Realtime scoped events | INTERNAL_SERVICE | events routes | Shared hook | COMPLETE | Short-lived event ticket; no access JWT in URL. |
| LAN host/workstation runtime | DESKTOP_INTERNAL | lan routes | Device Config / LAN gate | COMPLETE | Host, client and single-PC modes are separated; elevated setup is packaged. |
| Backup/restore lifecycle | ADMIN_ONLY | admin backups | Backup Management | COMPLETE | Data-preserving paths and restore controls are permission-gated. |
| Discount rules and coupons | ADMIN_ONLY | discount routes | Discount Rules | COMPLETE | Validity, usage, customer binding and approval constraints are enforced. |
| Delivery couriers/collection/commission | USER_FACING | delivery routes | POS / Couriers | COMPLETE | Pending orders, collection and commission workflows are exposed. |
| Document metadata and sequences | INTERNAL_SERVICE | documents routes | Consumed by workflows | INTERNAL_NOT_APPLICABLE | No standalone navigation item is appropriate. |
| Settings/navigation/theme | ADMIN_ONLY | settings + user settings | Settings / Sidebar | COMPLETE | Server defaults and per-user UI state are separated. |

## Route module inventory

| Registered module | Routes | Classifications | Bound | No direct binding | Internal |
|---|---:|---|---:|---:|---:|
| auth.ts | 6 | USER_FACING | 5 | 1 | 0 |
| admin.ts | 4 | ADMIN_ONLY | 2 | 2 | 0 |
| pos.routes.ts | 26 | USER_FACING | 22 | 4 | 0 |
| insights.ts | 3 | ADMIN_ONLY | 1 | 2 | 0 |
| user.routes.ts | 8 | ADMIN_ONLY | 8 | 0 | 0 |
| userSettings.routes.ts | 2 | USER_FACING | 2 | 0 | 0 |
| backup.routes.ts | 6 | ADMIN_ONLY | 6 | 0 | 0 |
| invoice.routes.ts | 27 | USER_FACING | 27 | 0 | 0 |
| deliveryCourier.routes.ts | 8 | USER_FACING | 8 | 0 | 0 |
| accounting.routes.ts | 14 | ADMIN_ONLY | 14 | 0 | 0 |
| inventory.routes.ts | 39 | USER_FACING | 37 | 2 | 0 |
| reports.routes.ts | 13 | ADMIN_ONLY | 11 | 2 | 0 |
| branches.routes.ts | 1 | USER_FACING | 1 | 0 | 0 |
| settings.routes.ts | 6 | ADMIN_ONLY | 5 | 1 | 0 |
| documents.routes.ts | 3 | INTERNAL_SERVICE | 0 | 0 | 3 |
| table.routes.ts | 15 | USER_FACING | 13 | 2 | 0 |
| kds.routes.ts | 10 | USER_FACING | 8 | 2 | 0 |
| waste.routes.ts | 3 | USER_FACING | 3 | 0 | 0 |
| discount.routes.ts | 11 | USER_FACING | 9 | 2 | 0 |
| realtime.routes.ts | 3 | INTERNAL_SERVICE | 0 | 0 | 3 |
| posLayout.routes.ts | 13 | ADMIN_ONLY | 13 | 0 | 0 |
| onboarding.routes.ts | 13 | ADMIN_ONLY | 9 | 4 | 0 |
| posAddon.routes.ts | 6 | USER_FACING | 6 | 0 | 0 |
| lan.routes.ts | 10 | DESKTOP_INTERNAL, ADMIN_ONLY | 3 | 2 | 5 |
| printing.routes.ts | 31 | ADMIN_ONLY, DESKTOP_INTERNAL | 22 | 2 | 7 |

## Known gaps that remain intentionally hidden

1. **Partial/split tender settlement:** there is no safe allocation endpoint. The Table Board labels settlement as full single-tender and exposes no decorative partial-payment control.
2. **Purchase orders / receiving notes:** only purchase invoices exist. The UI does not present invoices as purchase orders or GRNs.
3. **Profit & Loss and dedicated AR/AP/cash reports:** no authoritative report contract exists. Existing ledger/trial-balance pages remain available without fabricating statements in React.
4. **Table waiter, unsent-item count and aggregate kitchen status:** these fields are not present on the table-board contract. The current UI shows only supported status, duration, bills, balance and payment state.
5. **Full report catalogue parity:** sales, margins, Z sessions, inventory and waste are live; dedicated product/category/discount/returns/purchasing drill-down reports require backend contracts.
6. **POS Layout Builder:** remains marked experimental in navigation until drag/drop, template recovery and station assignment receive complete Playwright coverage.

## Important completed corrections in this parity pass

- Stocktake start accepts legacy `stocktakeId: null`, current clients omit the key until a draft exists, and the UI prevents empty-catalog submissions with an Arabic explanation.
- Split bill is limited to unpaid open dine-in checks, allocates discount/service/tips transactionally, preserves the exact combined total, remains collectible through the table session and never repeats stock or KDS work.
- Merge bills retains source order history, sums stored financial components, reassigns existing KDS tickets, merges table sessions safely and never creates inventory or revenue again.
- Smart recommendations now have a dedicated approval permission, validated suggested values, a human impact preview, explicit approve/reject actions and audit logging.
- First Run PUT/PATCH/DELETE requests are permitted only through the configured trusted CORS origins.

## Full registered endpoint inventory

The “Frontend binding” column identifies concrete source files containing all static segments of the route. “MISSING” is a discovery signal, not an assertion that a standalone screen is always appropriate. Request schemas are named when the route calls `parseBody`; response schemas are still implicit for many legacy services and remain a documented typing gap.

| Method | Backend route | Class | Required permission | Request schema | Response schema | Frontend API function / screen | Status |
|---|---|---|---|---|---|---|---|
| POST | `/auth/login` | USER_FACING | PUBLIC/AUTH | Body (inline) | Typed/implicit service result | apps/web/src/context/AuthContext.tsx | COMPLETE |
| POST | `/auth/refresh` | USER_FACING | PUBLIC/AUTH | Body (inline) | Typed/implicit service result | apps/web/src/context/AuthContext.tsx | COMPLETE |
| POST | `/auth/change-password` | USER_FACING | PUBLIC/AUTH | Body (inline) | Typed/implicit service result | apps/web/src/context/AuthContext.tsx | COMPLETE |
| POST | `/auth/forgot-password` | USER_FACING | PUBLIC/AUTH | Body (inline) | Typed/implicit service result | apps/web/src/context/AuthContext.tsx | COMPLETE |
| POST | `/auth/reset-password` | USER_FACING | PUBLIC/AUTH | Body (inline) | Typed/implicit service result | apps/web/src/context/AuthContext.tsx | COMPLETE |
| POST | `/auth/logout` | USER_FACING | PUBLIC/AUTH | — | Typed/implicit service result | — | MISSING |
| GET | `/admin/audit-logs` | ADMIN_ONLY | SET_VIEW_AUDIT | Query (inline) | Typed/implicit service result | apps/web/src/pages/AuditLogsPage.tsx | COMPLETE |
| POST | `/admin/users` | ADMIN_ONLY | SET_MANAGE_USERS | Body (inline) | Typed/implicit service result | — | MISSING |
| GET | `/admin/users` | ADMIN_ONLY | SET_MANAGE_USERS | — | Typed/implicit service result | — | MISSING |
| GET | `/admin/manager-approvals` | ADMIN_ONLY | MANAGER_APPROVAL | Query (inline) | Typed/implicit service result | apps/web/src/pages/ManagerApprovalsPage.tsx | COMPLETE |
| GET | `/pos/sessions/all` | USER_FACING | POS_CLOSE_SESSION | — | Typed/implicit service result | apps/web/src/pages/POSSessionsPage.tsx | COMPLETE |
| POST | `/pos/sessions/open` | USER_FACING | POS_SALE | OpenSessionBodySchema | Typed/implicit service result | apps/web/src/context/POSContext.tsx<br>apps/web/src/hooks/usePOSSession.ts | COMPLETE |
| GET | `/pos/sessions/active` | USER_FACING | POS_SALE | Query (inline) | Typed/implicit service result | apps/web/src/context/POSContext.tsx<br>apps/web/src/hooks/usePOSSession.ts<br>apps/web/src/lib/query.ts | COMPLETE |
| POST | `/pos/sessions/close` | USER_FACING | POS_CLOSE_SESSION | CloseSessionBodySchema | Typed/implicit service result | apps/web/src/context/POSContext.tsx<br>apps/web/src/pages/POSSessionsPage.tsx | COMPLETE |
| POST | `/pos/orders` | USER_FACING | POS_SALE | CreatePOSOrderSchema | Typed/implicit service result | apps/web/src/context/POSContext.tsx<br>apps/web/src/pages/pos-components/PendingDeliveryDrawer.tsx<br>apps/web/src/pages/pos-components/ReturnsDrawer.tsx<br>apps/web/src/pages/pos-components/SalesDrawer.tsx | COMPLETE |
| POST | `/pos/orders/:orderId/add-items` | USER_FACING | POS_SALE | AddItemsBodySchema | Typed/implicit service result | apps/web/src/context/POSContext.tsx<br>apps/web/src/services/outboxSyncService.ts | COMPLETE |
| POST | `/pos/orders/:orderId/settle` | USER_FACING | POS_SALE | SettleBodySchema | Typed/implicit service result | apps/web/src/pages/RestaurantTableBoardPage.tsx | COMPLETE |
| POST | `/pos/orders/:orderId/split` | USER_FACING | POS_ORDER_SPLIT | SplitPOSOrderBodySchema | Typed/implicit service result | apps/web/src/pages/RestaurantTableBoardPage.tsx | COMPLETE |
| POST | `/pos/orders/merge` | USER_FACING | POS_ORDER_MERGE | MergePOSOrdersBodySchema | Typed/implicit service result | apps/web/src/pages/RestaurantTableBoardPage.tsx | COMPLETE |
| POST | `/pos/orders/:orderId/transfer-table` | USER_FACING | POS_ORDER_TRANSFER_TABLE | TransferOrderTableBodySchema | Typed/implicit service result | — | MISSING |
| POST | `/pos/returns` | USER_FACING | POS_RETURN_CREATE | ReturnBodySchema | Typed/implicit service result | apps/web/src/pages/pos-components/ReturnsDrawer.tsx | COMPLETE |
| GET | `/pos/returns` | USER_FACING | POS_RETURN_CREATE, POS_RETURNS | Query (inline) | Typed/implicit service result | apps/web/src/pages/pos-components/ReturnsDrawer.tsx | COMPLETE |
| GET | `/pos/sessions/:sessionId/stats` | USER_FACING | POS_SALE | — | Typed/implicit service result | apps/web/src/hooks/usePOSStats.ts<br>apps/web/src/pages/POSPage.tsx | COMPLETE |
| POST | `/pos/cash-in` | USER_FACING | POS_CASH_IN | CashMovementBodySchema | Typed/implicit service result | apps/web/src/pages/POSPage.tsx | COMPLETE |
| POST | `/pos/cash-out` | USER_FACING | POS_CASH_OUT | CashMovementBodySchema | Typed/implicit service result | apps/web/src/pages/POSPage.tsx | COMPLETE |
| GET | `/pos/products` | USER_FACING | POS_SALE | Query (inline) | Typed/implicit service result | apps/web/src/hooks/usePOSProducts.ts<br>apps/web/src/pages/pos-components/OrderPad.tsx<br>apps/web/src/pages/POSPage.tsx | COMPLETE |
| GET | `/pos/categories` | USER_FACING | POS_SALE | — | Typed/implicit service result | apps/web/src/hooks/usePOSProducts.ts<br>apps/web/src/pages/pos-components/OrderPad.tsx | COMPLETE |
| PUT | `/pos/products/order` | USER_FACING | PRD_EDIT | ReorderPOSProductBodySchema | Typed/implicit service result | apps/web/src/pages/pos-components/OrderPad.tsx | COMPLETE |
| GET | `/pos/orders/:orderId` | USER_FACING | POS_SALE | — | Typed/implicit service result | apps/web/src/context/POSContext.tsx<br>apps/web/src/pages/pos-components/PendingDeliveryDrawer.tsx<br>apps/web/src/pages/pos-components/ReturnsDrawer.tsx<br>apps/web/src/pages/POSPage.tsx | COMPLETE |
| GET | `/pos/orders` | USER_FACING | POS_SALE | Query (inline) | Typed/implicit service result | apps/web/src/context/POSContext.tsx<br>apps/web/src/pages/pos-components/PendingDeliveryDrawer.tsx<br>apps/web/src/pages/pos-components/ReturnsDrawer.tsx<br>apps/web/src/pages/pos-components/SalesDrawer.tsx | COMPLETE |
| PATCH | `/pos/orders/:orderId/lines/:lineId/note` | USER_FACING | POS_SALE | LineNoteBodySchema | Typed/implicit service result | — | MISSING |
| GET | `/pos/orders/pending-delivery` | USER_FACING | POS_SALE | Query (inline) | Typed/implicit service result | apps/web/src/pages/pos-components/PendingDeliveryDrawer.tsx | COMPLETE |
| POST | `/pos/orders/:orderId/collect-delivery` | USER_FACING | POS_DELIVERY_COLLECT | DeliveryCollectionBodySchema | Typed/implicit service result | apps/web/src/pages/pos-components/PendingDeliveryDrawer.tsx | COMPLETE |
| POST | `/pos/orders/:orderId/void` | USER_FACING | POS_ORDER_VOID | ManagerActionBodySchema | Typed/implicit service result | — | MISSING |
| POST | `/pos/orders/:orderId/reprint` | USER_FACING | POS_ORDER_REPRINT | ManagerActionBodySchema | Typed/implicit service result | — | MISSING |
| POST | `/pos/orders/:orderId/print` | USER_FACING | POS_ORDER_PRINT | PrintOrderBodySchema | Typed/implicit service result | apps/web/src/context/POSContext.tsx<br>apps/web/src/pages/POSPage.tsx | COMPLETE |
| GET | `/insights/pending` | ADMIN_ONLY | insightPermissions | — | Typed/implicit service result | apps/web/src/pages/SmartRecommendationsPage.tsx | COMPLETE |
| POST | `/insights/:id/apply` | ADMIN_ONLY | INSIGHTS_REVIEW | — | Typed/implicit service result | — | MISSING |
| POST | `/insights/:id/dismiss` | ADMIN_ONLY | INSIGHTS_REVIEW | — | Typed/implicit service result | — | MISSING |
| GET | `/users` | ADMIN_ONLY | SET_MANAGE_USERS | — | Typed/implicit service result | apps/web/src/context/AuthContext.tsx<br>apps/web/src/pages/UserManagementPage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| GET | `/users/roles` | ADMIN_ONLY | SET_MANAGE_USERS | — | Typed/implicit service result | apps/web/src/pages/UserManagementPage.tsx | COMPLETE |
| GET | `/users/permissions` | ADMIN_ONLY | SET_MANAGE_USERS | — | Typed/implicit service result | apps/web/src/pages/UserManagementPage.tsx | COMPLETE |
| GET | `/users/:id/permissions` | ADMIN_ONLY | SET_MANAGE_USERS | — | Typed/implicit service result | apps/web/src/pages/UserManagementPage.tsx | COMPLETE |
| PUT | `/users/:id/permissions` | ADMIN_ONLY | SET_MANAGE_USERS | UserPermissionBodySchema | Typed/implicit service result | apps/web/src/pages/UserManagementPage.tsx | COMPLETE |
| POST | `/users` | ADMIN_ONLY | SET_MANAGE_USERS | Body (inline) | Typed/implicit service result | apps/web/src/context/AuthContext.tsx<br>apps/web/src/pages/UserManagementPage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| PUT | `/users/:id` | ADMIN_ONLY | SET_MANAGE_USERS | Body (inline) | Typed/implicit service result | apps/web/src/context/AuthContext.tsx<br>apps/web/src/pages/UserManagementPage.tsx | COMPLETE |
| DELETE | `/users/:id` | ADMIN_ONLY | SET_MANAGE_USERS | — | Typed/implicit service result | apps/web/src/context/AuthContext.tsx<br>apps/web/src/pages/UserManagementPage.tsx | COMPLETE |
| GET | `/users/me/settings` | USER_FACING | AUTHENTICATED | — | Typed/implicit service result | apps/web/src/context/AuthContext.tsx | COMPLETE |
| PUT | `/users/me/settings` | USER_FACING | AUTHENTICATED | Body (inline) | Typed/implicit service result | apps/web/src/context/AuthContext.tsx | COMPLETE |
| GET | `/admin/backups` | ADMIN_ONLY | SET_MANAGE_SETTINGS | — | Typed/implicit service result | apps/web/src/pages/BackupManagementPage.tsx | COMPLETE |
| POST | `/admin/backups` | ADMIN_ONLY | SET_MANAGE_SETTINGS | — | Typed/implicit service result | apps/web/src/pages/BackupManagementPage.tsx | COMPLETE |
| POST | `/admin/backups/restore` | ADMIN_ONLY | SET_MANAGE_SETTINGS | Body (inline) | Typed/implicit service result | apps/web/src/pages/BackupManagementPage.tsx | COMPLETE |
| DELETE | `/admin/backups/:filename` | ADMIN_ONLY | SET_MANAGE_SETTINGS | — | Typed/implicit service result | apps/web/src/pages/BackupManagementPage.tsx | COMPLETE |
| GET | `/admin/backups/config` | ADMIN_ONLY | SET_MANAGE_SETTINGS | — | Typed/implicit service result | apps/web/src/pages/BackupManagementPage.tsx | COMPLETE |
| PUT | `/admin/backups/config` | ADMIN_ONLY | SET_MANAGE_SETTINGS | Body (inline) | Typed/implicit service result | apps/web/src/pages/BackupManagementPage.tsx | COMPLETE |
| GET | `/suppliers` | USER_FACING | INV_PURCHASE | — | Typed/implicit service result | apps/web/src/components/InvoiceEditor.tsx<br>apps/web/src/components/PurchaseInvoiceEditor.tsx<br>apps/web/src/pages/PurchaseInvoicesPage.tsx<br>apps/web/src/pages/SupplierFormPage.tsx | COMPLETE |
| GET | `/suppliers/payment-accounts` | USER_FACING | INV_PURCHASE | — | Typed/implicit service result | apps/web/src/pages/SupplierPaymentPage.tsx | COMPLETE |
| GET | `/suppliers/:id` | USER_FACING | INV_PURCHASE | — | Typed/implicit service result | apps/web/src/components/PurchaseInvoiceEditor.tsx<br>apps/web/src/pages/PurchaseInvoicesPage.tsx<br>apps/web/src/pages/SupplierFormPage.tsx<br>apps/web/src/pages/SupplierPaymentPage.tsx | COMPLETE |
| GET | `/customers` | USER_FACING | INV_SALES_INV, POS_SALE | Query (inline) | Typed/implicit service result | apps/web/src/components/InvoiceEditor.tsx<br>apps/web/src/components/SalesInvoiceEditor.tsx<br>apps/web/src/pages/CustomerFormPage.tsx<br>apps/web/src/pages/CustomerReceiptPage.tsx | COMPLETE |
| GET | `/customers/:id` | USER_FACING | INV_SALES_INV, POS_SALE | — | Typed/implicit service result | apps/web/src/components/SalesInvoiceEditor.tsx<br>apps/web/src/pages/CustomerFormPage.tsx<br>apps/web/src/pages/CustomerReceiptPage.tsx<br>apps/web/src/pages/CustomersPage.tsx | COMPLETE |
| GET | `/customers/payment-accounts` | USER_FACING | INV_SALES_INV | — | Typed/implicit service result | apps/web/src/components/SalesInvoiceEditor.tsx | COMPLETE |
| POST | `/customers` | USER_FACING | INV_SALES_INV | PartyCreateSchema | Typed/implicit service result | apps/web/src/components/InvoiceEditor.tsx<br>apps/web/src/components/SalesInvoiceEditor.tsx<br>apps/web/src/pages/CustomerFormPage.tsx<br>apps/web/src/pages/CustomerReceiptPage.tsx | COMPLETE |
| PUT | `/customers/:id` | USER_FACING | INV_SALES_INV | PartyUpdateSchema | Typed/implicit service result | apps/web/src/components/SalesInvoiceEditor.tsx<br>apps/web/src/pages/CustomerFormPage.tsx<br>apps/web/src/pages/CustomerReceiptPage.tsx<br>apps/web/src/pages/CustomersPage.tsx | COMPLETE |
| POST | `/customers/:id/receipts` | USER_FACING | INV_SALES_INV | PartyPaymentSchema | Typed/implicit service result | apps/web/src/pages/CustomerReceiptPage.tsx | COMPLETE |
| GET | `/customers/:id/statement` | USER_FACING | INV_SALES_INV | Query (inline) | Typed/implicit service result | apps/web/src/routes.ts | COMPLETE |
| POST | `/suppliers` | USER_FACING | INV_PURCHASE | PartyCreateSchema | Typed/implicit service result | apps/web/src/components/InvoiceEditor.tsx<br>apps/web/src/components/PurchaseInvoiceEditor.tsx<br>apps/web/src/pages/PurchaseInvoicesPage.tsx<br>apps/web/src/pages/SupplierFormPage.tsx | COMPLETE |
| PUT | `/suppliers/:id` | USER_FACING | INV_PURCHASE | PartyUpdateSchema | Typed/implicit service result | apps/web/src/components/PurchaseInvoiceEditor.tsx<br>apps/web/src/pages/PurchaseInvoicesPage.tsx<br>apps/web/src/pages/SupplierFormPage.tsx<br>apps/web/src/pages/SupplierPaymentPage.tsx | COMPLETE |
| POST | `/suppliers/:id/payments` | USER_FACING | INV_PURCHASE | PartyPaymentSchema | Typed/implicit service result | apps/web/src/pages/SupplierPaymentPage.tsx | COMPLETE |
| GET | `/suppliers/:id/statement` | USER_FACING | INV_PURCHASE | Query (inline) | Typed/implicit service result | apps/web/src/components/PurchaseInvoiceEditor.tsx<br>apps/web/src/pages/PurchaseInvoicesPage.tsx<br>apps/web/src/pages/SupplierPaymentPage.tsx<br>apps/web/src/pages/SuppliersPage.tsx | COMPLETE |
| GET | `/purchase-invoices` | USER_FACING | INV_PURCHASE | Query (inline) | Typed/implicit service result | apps/web/src/components/PurchaseInvoiceEditor.tsx<br>apps/web/src/pages/PurchaseInvoicesPage.tsx<br>apps/web/src/pages/SupplierStatementPage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| GET | `/purchase-invoices/:id` | USER_FACING | INV_PURCHASE | — | Typed/implicit service result | apps/web/src/components/PurchaseInvoiceEditor.tsx<br>apps/web/src/pages/PurchaseInvoicesPage.tsx<br>apps/web/src/pages/SupplierStatementPage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| POST | `/purchase-invoices` | USER_FACING | INV_PURCHASE | PurchaseInvoiceSchema | Typed/implicit service result | apps/web/src/components/PurchaseInvoiceEditor.tsx<br>apps/web/src/pages/PurchaseInvoicesPage.tsx<br>apps/web/src/pages/SupplierStatementPage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| PUT | `/purchase-invoices/:id` | USER_FACING | INV_PURCHASE | PurchaseInvoiceSchema | Typed/implicit service result | apps/web/src/components/PurchaseInvoiceEditor.tsx<br>apps/web/src/pages/PurchaseInvoicesPage.tsx<br>apps/web/src/pages/SupplierStatementPage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| POST | `/purchase-invoices/:id/post` | USER_FACING | INV_PURCHASE | — | Typed/implicit service result | apps/web/src/components/PurchaseInvoiceEditor.tsx | COMPLETE |
| POST | `/purchase-invoices/:id/return` | USER_FACING | INV_PURCHASE | ReversalReasonSchema | Typed/implicit service result | apps/web/src/components/PurchaseInvoiceEditor.tsx | COMPLETE |
| GET | `/sales-invoices` | USER_FACING | INV_SALES_INV | Query (inline) | Typed/implicit service result | apps/web/src/components/SalesInvoiceEditor.tsx<br>apps/web/src/pages/SalesInvoicesPage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| GET | `/sales-invoices/:id` | USER_FACING | INV_SALES_INV | — | Typed/implicit service result | apps/web/src/components/SalesInvoiceEditor.tsx<br>apps/web/src/pages/SalesInvoicesPage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| POST | `/sales-invoices` | USER_FACING | INV_SALES_INV | SalesInvoiceSchema | Typed/implicit service result | apps/web/src/components/SalesInvoiceEditor.tsx<br>apps/web/src/pages/SalesInvoicesPage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| PUT | `/sales-invoices/:id` | USER_FACING | INV_SALES_INV | SalesInvoiceSchema | Typed/implicit service result | apps/web/src/components/SalesInvoiceEditor.tsx<br>apps/web/src/pages/SalesInvoicesPage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| POST | `/sales-invoices/:id/post` | USER_FACING | INV_SALES_INV | — | Typed/implicit service result | apps/web/src/components/SalesInvoiceEditor.tsx | COMPLETE |
| POST | `/sales-invoices/:id/payments` | USER_FACING | INV_SALES_INV | InvoicePaymentSchema | Typed/implicit service result | apps/web/src/components/SalesInvoiceEditor.tsx | COMPLETE |
| POST | `/sales-invoices/:id/return` | USER_FACING | INV_SALES_INV | ReversalReasonSchema | Typed/implicit service result | apps/web/src/components/SalesInvoiceEditor.tsx | COMPLETE |
| GET | `/delivery-couriers/search` | USER_FACING | DELIVERY_COURIER_VIEW | Query (inline) | Typed/implicit service result | apps/web/src/pages/DeliveryCouriersPage.tsx<br>apps/web/src/pages/pos-components/CourierSelector.tsx | COMPLETE |
| POST | `/delivery-couriers` | USER_FACING | DELIVERY_COURIER_CREATE | Body (inline) | Typed/implicit service result | apps/web/src/pages/DeliveryCouriersPage.tsx<br>apps/web/src/pages/pos-components/CourierSelector.tsx<br>apps/web/src/routes.ts | COMPLETE |
| GET | `/delivery-couriers/:id` | USER_FACING | DELIVERY_COURIER_VIEW | — | Typed/implicit service result | apps/web/src/pages/DeliveryCouriersPage.tsx<br>apps/web/src/pages/pos-components/CourierSelector.tsx | COMPLETE |
| PUT | `/delivery-couriers/:id` | USER_FACING | DELIVERY_COURIER_UPDATE | Body (inline) | Typed/implicit service result | apps/web/src/pages/DeliveryCouriersPage.tsx<br>apps/web/src/pages/pos-components/CourierSelector.tsx | COMPLETE |
| DELETE | `/delivery-couriers/:id` | USER_FACING | DELIVERY_COURIER_UPDATE | — | Typed/implicit service result | apps/web/src/pages/DeliveryCouriersPage.tsx<br>apps/web/src/pages/pos-components/CourierSelector.tsx | COMPLETE |
| GET | `/delivery-couriers/stats` | USER_FACING | DELIVERY_COURIER_REPORT | Query (inline) | Typed/implicit service result | apps/web/src/pages/DeliveryCouriersPage.tsx | COMPLETE |
| GET | `/delivery-couriers/stats/daily` | USER_FACING | DELIVERY_COURIER_REPORT | — | Typed/implicit service result | apps/web/src/pages/DeliveryCouriersPage.tsx | COMPLETE |
| POST | `/delivery-couriers/:id/pay-commission` | USER_FACING | DELIVERY_COURIER_COMMISSION_PAY | Body (inline) | Typed/implicit service result | apps/web/src/pages/DeliveryCouriersPage.tsx | COMPLETE |
| POST | `/accounting/accounts` | ADMIN_ONLY | ACC_EDIT_COA | AccountCreateSchema | Typed/implicit service result | apps/web/src/pages/AccountsPage.tsx<br>apps/web/src/pages/CustomerReceiptPage.tsx<br>apps/web/src/pages/JournalDetailPage.tsx<br>apps/web/src/pages/JournalNewPage.tsx | COMPLETE |
| GET | `/accounting/accounts` | ADMIN_ONLY | ACC_VIEW_COA, ACC_CREATE_JOURNAL | Query (inline) | Typed/implicit service result | apps/web/src/pages/AccountsPage.tsx<br>apps/web/src/pages/CustomerReceiptPage.tsx<br>apps/web/src/pages/JournalDetailPage.tsx<br>apps/web/src/pages/JournalNewPage.tsx | COMPLETE |
| PUT | `/accounting/accounts/:id` | ADMIN_ONLY | ACC_EDIT_COA | AccountUpdateSchema | Typed/implicit service result | apps/web/src/pages/AccountsPage.tsx | COMPLETE |
| DELETE | `/accounting/accounts/:id` | ADMIN_ONLY | ACC_EDIT_COA | — | Typed/implicit service result | apps/web/src/pages/AccountsPage.tsx | COMPLETE |
| POST | `/accounting/entries` | ADMIN_ONLY | ACC_CREATE_JOURNAL | JournalEntryBodySchema | Typed/implicit service result | apps/web/src/pages/JournalDetailPage.tsx<br>apps/web/src/pages/JournalNewPage.tsx<br>apps/web/src/pages/JournalsPage.tsx | COMPLETE |
| POST | `/accounting/opening-balances` | ADMIN_ONLY | ACC_CREATE_JOURNAL | OpeningBalanceBodySchema | Typed/implicit service result | apps/web/src/pages/OpeningBalancesPage.tsx | COMPLETE |
| GET | `/accounting/opening-balances` | ADMIN_ONLY | ACC_VIEW_REPORTS, ACC_CREATE_JOURNAL | Query (inline) | Typed/implicit service result | apps/web/src/pages/OpeningBalancesPage.tsx | COMPLETE |
| POST | `/accounting/entries/:id/post` | ADMIN_ONLY | ACC_POST_JOURNAL | — | Typed/implicit service result | apps/web/src/pages/JournalDetailPage.tsx | COMPLETE |
| GET | `/accounting/reports/trial-balance` | ADMIN_ONLY | ACC_VIEW_REPORTS | Query (inline) | Typed/implicit service result | apps/web/src/pages/TrialBalancePage.tsx | COMPLETE |
| GET | `/accounting/reports/ledger` | ADMIN_ONLY | ACC_VIEW_REPORTS | Query (inline) | Typed/implicit service result | apps/web/src/pages/LedgerPage.tsx | COMPLETE |
| GET | `/accounting/entries` | ADMIN_ONLY | ACC_VIEW_REPORTS | Query (inline) | Typed/implicit service result | apps/web/src/pages/JournalDetailPage.tsx<br>apps/web/src/pages/JournalNewPage.tsx<br>apps/web/src/pages/JournalsPage.tsx | COMPLETE |
| GET | `/accounting/entries/:id` | ADMIN_ONLY | ACC_VIEW_REPORTS | — | Typed/implicit service result | apps/web/src/pages/JournalDetailPage.tsx | COMPLETE |
| PUT | `/accounting/entries/:id` | ADMIN_ONLY | ACC_CREATE_JOURNAL | JournalEntryUpdateBodySchema | Typed/implicit service result | apps/web/src/pages/JournalDetailPage.tsx | COMPLETE |
| POST | `/accounting/entries/:id/reverse` | ADMIN_ONLY | ACC_REVERSE_JOURNAL | — | Typed/implicit service result | apps/web/src/pages/JournalDetailPage.tsx | COMPLETE |
| GET | `/inventory/stocktakes/candidates` | USER_FACING | INV_ADJUST | Query (inline) | Typed/implicit service result | apps/web/src/pages/InventoryStocktakePage.tsx | COMPLETE |
| GET | `/inventory/stocktakes` | USER_FACING | INV_ADJUST | Query (inline) | Typed/implicit service result | apps/web/src/pages/InventoryStocktakePage.tsx | COMPLETE |
| GET | `/inventory/stocktakes/:id` | USER_FACING | INV_ADJUST | — | Typed/implicit service result | apps/web/src/pages/InventoryStocktakePage.tsx | COMPLETE |
| POST | `/inventory/stocktakes` | USER_FACING | INV_ADJUST | Body (inline) | Typed/implicit service result | apps/web/src/pages/InventoryStocktakePage.tsx | COMPLETE |
| POST | `/inventory/stocktakes/start` | USER_FACING | INV_ADJUST | Body (inline) | Typed/implicit service result | apps/web/src/pages/InventoryStocktakePage.tsx | COMPLETE |
| POST | `/inventory/stocktakes/:id/submit` | USER_FACING | INV_ADJUST | Body (inline) | Typed/implicit service result | apps/web/src/pages/InventoryStocktakePage.tsx | COMPLETE |
| POST | `/inventory/stocktakes/:id/cancel` | USER_FACING | INV_ADJUST | — | Typed/implicit service result | apps/web/src/pages/InventoryStocktakePage.tsx | COMPLETE |
| GET | `/inventory/products` | USER_FACING | PRD_VIEW, INV_PURCHASE, INV_SALES_INV | Query (inline) | Typed/implicit service result | apps/web/src/components/PurchaseInvoiceEditor.tsx<br>apps/web/src/components/SalesInvoiceEditor.tsx<br>apps/web/src/pages/pos-components/CartPanel.tsx<br>apps/web/src/pages/pos-components/LineNoteModal.tsx | COMPLETE |
| GET | `/inventory/items` | USER_FACING | INV_VIEW | Query (inline) | Typed/implicit service result | apps/web/src/pages/InventoryAdjustPage.tsx<br>apps/web/src/pages/InventoryPage.tsx<br>apps/web/src/pages/InventoryTransfersPage.tsx | COMPLETE |
| GET | `/inventory/stock` | USER_FACING | INV_VIEW | Query (inline) | Typed/implicit service result | apps/web/src/pages/InventoryPage.tsx<br>apps/web/src/pages/InventoryStocktakePage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| GET | `/inventory/products/:id` | USER_FACING | PRD_VIEW | — | Typed/implicit service result | apps/web/src/pages/pos-components/CartPanel.tsx<br>apps/web/src/pages/pos-components/LineNoteModal.tsx<br>apps/web/src/pages/ProductFormPage.tsx | COMPLETE |
| POST | `/inventory/products` | USER_FACING | PRD_CREATE | Body (inline) | Typed/implicit service result | apps/web/src/components/PurchaseInvoiceEditor.tsx<br>apps/web/src/components/SalesInvoiceEditor.tsx<br>apps/web/src/pages/pos-components/CartPanel.tsx<br>apps/web/src/pages/pos-components/LineNoteModal.tsx | COMPLETE |
| PUT | `/inventory/products/:id` | USER_FACING | PRD_EDIT | Body (inline) | Typed/implicit service result | apps/web/src/pages/pos-components/CartPanel.tsx<br>apps/web/src/pages/pos-components/LineNoteModal.tsx<br>apps/web/src/pages/ProductFormPage.tsx | COMPLETE |
| DELETE | `/inventory/products/:id` | USER_FACING | PRD_EDIT | — | Typed/implicit service result | apps/web/src/pages/pos-components/CartPanel.tsx<br>apps/web/src/pages/pos-components/LineNoteModal.tsx<br>apps/web/src/pages/ProductFormPage.tsx | COMPLETE |
| GET | `/inventory/products/:id/recipe` | USER_FACING | PRD_VIEW | — | Typed/implicit service result | apps/web/src/pages/ProductFormPage.tsx | COMPLETE |
| PUT | `/inventory/products/:id/recipe` | USER_FACING | PRD_EDIT | Body (inline) | Typed/implicit service result | apps/web/src/pages/ProductFormPage.tsx | COMPLETE |
| GET | `/inventory/products/:id/note-presets` | USER_FACING | PRD_VIEW, POS_SALE | — | Typed/implicit service result | apps/web/src/pages/pos-components/CartPanel.tsx<br>apps/web/src/pages/pos-components/LineNoteModal.tsx<br>apps/web/src/pages/ProductFormPage.tsx | COMPLETE |
| PUT | `/inventory/products/:id/note-presets` | USER_FACING | PRD_EDIT | Body (inline) | Typed/implicit service result | apps/web/src/pages/pos-components/CartPanel.tsx<br>apps/web/src/pages/pos-components/LineNoteModal.tsx<br>apps/web/src/pages/ProductFormPage.tsx | COMPLETE |
| POST | `/inventory/products/:id/image` | USER_FACING | PRD_EDIT | — | Typed/implicit service result | apps/web/src/pages/ProductFormPage.tsx | COMPLETE |
| PUT | `/inventory/products/:id/image` | USER_FACING | PRD_EDIT | — | Typed/implicit service result | apps/web/src/pages/ProductFormPage.tsx | COMPLETE |
| DELETE | `/inventory/products/:id/image` | USER_FACING | PRD_EDIT | — | Typed/implicit service result | apps/web/src/pages/ProductFormPage.tsx | COMPLETE |
| GET | `/inventory/categories` | USER_FACING | PRD_VIEW, POS_SALE | — | Typed/implicit service result | apps/web/src/components/products/CategoryManager.tsx<br>apps/web/src/pages/InventoryPage.tsx<br>apps/web/src/pages/PrinterRoutesPage.tsx<br>apps/web/src/pages/ProductFormPage.tsx | COMPLETE |
| POST | `/inventory/categories` | USER_FACING | PRD_EDIT | Body (inline) | Typed/implicit service result | apps/web/src/components/products/CategoryManager.tsx<br>apps/web/src/pages/InventoryPage.tsx<br>apps/web/src/pages/PrinterRoutesPage.tsx<br>apps/web/src/pages/ProductFormPage.tsx | COMPLETE |
| PUT | `/inventory/categories/:id` | USER_FACING | PRD_EDIT | Body (inline) | Typed/implicit service result | apps/web/src/components/products/CategoryManager.tsx | COMPLETE |
| DELETE | `/inventory/categories/:id` | USER_FACING | PRD_EDIT | — | Typed/implicit service result | apps/web/src/components/products/CategoryManager.tsx | COMPLETE |
| GET | `/inventory/units` | USER_FACING | PRD_VIEW | — | Typed/implicit service result | apps/web/src/components/products/UnitManager.tsx<br>apps/web/src/pages/ProductFormPage.tsx | COMPLETE |
| POST | `/inventory/units` | USER_FACING | PRD_EDIT | Body (inline) | Typed/implicit service result | apps/web/src/components/products/UnitManager.tsx<br>apps/web/src/pages/ProductFormPage.tsx | COMPLETE |
| PUT | `/inventory/units/:id` | USER_FACING | PRD_EDIT | Body (inline) | Typed/implicit service result | apps/web/src/components/products/UnitManager.tsx | COMPLETE |
| DELETE | `/inventory/units/:id` | USER_FACING | PRD_EDIT | — | Typed/implicit service result | apps/web/src/components/products/UnitManager.tsx | COMPLETE |
| GET | `/inventory/units/conversions` | USER_FACING | PRD_VIEW | — | Typed/implicit service result | apps/web/src/components/products/UnitManager.tsx | COMPLETE |
| POST | `/inventory/units/conversions` | USER_FACING | PRD_EDIT | Body (inline) | Typed/implicit service result | apps/web/src/components/products/UnitManager.tsx | COMPLETE |
| DELETE | `/inventory/units/conversions/:id` | USER_FACING | PRD_EDIT | — | Typed/implicit service result | apps/web/src/components/products/UnitManager.tsx | COMPLETE |
| POST | `/inventory/movements` | USER_FACING | INV_ADJUST | Body (inline) | Typed/implicit service result | apps/web/src/pages/InventoryAdjustPage.tsx<br>apps/web/src/pages/InventoryMovementsPage.tsx<br>apps/web/src/pages/InventoryTransfersPage.tsx<br>apps/web/src/pages/JournalDetailPage.tsx | COMPLETE |
| POST | `/inventory/adjustments` | USER_FACING | INV_ADJUST | Body (inline) | Typed/implicit service result | — | MISSING |
| GET | `/inventory/movements` | USER_FACING | INV_VIEW | Query (inline) | Typed/implicit service result | apps/web/src/pages/InventoryAdjustPage.tsx<br>apps/web/src/pages/InventoryMovementsPage.tsx<br>apps/web/src/pages/InventoryTransfersPage.tsx<br>apps/web/src/pages/JournalDetailPage.tsx | COMPLETE |
| POST | `/inventory/transfers` | USER_FACING | INV_TRANSFER | Body (inline) | Typed/implicit service result | apps/web/src/pages/InventoryPage.tsx<br>apps/web/src/pages/InventoryTransfersPage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| POST | `/inventory/rebuild-snapshot` | USER_FACING | INV_ADJUST, SET_MANAGE_SETTINGS | — | Typed/implicit service result | — | MISSING |
| POST | `/inventory/settle` | USER_FACING | INV_ADJUST | Body (inline) | Typed/implicit service result | apps/web/src/pages/InventoryPage.tsx | COMPLETE |
| GET | `/inventory/alerts/low-stock` | USER_FACING | INV_VIEW | Query (inline) | Typed/implicit service result | apps/web/src/pages/InventoryLowStockAlertsPage.tsx<br>apps/web/src/pages/InventoryPage.tsx | COMPLETE |
| GET | `/reports/dashboard` | ADMIN_ONLY | reportPermissions | Query (inline) | Typed/implicit service result | apps/web/src/pages/DashboardPage.tsx | COMPLETE |
| GET | `/reports/daily-sales` | ADMIN_ONLY | reportPermissions | Query (inline) | Typed/implicit service result | apps/web/src/pages/DashboardPage.tsx | COMPLETE |
| GET | `/reports/daily-exceptions` | ADMIN_ONLY | reportPermissions | — | Typed/implicit service result | apps/web/src/pages/DashboardPage.tsx | COMPLETE |
| GET | `/reports/sales` | ADMIN_ONLY | reportPermissions | Query (inline) | Typed/implicit service result | apps/web/src/pages/DashboardPage.tsx<br>apps/web/src/pages/ReportsPage.tsx<br>apps/web/src/pages/ReportsSalesPage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| GET | `/reports/sales/transactions` | ADMIN_ONLY | reportPermissions | Query (inline) | Typed/implicit service result | apps/web/src/pages/ReportsSalesPage.tsx | COMPLETE |
| GET | `/reports/margins` | ADMIN_ONLY | reportPermissions | Query (inline) | Typed/implicit service result | apps/web/src/pages/DashboardPage.tsx<br>apps/web/src/pages/ReportsMarginsPage.tsx<br>apps/web/src/pages/ReportsPage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| GET | `/reports/margins/transactions` | ADMIN_ONLY | reportPermissions | Query (inline) | Typed/implicit service result | apps/web/src/pages/ReportsMarginsPage.tsx | COMPLETE |
| GET | `/reports/sessions-z` | ADMIN_ONLY | reportPermissions | Query (inline) | Typed/implicit service result | apps/web/src/pages/DashboardPage.tsx<br>apps/web/src/pages/ReportsPage.tsx<br>apps/web/src/pages/ReportsSessionsZPage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| GET | `/reports/sessions-z/orders` | ADMIN_ONLY | reportPermissions | Query (inline) | Typed/implicit service result | — | MISSING |
| GET | `/reports/sessions-z/:sessionId` | ADMIN_ONLY | reportPermissions | — | Typed/implicit service result | apps/web/src/pages/ReportsSessionsZPage.tsx | COMPLETE |
| GET | `/reports/inventory` | ADMIN_ONLY | reportPermissions | Query (inline) | Typed/implicit service result | apps/web/src/pages/ReportsInventoryPage.tsx<br>apps/web/src/pages/ReportsPage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| GET | `/reports/inventory/transactions` | ADMIN_ONLY | reportPermissions | Query (inline) | Typed/implicit service result | apps/web/src/pages/ReportsInventoryPage.tsx | COMPLETE |
| GET | `/reports/inventory/valuation` | ADMIN_ONLY | reportPermissions | Query (inline) | Typed/implicit service result | — | MISSING |
| GET | `/branches` | USER_FACING | INV_VIEW, INV_ADJUST, INV_PURCHASE, INV_SALES_INV, ACC_VIEW_REPORTS, RPT_VIEW, SET_MANAGE_PRINTERS | — | Typed/implicit service result | apps/web/src/components/PurchaseInvoiceEditor.tsx<br>apps/web/src/components/SalesInvoiceEditor.tsx<br>apps/web/src/pages/CustomerReceiptPage.tsx<br>apps/web/src/pages/DeviceConfigPage.tsx | COMPLETE |
| GET | `/settings/navigation` | ADMIN_ONLY | AUTHENTICATED | — | Typed/implicit service result | apps/web/src/components/AppLayout.tsx | COMPLETE |
| PUT | `/settings/navigation` | ADMIN_ONLY | SET_MANAGE_SETTINGS | Body (inline) | Typed/implicit service result | apps/web/src/components/AppLayout.tsx | COMPLETE |
| GET | `/settings/:category` | ADMIN_ONLY | SET_MANAGE_SETTINGS, SET_MANAGE_PRINTERS, POS_SALE | — | Typed/implicit service result | apps/web/src/components/AppLayout.tsx<br>apps/web/src/context/POSContext.tsx<br>apps/web/src/pages/KDSPage.tsx<br>apps/web/src/pages/pos-components/CartPanel.tsx | COMPLETE |
| GET | `/settings` | ADMIN_ONLY | SET_MANAGE_SETTINGS, SET_MANAGE_PRINTERS, POS_SALE | — | Typed/implicit service result | apps/web/src/App.tsx<br>apps/web/src/components/AppLayout.tsx<br>apps/web/src/components/FirstRunWizard.tsx<br>apps/web/src/context/AuthContext.tsx | COMPLETE |
| PUT | `/settings/:category` | ADMIN_ONLY | SET_MANAGE_SETTINGS, SET_MANAGE_PRINTERS | Body (inline) | Typed/implicit service result | apps/web/src/components/AppLayout.tsx<br>apps/web/src/context/POSContext.tsx<br>apps/web/src/pages/KDSPage.tsx<br>apps/web/src/pages/pos-components/CartPanel.tsx | COMPLETE |
| GET | `/settings/:category/history` | ADMIN_ONLY | SET_MANAGE_SETTINGS, SET_MANAGE_PRINTERS | — | Typed/implicit service result | — | MISSING |
| GET | `/documents/types` | INTERNAL_SERVICE | documentViewPermissions | — | Typed/implicit service result | — | INTERNAL_NOT_APPLICABLE |
| GET | `/documents/sequences/next` | INTERNAL_SERVICE | ACC_CREATE_JOURNAL, INV_ADJUST | Query (inline) | Typed/implicit service result | — | INTERNAL_NOT_APPLICABLE |
| GET | `/documents/:documentType/:sourceId` | INTERNAL_SERVICE | documentViewPermissions | — | Typed/implicit service result | — | INTERNAL_NOT_APPLICABLE |
| GET | `/restaurant/areas` | USER_FACING | REST_TABLE_VIEW | Query (inline) | Typed/implicit service result | apps/web/src/pages/RestaurantTablesPage.tsx | COMPLETE |
| POST | `/restaurant/areas` | USER_FACING | REST_TABLE_MANAGE | AreaBodySchema | Typed/implicit service result | apps/web/src/pages/RestaurantTablesPage.tsx | COMPLETE |
| PUT | `/restaurant/areas/:id` | USER_FACING | REST_TABLE_MANAGE | AreaBodySchema | Typed/implicit service result | apps/web/src/pages/RestaurantTablesPage.tsx | COMPLETE |
| DELETE | `/restaurant/areas/:id` | USER_FACING | REST_TABLE_MANAGE | — | Typed/implicit service result | apps/web/src/pages/RestaurantTablesPage.tsx | COMPLETE |
| GET | `/restaurant/tables` | USER_FACING | REST_TABLE_VIEW | Query (inline) | Typed/implicit service result | apps/web/src/context/POSContext.tsx<br>apps/web/src/pages/pos-components/OrderTypeSelector.tsx<br>apps/web/src/pages/RestaurantTableBoardPage.tsx<br>apps/web/src/pages/RestaurantTablesPage.tsx | COMPLETE |
| POST | `/restaurant/tables` | USER_FACING | REST_TABLE_MANAGE | TableBodySchema | Typed/implicit service result | apps/web/src/context/POSContext.tsx<br>apps/web/src/pages/pos-components/OrderTypeSelector.tsx<br>apps/web/src/pages/RestaurantTableBoardPage.tsx<br>apps/web/src/pages/RestaurantTablesPage.tsx | COMPLETE |
| PUT | `/restaurant/tables/:id` | USER_FACING | REST_TABLE_MANAGE | TableBodySchema | Typed/implicit service result | apps/web/src/context/POSContext.tsx<br>apps/web/src/pages/pos-components/OrderTypeSelector.tsx<br>apps/web/src/pages/RestaurantTableBoardPage.tsx<br>apps/web/src/pages/RestaurantTablesPage.tsx | COMPLETE |
| DELETE | `/restaurant/tables/:id` | USER_FACING | REST_TABLE_MANAGE | — | Typed/implicit service result | apps/web/src/context/POSContext.tsx<br>apps/web/src/pages/pos-components/OrderTypeSelector.tsx<br>apps/web/src/pages/RestaurantTableBoardPage.tsx<br>apps/web/src/pages/RestaurantTablesPage.tsx | COMPLETE |
| GET | `/restaurant/tables/board` | USER_FACING | REST_TABLE_VIEW | — | Typed/implicit service result | apps/web/src/pages/pos-components/OrderTypeSelector.tsx<br>apps/web/src/pages/RestaurantTableBoardPage.tsx | COMPLETE |
| GET | `/restaurant/tables/:tableId/open-check` | USER_FACING | REST_TABLE_VIEW | — | Typed/implicit service result | apps/web/src/context/POSContext.tsx | COMPLETE |
| POST | `/restaurant/tables/:tableId/open` | USER_FACING | REST_TABLE_OPEN | NotesBodySchema | Typed/implicit service result | apps/web/src/context/POSContext.tsx<br>apps/web/src/pages/RestaurantTableBoardPage.tsx | COMPLETE |
| POST | `/restaurant/table-sessions/:sessionId/close` | USER_FACING | REST_TABLE_CLOSE | NotesBodySchema | Typed/implicit service result | apps/web/src/pages/RestaurantTableBoardPage.tsx | COMPLETE |
| POST | `/restaurant/table-sessions/:sessionId/transfer` | USER_FACING | REST_TABLE_TRANSFER | TransferBodySchema | Typed/implicit service result | apps/web/src/pages/RestaurantTableBoardPage.tsx | COMPLETE |
| POST | `/restaurant/table-sessions/merge` | USER_FACING | REST_TABLE_MERGE | MergeBodySchema | Typed/implicit service result | — | MISSING |
| POST | `/restaurant/orders/:orderId/assign-table` | USER_FACING | REST_TABLE_OPEN | AssignOrderBodySchema | Typed/implicit service result | — | MISSING |
| GET | `/kds/stations` | USER_FACING | KDS_VIEW | Query (inline) | Typed/implicit service result | apps/web/src/pages/KitchenStationsPage.tsx | COMPLETE |
| POST | `/kds/stations` | USER_FACING | KDS_MANAGE_STATIONS | StationBodySchema | Typed/implicit service result | apps/web/src/pages/KitchenStationsPage.tsx | COMPLETE |
| PUT | `/kds/stations/:id` | USER_FACING | KDS_MANAGE_STATIONS | StationBodySchema | Typed/implicit service result | apps/web/src/pages/KitchenStationsPage.tsx | COMPLETE |
| DELETE | `/kds/stations/:id` | USER_FACING | KDS_MANAGE_STATIONS | — | Typed/implicit service result | apps/web/src/pages/KitchenStationsPage.tsx | COMPLETE |
| GET | `/kds/tickets` | USER_FACING | KDS_VIEW | Query (inline) | Typed/implicit service result | apps/web/src/pages/KDSPage.tsx | COMPLETE |
| GET | `/kds/tickets/:id` | USER_FACING | KDS_VIEW | — | Typed/implicit service result | apps/web/src/pages/KDSPage.tsx | COMPLETE |
| PATCH | `/kds/tickets/:id/status` | USER_FACING | KDS_UPDATE | TicketStatusSchema | Typed/implicit service result | apps/web/src/pages/KDSPage.tsx | COMPLETE |
| PATCH | `/kds/ticket-lines/:id/status` | USER_FACING | KDS_UPDATE | TicketLineStatusSchema | Typed/implicit service result | — | MISSING |
| POST | `/kds/tickets/:id/serve` | USER_FACING | KDS_UPDATE | — | Typed/implicit service result | apps/web/src/pages/KDSPage.tsx | COMPLETE |
| POST | `/kds/tickets/:id/cancel` | USER_FACING | KDS_UPDATE | — | Typed/implicit service result | — | MISSING |
| GET | `/inventory/waste` | USER_FACING | INV_WASTE_VIEW | Query (inline) | Typed/implicit service result | apps/web/src/pages/InventoryWastePage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| POST | `/inventory/waste` | USER_FACING | INV_WASTE_CREATE | WasteBodySchema | Typed/implicit service result | apps/web/src/pages/InventoryWastePage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| GET | `/reports/waste` | USER_FACING | RPT_WASTE_VIEW | Query (inline) | Typed/implicit service result | apps/web/src/pages/DashboardPage.tsx<br>apps/web/src/pages/ReportsPage.tsx<br>apps/web/src/pages/ReportsWastePage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| GET | `/discount-rules` | USER_FACING | SET_MANAGE_DISCOUNTS | — | Typed/implicit service result | apps/web/src/pages/DiscountRulesPage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| POST | `/discount-rules` | USER_FACING | SET_MANAGE_DISCOUNTS | ruleBody | Typed/implicit service result | apps/web/src/pages/DiscountRulesPage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| PUT | `/discount-rules/:id` | USER_FACING | SET_MANAGE_DISCOUNTS | ruleBody | Typed/implicit service result | apps/web/src/pages/DiscountRulesPage.tsx | COMPLETE |
| DELETE | `/discount-rules/:id` | USER_FACING | SET_MANAGE_DISCOUNTS | — | Typed/implicit service result | apps/web/src/pages/DiscountRulesPage.tsx | COMPLETE |
| GET | `/coupons` | USER_FACING | SET_MANAGE_DISCOUNTS | — | Typed/implicit service result | apps/web/src/pages/DiscountRulesPage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| POST | `/coupons` | USER_FACING | SET_MANAGE_DISCOUNTS | couponBody | Typed/implicit service result | apps/web/src/pages/DiscountRulesPage.tsx<br>apps/web/src/routes.ts | COMPLETE |
| PUT | `/coupons/:id` | USER_FACING | SET_MANAGE_DISCOUNTS | couponBody | Typed/implicit service result | apps/web/src/pages/DiscountRulesPage.tsx | COMPLETE |
| DELETE | `/coupons/:id` | USER_FACING | SET_MANAGE_DISCOUNTS | — | Typed/implicit service result | apps/web/src/pages/DiscountRulesPage.tsx | COMPLETE |
| POST | `/pos/coupons/validate` | USER_FACING | POS_COUPON_APPLY | validateCouponBody | Typed/implicit service result | — | MISSING |
| GET | `/pos/discounts/applicable` | USER_FACING | POS_COUPON_APPLY | Query (inline) | Typed/implicit service result | apps/web/src/context/POSContext.tsx | COMPLETE |
| GET | `/pos/discounts/best` | USER_FACING | POS_COUPON_APPLY | Query (inline) | Typed/implicit service result | — | MISSING |
| POST | `/events/ticket` | INTERNAL_SERVICE | AUTHENTICATED | Body (inline) | Typed/implicit service result | apps/web/src/hooks/useRealtimeEvents.ts | INTERNAL_NOT_APPLICABLE |
| GET | `/events` | INTERNAL_SERVICE | AUTHENTICATED | — | Typed/implicit service result | apps/web/src/hooks/useRealtimeEvents.ts<br>apps/web/src/pages/KDSPage.tsx<br>apps/web/src/pages/RestaurantTableBoardPage.tsx | INTERNAL_NOT_APPLICABLE |
| GET | `/kds/events` | INTERNAL_SERVICE | AUTHENTICATED | — | Typed/implicit service result | apps/web/src/pages/KDSPage.tsx | INTERNAL_NOT_APPLICABLE |
| GET | `/pos-layouts/templates` | ADMIN_ONLY | POS_LAYOUT_VIEW | Query (inline) | Typed/implicit service result | apps/web/src/services/posLayoutService.ts | COMPLETE |
| GET | `/pos-layouts/templates/:id` | ADMIN_ONLY | POS_LAYOUT_VIEW, POS_SALE | — | Typed/implicit service result | apps/web/src/services/posLayoutService.ts | COMPLETE |
| POST | `/pos-layouts/templates` | ADMIN_ONLY | POS_LAYOUT_MANAGE | CreatePOSLayoutTemplateSchema | Typed/implicit service result | apps/web/src/services/posLayoutService.ts | COMPLETE |
| PUT | `/pos-layouts/templates/:id` | ADMIN_ONLY | POS_LAYOUT_MANAGE | UpdatePOSLayoutTemplateSchema | Typed/implicit service result | apps/web/src/services/posLayoutService.ts | COMPLETE |
| DELETE | `/pos-layouts/templates/:id` | ADMIN_ONLY | POS_LAYOUT_MANAGE | — | Typed/implicit service result | apps/web/src/services/posLayoutService.ts | COMPLETE |
| POST | `/pos-layouts/templates/:id/clone` | ADMIN_ONLY | POS_LAYOUT_MANAGE | — | Typed/implicit service result | apps/web/src/services/posLayoutService.ts | COMPLETE |
| GET | `/pos-layouts/stations/:stationId/resolved` | ADMIN_ONLY | POS_LAYOUT_VIEW, POS_SALE | — | Typed/implicit service result | apps/web/src/services/posLayoutService.ts | COMPLETE |
| GET | `/pos-layouts/stations/:stationId` | ADMIN_ONLY | POS_LAYOUT_VIEW, POS_SALE | — | Typed/implicit service result | apps/web/src/services/posLayoutService.ts | COMPLETE |
| PUT | `/pos-layouts/stations/:stationId` | ADMIN_ONLY | POS_LAYOUT_ASSIGN | stationAssignBodySchema | Typed/implicit service result | apps/web/src/services/posLayoutService.ts | COMPLETE |
| DELETE | `/pos-layouts/stations/:stationId/reset` | ADMIN_ONLY | POS_LAYOUT_RESET | — | Typed/implicit service result | apps/web/src/services/posLayoutService.ts | COMPLETE |
| GET | `/pos-layouts/preferences` | ADMIN_ONLY | POS_LAYOUT_VIEW | Query (inline) | Typed/implicit service result | apps/web/src/services/posLayoutService.ts | COMPLETE |
| PUT | `/pos-layouts/preferences` | ADMIN_ONLY | POS_LAYOUT_VIEW | preferencesBodySchema | Typed/implicit service result | apps/web/src/services/posLayoutService.ts | COMPLETE |
| POST | `/pos-layouts/validate` | ADMIN_ONLY | POS_LAYOUT_MANAGE | Body (inline) | Typed/implicit service result | apps/web/src/services/posLayoutService.ts | COMPLETE |
| GET | `/onboarding/status` | ADMIN_ONLY | AUTHENTICATED | — | Typed/implicit service result | apps/web/src/components/FirstRunWizard.tsx | COMPLETE |
| PUT | `/onboarding/progress` | ADMIN_ONLY | AUTHENTICATED | Body (inline) | Typed/implicit service result | apps/web/src/components/FirstRunWizard.tsx | COMPLETE |
| POST | `/onboarding/printers/test` | ADMIN_ONLY | AUTHENTICATED | Body (inline) | Typed/implicit service result | — | MISSING |
| POST | `/onboarding/printers/full-path-test` | ADMIN_ONLY | AUTHENTICATED | Body (inline) | Typed/implicit service result | apps/web/src/components/FirstRunWizard.tsx | COMPLETE |
| POST | `/onboarding/printers/test-result` | ADMIN_ONLY | AUTHENTICATED | Body (inline) | Typed/implicit service result | — | MISSING |
| POST | `/onboarding/complete` | ADMIN_ONLY | AUTHENTICATED | — | Typed/implicit service result | apps/web/src/components/FirstRunWizard.tsx | COMPLETE |
| POST | `/onboarding/reopen` | ADMIN_ONLY | SET_MANAGE_SETTINGS | — | Typed/implicit service result | apps/web/src/pages/OnboardingEditPage.tsx | COMPLETE |
| GET | `/onboarding/edit-status` | ADMIN_ONLY | SET_MANAGE_SETTINGS | — | Typed/implicit service result | apps/web/src/pages/OnboardingEditPage.tsx | COMPLETE |
| PUT | `/onboarding/edit-progress` | ADMIN_ONLY | SET_MANAGE_SETTINGS | Body (inline) | Typed/implicit service result | apps/web/src/components/FirstRunWizard.tsx | COMPLETE |
| POST | `/onboarding/edit/printers/test` | ADMIN_ONLY | SET_MANAGE_SETTINGS | Body (inline) | Typed/implicit service result | — | MISSING |
| POST | `/onboarding/edit/printers/full-path-test` | ADMIN_ONLY | SET_MANAGE_SETTINGS | Body (inline) | Typed/implicit service result | apps/web/src/components/FirstRunWizard.tsx | COMPLETE |
| POST | `/onboarding/edit/printers/test-result` | ADMIN_ONLY | SET_MANAGE_SETTINGS | Body (inline) | Typed/implicit service result | — | MISSING |
| POST | `/onboarding/edit-complete` | ADMIN_ONLY | SET_MANAGE_SETTINGS | — | Typed/implicit service result | apps/web/src/components/FirstRunWizard.tsx | COMPLETE |
| GET | `/pos/addons` | USER_FACING | PRD_EDIT | Query (inline) | Typed/implicit service result | apps/web/src/pages/pos-components/POSAddonModals.tsx | COMPLETE |
| GET | `/pos/addons/products` | USER_FACING | PRD_EDIT | — | Typed/implicit service result | apps/web/src/pages/pos-components/POSAddonModals.tsx | COMPLETE |
| GET | `/pos/products/:productId/addons` | USER_FACING | POS_SALE | — | Typed/implicit service result | apps/web/src/pages/POSPage.tsx | COMPLETE |
| POST | `/pos/addons` | USER_FACING | PRD_EDIT | POSAddonInputSchema | Typed/implicit service result | apps/web/src/pages/pos-components/POSAddonModals.tsx | COMPLETE |
| PUT | `/pos/addons/:id` | USER_FACING | PRD_EDIT | POSAddonUpdateSchema | Typed/implicit service result | apps/web/src/pages/pos-components/POSAddonModals.tsx | COMPLETE |
| DELETE | `/pos/addons/:id` | USER_FACING | PRD_EDIT | — | Typed/implicit service result | apps/web/src/pages/pos-components/POSAddonModals.tsx | COMPLETE |
| GET | `/server-info` | DESKTOP_INTERNAL | AUTHENTICATED | — | Typed/implicit service result | apps/web/src/components/NetworkStatusBanner.tsx | INTERNAL_NOT_APPLICABLE |
| POST | `/lan/pair` | DESKTOP_INTERNAL | AUTHENTICATED | Body (inline) | Typed/implicit service result | apps/web/src/pages/DeviceConfigPage.tsx | INTERNAL_NOT_APPLICABLE |
| POST | `/lan/agent/heartbeat` | DESKTOP_INTERNAL | AUTHENTICATED | Body (inline) | Typed/implicit service result | — | INTERNAL_NOT_APPLICABLE |
| POST | `/lan/agent/rotate-credential` | DESKTOP_INTERNAL | AUTHENTICATED | — | Typed/implicit service result | — | INTERNAL_NOT_APPLICABLE |
| POST | `/lan/pairing-codes` | DESKTOP_INTERNAL | LAN_MANAGE_DEVICES | Body (inline) | Typed/implicit service result | apps/web/src/pages/DeviceConfigPage.tsx | INTERNAL_NOT_APPLICABLE |
| GET | `/lan/workstations` | ADMIN_ONLY | LAN_MANAGE_DEVICES | — | Typed/implicit service result | apps/web/src/pages/DeviceConfigPage.tsx | COMPLETE |
| GET | `/lan/dashboard` | ADMIN_ONLY | LAN_MANAGE_DEVICES | — | Typed/implicit service result | apps/web/src/pages/DeviceConfigPage.tsx | COMPLETE |
| POST | `/lan/workstations/:id/revoke` | ADMIN_ONLY | LAN_MANAGE_DEVICES | — | Typed/implicit service result | apps/web/src/pages/DeviceConfigPage.tsx | COMPLETE |
| GET | `/lan/runtime-status` | ADMIN_ONLY | LAN_MAINTENANCE | — | Typed/implicit service result | — | MISSING |
| PUT | `/lan/maintenance` | ADMIN_ONLY | LAN_MAINTENANCE | Body (inline) | Typed/implicit service result | — | MISSING |
| GET | `/printing/printers` | ADMIN_ONLY | AUTHENTICATED | — | Typed/implicit service result | apps/web/src/pages/PrinterRoutesPage.tsx<br>apps/web/src/pages/PrintersPage.tsx | COMPLETE |
| POST | `/printing/printers` | ADMIN_ONLY | AUTHENTICATED | Body (inline) | Typed/implicit service result | apps/web/src/pages/PrinterRoutesPage.tsx<br>apps/web/src/pages/PrintersPage.tsx | COMPLETE |
| PUT | `/printing/printers/:id` | ADMIN_ONLY | AUTHENTICATED | Body (inline) | Typed/implicit service result | apps/web/src/pages/PrintersPage.tsx | COMPLETE |
| DELETE | `/printing/printers/:id` | ADMIN_ONLY | AUTHENTICATED | — | Typed/implicit service result | apps/web/src/pages/PrintersPage.tsx | COMPLETE |
| POST | `/printing/printers/:id/test` | ADMIN_ONLY | PRINTER_TEST | Body (inline) | Typed/implicit service result | apps/web/src/pages/PrintersPage.tsx | COMPLETE |
| GET | `/printing/routes` | ADMIN_ONLY | AUTHENTICATED | — | Typed/implicit service result | apps/web/src/pages/PrinterRoutesPage.tsx | COMPLETE |
| POST | `/printing/routes` | ADMIN_ONLY | AUTHENTICATED | Body (inline) | Typed/implicit service result | apps/web/src/pages/PrinterRoutesPage.tsx | COMPLETE |
| PUT | `/printing/routes/:id` | ADMIN_ONLY | AUTHENTICATED | Body (inline) | Typed/implicit service result | apps/web/src/pages/PrinterRoutesPage.tsx | COMPLETE |
| DELETE | `/printing/routes/:id` | ADMIN_ONLY | AUTHENTICATED | — | Typed/implicit service result | apps/web/src/pages/PrinterRoutesPage.tsx | COMPLETE |
| GET | `/printing/templates` | ADMIN_ONLY | AUTHENTICATED | Query (inline) | Typed/implicit service result | apps/web/src/pages/PrinterRoutesPage.tsx<br>apps/web/src/pages/PrinterTemplatesPage.tsx | COMPLETE |
| POST | `/printing/templates/preview` | ADMIN_ONLY | AUTHENTICATED | Body (inline) | Typed/implicit service result | apps/web/src/pages/PrinterTemplatesPage.tsx | COMPLETE |
| POST | `/printing/templates/test-print` | ADMIN_ONLY | PRINTER_TEST | Body (inline) | Typed/implicit service result | apps/web/src/pages/PrinterTemplatesPage.tsx | COMPLETE |
| POST | `/printing/jobs/full-path-test` | ADMIN_ONLY | PRINTER_TEST | Body (inline) | Typed/implicit service result | apps/web/src/pages/PrintersPage.tsx | COMPLETE |
| GET | `/printing/jobs/:id/trace` | ADMIN_ONLY | PRINTER_TEST | Query (inline) | Typed/implicit service result | — | MISSING |
| POST | `/printing/templates` | ADMIN_ONLY | AUTHENTICATED | Body (inline) | Typed/implicit service result | apps/web/src/pages/PrinterRoutesPage.tsx<br>apps/web/src/pages/PrinterTemplatesPage.tsx | COMPLETE |
| PUT | `/printing/templates/:id` | ADMIN_ONLY | AUTHENTICATED | Body (inline) | Typed/implicit service result | apps/web/src/pages/PrinterTemplatesPage.tsx | COMPLETE |
| DELETE | `/printing/templates/:id` | ADMIN_ONLY | AUTHENTICATED | — | Typed/implicit service result | apps/web/src/pages/PrinterTemplatesPage.tsx | COMPLETE |
| GET | `/printing/jobs` | ADMIN_ONLY | AUTHENTICATED | Query (inline) | Typed/implicit service result | apps/web/src/pages/pos-components/POSStatusBar.tsx<br>apps/web/src/pages/PrinterJobsPage.tsx<br>apps/web/src/pages/PrintersPage.tsx<br>apps/web/src/pages/PrinterTemplatesPage.tsx | COMPLETE |
| POST | `/printing/jobs/recover-stale` | ADMIN_ONLY | SET_MANAGE_PRINTERS | Body (inline) | Typed/implicit service result | — | MISSING |
| POST | `/printing/device-bindings` | ADMIN_ONLY | AUTHENTICATED | Body (inline) | Typed/implicit service result | apps/web/src/pages/PrintersPage.tsx | COMPLETE |
| GET | `/printing/jobs/pending-local` | DESKTOP_INTERNAL | AUTHENTICATED | Query (inline) | Typed/implicit service result | — | INTERNAL_NOT_APPLICABLE |
| GET | `/printing/jobs/:id` | ADMIN_ONLY | AUTHENTICATED | — | Typed/implicit service result | apps/web/src/pages/PrinterJobsPage.tsx<br>apps/web/src/pages/PrintersPage.tsx<br>apps/web/src/pages/PrinterTemplatesPage.tsx | COMPLETE |
| POST | `/printing/jobs/:id/retry` | ADMIN_ONLY | SET_MANAGE_PRINTERS | — | Typed/implicit service result | apps/web/src/pages/PrinterJobsPage.tsx | COMPLETE |
| POST | `/printing/jobs/:id/lock` | DESKTOP_INTERNAL | AUTHENTICATED | Body (inline) | Typed/implicit service result | — | INTERNAL_NOT_APPLICABLE |
| POST | `/printing/jobs/:id/submitted` | DESKTOP_INTERNAL | AUTHENTICATED | Body (inline) | Typed/implicit service result | — | INTERNAL_NOT_APPLICABLE |
| POST | `/printing/jobs/:id/complete` | DESKTOP_INTERNAL | AUTHENTICATED | Body (inline) | Typed/implicit service result | — | INTERNAL_NOT_APPLICABLE |
| GET | `/printing/jobs/:id/attempts` | ADMIN_ONLY | AUTHENTICATED | — | Typed/implicit service result | apps/web/src/pages/PrinterJobsPage.tsx | COMPLETE |
| POST | `/printing/jobs/:id/fail` | DESKTOP_INTERNAL | AUTHENTICATED | Body (inline) | Typed/implicit service result | — | INTERNAL_NOT_APPLICABLE |
| POST | `/printing/process-queue` | ADMIN_ONLY | SET_MANAGE_PRINTERS | Query (inline) | Typed/implicit service result | apps/web/src/pages/PrinterJobsPage.tsx | COMPLETE |
| POST | `/printing/workstations/register` | DESKTOP_INTERNAL | AUTHENTICATED | Body (inline) | Typed/implicit service result | — | INTERNAL_NOT_APPLICABLE |
| POST | `/printing/workstations/:deviceKey/heartbeat` | DESKTOP_INTERNAL | AUTHENTICATED | — | Typed/implicit service result | — | INTERNAL_NOT_APPLICABLE |
| GET | `/health` | INTERNAL_SERVICE | PUBLIC | — | HealthResponse | apps/web/src/components/AppLayout.tsx<br>apps/web/src/context/AppConfigContext.tsx<br>apps/web/src/context/AuthContext.tsx<br>apps/web/src/pages/DeviceConfigPage.tsx | INTERNAL_NOT_APPLICABLE |
| GET | `/api/health` | INTERNAL_SERVICE | PUBLIC | — | HealthResponse | — | INTERNAL_NOT_APPLICABLE |
| GET | `/api/meta` | INTERNAL_SERVICE | PUBLIC | — | ApiMeta | — | INTERNAL_NOT_APPLICABLE |
