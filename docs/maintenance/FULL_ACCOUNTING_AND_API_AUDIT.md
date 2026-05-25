# Full Accounting And API Audit

Date: 2026-05-26

## Scope

تم تنفيذ صيانة incremental بدون حذف POS أو Accounting أو Inventory أو Invoices أو Printing. التغييرات تمت عبر commits منطقية، مع الحفاظ على root routes مؤقتا للتوافق.

## API Configuration

- Web browser dev default: `/api`.
- Electron dev default: `http://localhost:3000`.
- Electron production default: `http://127.0.0.1:4780`.
- DeviceConfig يدعم manual/LAN override في Web وElectron dev.
- `buildApiUrl(baseUrl, path)` يمنع `/api/api` ويدعم الحالات المطلوبة في الاختبارات.

## API Fetch/Auth

- `ApiError` يحتوي `status`, `code`, `message`, `path`, `method`, `details`.
- `NetworkError` يفرق بين `NETWORK_ERROR` و`TIMEOUT`.
- timeout افتراضي 15000ms.
- response غير JSON لا يسبب انهيار التطبيق.
- عند 401 يتم refresh مرة واحدة ثم إعادة الطلب.
- فشل refresh يؤدي إلى logout برسالة: "انتهت الجلسة، الرجاء تسجيل الدخول مجدداً."
- network failure لا يؤدي إلى logout.

## Backend Routes

- `/api` هو prefix الرسمي.
- root routes موجودة مؤقتا للتوافق.
- تمت إضافة:
  - `GET /health`
  - `GET /api/health`
  - `GET /api/meta`

## Validation

تمت إضافة Zod validation للملفات الحرجة:

- `apps/api/src/routes/pos.routes.ts`
- `apps/api/src/routes/invoice.routes.ts`
- `apps/api/src/routes/accounting.routes.ts`

أخطاء validation ترجع status 400 مع `code = VALIDATION_ERROR` و`details` للحقول.

## Sales Invoices

- `InvoiceService` يحتوي:
  - `postSalesInvoice`
  - `reversePostedSalesInvoice`
  - `recordSalesInvoicePayment`
- تمت إضافة test contract يمنع route من استدعاء method غير موجود.
- ترحيل المبيعات يتحقق من العميل، receivable account، الفرع، DRAFT، والسطور.
- الخصومات تظهر كـ debit على حساب الخصومات بدلا من تخفيض الإيراد فقط.
- COGS يحسب من average cost عند البيع.
- القيد متوازن ويتم تحديث document إلى POSTED.

## Purchase Invoices

- VAT Input لا تدخل ضمن Inventory.
- landed cost يوزع على السطور.
- خصم الفاتورة العام يوزع على السطور حتى يطابق average cost قيد المخزون.
- Supplier Payable يساوي صافي الفاتورة + landed cost + VAT.
- تمت إضافة اختبارات: بدون ضريبة، مع ضريبة، مع خصم، مع landed cost، ومع combo.

## POS Accounting

- تم اختبار `CASH`, `CARD`, `TRANSFER`, `CREDIT` وطلبات الديليفري المعلقة.
- كل قيود POS المختبرة متوازنة.
- `deliveryAccountingPolicy` يدعم:
  - `RECOGNIZE_ON_ORDER`
  - `RECOGNIZE_ON_COLLECTION`
  - `RECOGNIZE_ON_DELIVERY`
- الافتراضي: `RECOGNIZE_ON_COLLECTION`.
- الطلب المعلق لا يخفض المخزون ولا يسجل COGS حتى التحصيل.
- عند `RECOGNIZE_ON_ORDER` يتم استخدام receivable ثم إقفاله عند التحصيل.

## POS Session Close

`expected_cash` يعتمد على:

```text
opening_cash + cash payments + cash in - cash refunds - cash out
```

ولا يحتسب card أو transfer أو credit أو pending delivery غير المحصل. تقرير الجلسة يعرض breakdown للنقد والبطاقة والتحويل والآجل والديليفري المعلق والمرتجعات والخصومات وCOGS وgross margin.

## Electron/Startup

- JWT/refresh secrets في production تولد محليا أول مرة في `C:\DMS\config\secrets.json`.
- `webSecurity` لا يكون `false` في production.
- DevTools في production تتطلب `DMS_DEBUG=true`.
- سكربتات التشغيل تعرض:
  - API dev: 3000
  - Web dev: 5173
  - Electron packaged API: 4780
- السكربتات تتحقق من Node >= 18 و`node_modules` وport 3000، ولا تغلق النافذة مباشرة عند الخطأ.

## Files Changed

- `apps/web/src/config/apiConfig.ts`
- `apps/web/src/lib/api.ts`
- `apps/web/src/context/AppConfigContext.tsx`
- `apps/web/src/context/AuthContext.tsx`
- `apps/web/src/pages/DeviceConfigPage.tsx`
- `apps/api/src/index.ts`
- `apps/api/src/routes/validation.ts`
- `apps/api/src/routes/pos.routes.ts`
- `apps/api/src/routes/invoice.routes.ts`
- `apps/api/src/routes/accounting.routes.ts`
- `apps/api/src/services/invoiceService.ts`
- `apps/api/src/services/pos.service.ts`
- `apps/api/src/db/migrations/0029_pos_delivery_accounting_policy.ts`
- `apps/desktop/src/main.ts`
- `start-api.bat`, `start-web.bat`, `start-desktop.bat`, `start.bat`
- `docs/API_CONFIGURATION.md`
- `docs/API_ENDPOINTS.md`
- `docs/ACCOUNTING_FLOWS.md`
- `docs/POS_ACCOUNTING_POLICY.md`
- `docs/TEST_SCENARIOS_ACCOUNTING.md`

## Verification

| Command | Result |
| --- | --- |
| `npm install` | Passed; 7 high severity npm audit findings remain |
| `npm run typecheck --workspaces --if-present` | Passed |
| `npm run build` | Passed |
| `npm run test --workspace=@dms/api` | Passed: 61 tests |
| `npm run db:verify --workspace=@dms/api` | Passed |
| `npx vitest run apps/web/src/lib/api.test.ts` | Passed: 4 tests |

## Remaining Risks

- npm audit findings remain outside this maintenance scope.
- `RECOGNIZE_ON_DELIVERY` currently maps to collection behavior because there is no standalone delivered event in `POSService`.
- Root API routes should be removed only in a future breaking-change release after clients are migrated to `/api`.
