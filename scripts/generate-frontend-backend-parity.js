const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const routeDir = path.join(root, 'apps', 'api', 'src', 'routes');
const webDir = path.join(root, 'apps', 'web', 'src');
const outputPath = path.join(root, 'docs', 'FRONTEND_BACKEND_PARITY.md');

const registeredModules = [
  'auth.ts', 'admin.ts', 'pos.routes.ts', 'insights.ts', 'user.routes.ts',
  'userSettings.routes.ts', 'backup.routes.ts', 'invoice.routes.ts',
  'deliveryCourier.routes.ts', 'accounting.routes.ts', 'inventory.routes.ts',
  'reports.routes.ts', 'branches.routes.ts', 'settings.routes.ts',
  'documents.routes.ts', 'table.routes.ts', 'kds.routes.ts', 'waste.routes.ts',
  'discount.routes.ts', 'realtime.routes.ts', 'posLayout.routes.ts',
  'onboarding.routes.ts', 'posAddon.routes.ts', 'lan.routes.ts',
  'printing.routes.ts'
];

const recursivelyReadSources = (directory) => {
  const results = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) results.push(...recursivelyReadSources(fullPath));
    else if (/\.(?:ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      results.push({ file: path.relative(root, fullPath).replaceAll('\\', '/'), content: fs.readFileSync(fullPath, 'utf8') });
    }
  }
  return results;
};

const webSources = recursivelyReadSources(webDir);

const routeClass = (file, route) => {
  if (file === 'lan.routes.ts') {
    if (/^\/(?:server-info|lan\/(?:pair|agent))/.test(route)) return 'DESKTOP_INTERNAL';
    return 'ADMIN_ONLY';
  }
  if (file === 'printing.routes.ts' && /^\/jobs\/(?:pending-local|[^/]+\/(?:lock|submitted|complete|fail))/.test(route)) {
    return 'DESKTOP_INTERNAL';
  }
  if (file === 'printing.routes.ts' && /^\/workstations\//.test(route)) return 'DESKTOP_INTERNAL';
  if (['realtime.routes.ts', 'documents.routes.ts'].includes(file)) return 'INTERNAL_SERVICE';
  if (['admin.ts', 'backup.routes.ts', 'accounting.routes.ts', 'reports.routes.ts', 'settings.routes.ts', 'onboarding.routes.ts', 'posLayout.routes.ts', 'printing.routes.ts', 'insights.ts', 'user.routes.ts'].includes(file)) {
    return 'ADMIN_ONLY';
  }
  return 'USER_FACING';
};

const findFrontendBindings = (actualRoute) => {
  const chunks = actualRoute.split(/:[^/]+/).filter(chunk => chunk.length >= 2);
  return webSources
    .filter(source => chunks.every(chunk => source.content.includes(chunk)))
    .map(source => source.file)
    .slice(0, 4);
};

const parseRoutes = () => {
  const routes = [];
  for (const file of registeredModules) {
    const source = fs.readFileSync(path.join(routeDir, file), 'utf8');
    const matches = [...source.matchAll(/\bfastify\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/g)];
    for (let index = 0; index < matches.length; index += 1) {
      const match = matches[index];
      const nextIndex = matches[index + 1]?.index ?? source.length;
      const block = source.slice(match.index, nextIndex);
      const relativeRoute = match[2];
      const actualRoute = file === 'printing.routes.ts' ? `/printing${relativeRoute}` : relativeRoute;
      const directPermissions = [...block.matchAll(/requirePermission\(PERMISSIONS\.([A-Z0-9_]+)\)/g)].map(item => item[1]);
      const anyPermissions = [...block.matchAll(/requireAnyPermission\(\[([^\]]+)\]\)/g)]
        .flatMap(item => [...item[1].matchAll(/PERMISSIONS\.([A-Z0-9_]+)/g)].map(permission => permission[1]));
      const variablePermissions = block.match(/requireAnyPermission\((\w+)\)/)?.[1];
      const schema = block.match(/parseBody\((\w+)/)?.[1]
        || (block.includes('request.query') ? 'Query (inline)' : block.includes('request.body') ? 'Body (inline)' : '—');
      const bindings = findFrontendBindings(actualRoute);
      const classification = routeClass(file, relativeRoute);
      const status = ['DESKTOP_INTERNAL', 'INTERNAL_SERVICE'].includes(classification)
        ? 'INTERNAL_NOT_APPLICABLE'
        : bindings.length > 0 ? 'COMPLETE' : 'MISSING';
      routes.push({
        method: match[1].toUpperCase(), route: actualRoute, file, classification,
        permission: [...new Set([...directPermissions, ...anyPermissions])].join(', ') || variablePermissions || (file === 'auth.ts' ? 'PUBLIC/AUTH' : 'AUTHENTICATED'),
        schema,
        response: 'Typed/implicit service result',
        bindings,
        status
      });
    }
  }
  routes.push(
    { method: 'GET', route: '/health', file: 'index.ts', classification: 'INTERNAL_SERVICE', permission: 'PUBLIC', schema: '—', response: 'HealthResponse', bindings: findFrontendBindings('/health'), status: 'INTERNAL_NOT_APPLICABLE' },
    { method: 'GET', route: '/api/health', file: 'index.ts', classification: 'INTERNAL_SERVICE', permission: 'PUBLIC', schema: '—', response: 'HealthResponse', bindings: findFrontendBindings('/api/health'), status: 'INTERNAL_NOT_APPLICABLE' },
    { method: 'GET', route: '/api/meta', file: 'index.ts', classification: 'INTERNAL_SERVICE', permission: 'PUBLIC', schema: '—', response: 'ApiMeta', bindings: findFrontendBindings('/api/meta'), status: 'INTERNAL_NOT_APPLICABLE' }
  );
  return routes;
};

const capabilities = [
  ['Authentication and session security', 'USER_FACING', 'auth routes', 'Login / Change Password', 'COMPLETE', 'JWT refresh, forced password change and session-only storage are wired.'],
  ['Users, roles and permission overrides', 'ADMIN_ONLY', 'users + admin', 'User Management', 'COMPLETE', 'Route and action gates use the same permission catalog.'],
  ['POS sale, notes, add-ons, coupons and order types', 'USER_FACING', 'pos + discounts + addons', 'POS', 'COMPLETE', 'Server remains final authority for totals.'],
  ['Split bill by item/quantity', 'USER_FACING', 'POST /pos/orders/:orderId/split', 'Table Board modal', 'COMPLETE', 'Discount/fees allocated transactionally; no inventory/KDS duplication. Equal split is not claimed.'],
  ['Merge open bills/tables', 'USER_FACING', 'POST /pos/orders/merge', 'Table Board modal', 'COMPLETE', 'Only unpaid open dine-in checks; historical source orders retained.'],
  ['Table lifecycle and open checks', 'USER_FACING', 'restaurant table routes', 'Table Board + POS', 'PARTIAL', 'Open/add/delta KDS/transfer/settle/close are wired. Waiter, unsent count and aggregate kitchen state are not modeled by backend.'],
  ['Partial/split tender payment', 'USER_FACING', 'No safe endpoint', 'Hidden', 'BLOCKED_BY_BACKEND', 'Backend deliberately supports one-tender full settlement only.'],
  ['Returns, refund allocation and void', 'USER_FACING', 'pos returns/void', 'POS drawers', 'COMPLETE', 'Manager approvals and remaining quantities are enforced server-side.'],
  ['KDS tickets/stations/realtime', 'USER_FACING', 'kds + realtime', 'KDS / Kitchen Stations', 'COMPLETE', 'Delta tickets prevent re-sending old items.'],
  ['Printing, routes, templates and recovery', 'ADMIN_ONLY', 'printing routes', 'Printing pages', 'COMPLETE', 'Desktop worker endpoints remain internal and are not exposed as user actions.'],
  ['Inventory stock/movements/transfers/adjustments', 'USER_FACING', 'inventory routes', 'Inventory pages', 'COMPLETE', 'Mutations refresh related views and remain audited.'],
  ['Batch stocktake', 'USER_FACING', 'inventory stocktakes', 'Inventory Stocktake', 'COMPLETE', 'Null legacy draft id compatibility fixed; concurrency/reconciliation covered by tests.'],
  ['Purchase invoices/posting/returns', 'USER_FACING', 'purchase-invoices', 'Purchase Invoices', 'COMPLETE', 'Supplier selection, raw-material filtering and posting lifecycle are wired.'],
  ['Purchase orders and receiving documents', 'USER_FACING', 'No route/model', 'Hidden', 'BLOCKED_BY_BACKEND', 'No distinct purchase-order/GRN lifecycle exists; invoice is not mislabeled as a PO.'],
  ['Suppliers, payments and statements', 'USER_FACING', 'suppliers routes', 'Suppliers / Statement', 'COMPLETE', 'Statements include invoice-line detail and payments.'],
  ['Sales invoices and customer ledgers', 'USER_FACING', 'sales-invoices/customers', 'Sales / Customers', 'COMPLETE', 'Posting, payments, returns and receipt workflows are exposed.'],
  ['COA, journals, ledger and trial balance', 'ADMIN_ONLY', 'accounting routes', 'Accounting pages', 'COMPLETE', 'Posted entries cannot be edited and reversal is permission-gated.'],
  ['P&L, dedicated AR/AP and cash-account reports', 'ADMIN_ONLY', 'No dedicated report endpoints', 'Hidden', 'BLOCKED_BY_BACKEND', 'Existing ledgers are not relabeled as missing financial statements.'],
  ['Operational and inventory reports', 'ADMIN_ONLY', 'reports routes', 'Reports pages', 'PARTIAL', 'Sales, margins, sessions, inventory and waste exist; product/category/discount/return drill-down reports remain absent.'],
  ['Smart recommendations review', 'ADMIN_ONLY', 'insights routes', 'Smart Recommendations', 'COMPLETE', 'Dedicated approval permission, impact preview, validation and audit trail added.'],
  ['Actionable dashboard alerts', 'ADMIN_ONLY', 'dashboard + exceptions', 'Dashboard', 'PARTIAL', 'Core KPIs are live; some exception cards still lack entity-level drill-down.'],
  ['POS layout builder', 'ADMIN_ONLY', 'pos-layouts', 'Layout pages', 'PARTIAL', 'Validation/templates/station assignment exist; route stays experimental until full drag/drop E2E acceptance.'],
  ['First Run and editable onboarding', 'ADMIN_ONLY', 'onboarding routes', 'First Run / Edit Setup', 'COMPLETE', 'Same server settings are reused; CORS mutation methods fixed.'],
  ['Realtime scoped events', 'INTERNAL_SERVICE', 'events routes', 'Shared hook', 'COMPLETE', 'Short-lived event ticket; no access JWT in URL.'],
  ['LAN host/workstation runtime', 'DESKTOP_INTERNAL', 'lan routes', 'Device Config / LAN gate', 'COMPLETE', 'Host, client and single-PC modes are separated; elevated setup is packaged.'],
  ['Backup/restore lifecycle', 'ADMIN_ONLY', 'admin backups', 'Backup Management', 'COMPLETE', 'Data-preserving paths and restore controls are permission-gated.'],
  ['Discount rules and coupons', 'ADMIN_ONLY', 'discount routes', 'Discount Rules', 'COMPLETE', 'Validity, usage, customer binding and approval constraints are enforced.'],
  ['Delivery couriers/collection/commission', 'USER_FACING', 'delivery routes', 'POS / Couriers', 'COMPLETE', 'Pending orders, collection and commission workflows are exposed.'],
  ['Document metadata and sequences', 'INTERNAL_SERVICE', 'documents routes', 'Consumed by workflows', 'INTERNAL_NOT_APPLICABLE', 'No standalone navigation item is appropriate.'],
  ['Settings/navigation/theme', 'ADMIN_ONLY', 'settings + user settings', 'Settings / Sidebar', 'COMPLETE', 'Server defaults and per-user UI state are separated.']
];

const routes = parseRoutes();
const countBy = (field, value) => routes.filter(route => route[field] === value).length;
const missing = routes.filter(route => route.status === 'MISSING');
const linked = routes.filter(route => route.bindings.length > 0);
const escapeCell = (value) => String(value ?? '—').replaceAll('|', '\\|').replaceAll('\n', ' ');

const moduleRows = registeredModules.map(file => {
  const moduleRoutes = routes.filter(route => route.file === file);
  const classes = [...new Set(moduleRoutes.map(route => route.classification))].join(', ');
  const complete = moduleRoutes.filter(route => route.status === 'COMPLETE').length;
  const absent = moduleRoutes.filter(route => route.status === 'MISSING').length;
  const internal = moduleRoutes.filter(route => route.status === 'INTERNAL_NOT_APPLICABLE').length;
  return `| ${file} | ${moduleRoutes.length} | ${classes} | ${complete} | ${absent} | ${internal} |`;
}).join('\n');

const capabilityRows = capabilities.map(row => `| ${row.map(escapeCell).join(' | ')} |`).join('\n');
const endpointRows = routes.map(route => {
  const frontend = route.bindings.length ? route.bindings.join('<br>') : '—';
  return `| ${route.method} | \`${escapeCell(route.route)}\` | ${route.classification} | ${escapeCell(route.permission)} | ${escapeCell(route.schema)} | ${route.response} | ${frontend} | ${route.status} |`;
}).join('\n');

const document = `# Frontend–Backend Parity — DMS Restaurant POS

> Generated from the route modules actually registered by \`apps/api/src/index.ts\`, then augmented by manual tracing through services, permissions, screens and mutation handlers. Run \`node scripts/generate-frontend-backend-parity.js\` after adding or removing routes.

## Current result

- Registered route-method pairs: **${routes.length}** (includes \`/health\`, \`/api/health\` and \`/api/meta\`; the production API is under \`/api\`, while route rows below show the application route path).
- USER_FACING routes: **${countBy('classification', 'USER_FACING')}**.
- ADMIN_ONLY routes: **${countBy('classification', 'ADMIN_ONLY')}**.
- DESKTOP_INTERNAL routes: **${countBy('classification', 'DESKTOP_INTERNAL')}**.
- INTERNAL_SERVICE routes: **${countBy('classification', 'INTERNAL_SERVICE')}**.
- Routes with a detected frontend/shared-runtime binding: **${linked.length}**.
- User/admin routes with no direct frontend binding detected: **${missing.length}**. These are not automatically defects: detail endpoints, alternate mutations and shared worker routes may be consumed indirectly. The capability matrix below is the reviewed implementation decision.
- Reviewed capabilities: **${capabilities.length}** — ${capabilities.filter(row => row[4] === 'COMPLETE').length} COMPLETE, ${capabilities.filter(row => row[4] === 'PARTIAL').length} PARTIAL, ${capabilities.filter(row => row[4] === 'BLOCKED_BY_BACKEND').length} BLOCKED_BY_BACKEND, ${capabilities.filter(row => row[4] === 'INTERNAL_NOT_APPLICABLE').length} INTERNAL_NOT_APPLICABLE.

## Reviewed capability matrix

| Capability | Class | Backend route/service | Frontend screen/entry | Status | Evidence / decision |
|---|---|---|---|---|---|
${capabilityRows}

## Route module inventory

| Registered module | Routes | Classifications | Bound | No direct binding | Internal |
|---|---:|---|---:|---:|---:|
${moduleRows}

## Known gaps that remain intentionally hidden

1. **Partial/split tender settlement:** there is no safe allocation endpoint. The Table Board labels settlement as full single-tender and exposes no decorative partial-payment control.
2. **Purchase orders / receiving notes:** only purchase invoices exist. The UI does not present invoices as purchase orders or GRNs.
3. **Profit & Loss and dedicated AR/AP/cash reports:** no authoritative report contract exists. Existing ledger/trial-balance pages remain available without fabricating statements in React.
4. **Table waiter, unsent-item count and aggregate kitchen status:** these fields are not present on the table-board contract. The current UI shows only supported status, duration, bills, balance and payment state.
5. **Full report catalogue parity:** sales, margins, Z sessions, inventory and waste are live; dedicated product/category/discount/returns/purchasing drill-down reports require backend contracts.
6. **POS Layout Builder:** remains marked experimental in navigation until drag/drop, template recovery and station assignment receive complete Playwright coverage.

## Important completed corrections in this parity pass

- Stocktake start accepts legacy \`stocktakeId: null\`, current clients omit the key until a draft exists, and the UI prevents empty-catalog submissions with an Arabic explanation.
- Split bill is limited to unpaid open dine-in checks, allocates discount/service/tips transactionally, preserves the exact combined total, remains collectible through the table session and never repeats stock or KDS work.
- Merge bills retains source order history, sums stored financial components, reassigns existing KDS tickets, merges table sessions safely and never creates inventory or revenue again.
- Smart recommendations now have a dedicated approval permission, validated suggested values, a human impact preview, explicit approve/reject actions and audit logging.
- First Run PUT/PATCH/DELETE requests are permitted only through the configured trusted CORS origins.

## Full registered endpoint inventory

The “Frontend binding” column identifies concrete source files containing all static segments of the route. “MISSING” is a discovery signal, not an assertion that a standalone screen is always appropriate. Request schemas are named when the route calls \`parseBody\`; response schemas are still implicit for many legacy services and remain a documented typing gap.

| Method | Backend route | Class | Required permission | Request schema | Response schema | Frontend API function / screen | Status |
|---|---|---|---|---|---|---|---|
${endpointRows}
`;

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, document, 'utf8');
console.log(`Wrote ${path.relative(root, outputPath)} with ${routes.length} routes and ${capabilities.length} capabilities.`);
