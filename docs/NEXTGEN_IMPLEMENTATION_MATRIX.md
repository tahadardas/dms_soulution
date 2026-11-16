# DMS NextGen — مصفوفة التنفيذ الفعلية

آخر تحديث: 2026-10-01 — إصدار Desktop الحالي: `1.4.10`

هذه المصفوفة تسجل ما نُفذ في الشيفرة الحالية فقط. لا تعني كلمة `DONE` نجاح اختبار عتاد أو بنية خارجية غير متاحة.

| المرحلة | الحالة | الأثر الفعلي | الملفات/الإصدارات | دليل القبول |
|---|---|---|---|---|
| TanStack Query | `DONE` للأساس، `PARTIAL` للترحيل التدريجي | QueryClient واحد، مفاتيح معزولة بحسب الخادم وهوية التثبيت ووضع التشغيل والمستخدم والفرع، وصول LAN حتى عند غياب الإنترنت العام، وعدم إعادة mutations تلقائيًا. نُقلت فواتير المبيعات وحركات المخزون كنموذجين فعليين. | `@tanstack/react-query 5.104.0`; `apps/web/src/query/*`; `apps/web/src/main.tsx`; `SalesInvoicesPage.tsx`; `InventoryMovementsPage.tsx` | `queryKeys.test.ts`: 3 اختبارات ناجحة. تغيير الهوية يلغي ويزيل نطاق cache السابق فقط. بقية الصفحات تنتقل تدريجيًا دون المساس بسلة POS أو outbox. |
| Decimal Money | `PARTIAL` مقصود | primitives مالية canonical string، سياسة عملة صريحة، تقريب نصف لأعلى، وتوزيع largest-remainder ثابت. رُبطت فعليًا بإنشاء/تعديل فواتير البيع والشراء وتوزيع خصم الفاتورة والتكلفة الواصلة. | `decimal.js 10.6.0`; `packages/shared/src/money/*`; `apps/api/src/services/invoiceService.ts` | 6 اختبارات وحدة ناجحة + 13 اختبار فواتير بيع/شراء ناجح، ومنها 0.1 و12.5% و1,250,000. لم يتغير نوع أعمدة SQLite ولم تُضف migration. ما زال تعميم primitives على كل مسارات POS/التقارير عملًا منفصلًا عالي المخاطر. |
| TanStack Table | `PARTIAL` | مكون headless موحد يدعم sorting/filtering/pagination controlled، إخفاء وترتيب وعرض الأعمدة المحفوظة، تغيير العرض، لوحة مفاتيح، لمس، sticky header وحالات loading/empty/error/permission. فواتير البيع وحركات المخزون تستخدمان paging/filter/sort من الخادم وإجماليات جميع النتائج المفلترة. | `@tanstack/react-table 8.21.3`; `packages/ui/src/components/DMSDataTable.*`; `SalesInvoicesPage.tsx`; `InventoryMovementsPage.tsx`; خدمات ومسارات الفواتير والمخزون | اختبارا UI + اختبارات API يثبتان stable paging وإجماليات POSTED والمخزون لكامل الفلتر. نقل القيود والمستخدمين ومهام الطباعة يتم على دفعات مستقلة بعد توحيد عقود APIs الخاصة بها. |
| React Virtuoso | `NOT NEEDED` | لم تُضف مكتبة أو مسار virtualization منافس؛ التقسيم الخادمي يبقي DOM محدودًا. | `scripts/benchmark-admin-table.cjs` | آخر production SSR benchmark: 25 صف p95=`3.92ms`، 200 صف p95=`19.29ms`، والقرار `PAGINATION_SUFFICIENT`. هذا ليس ادعاءً بقياس paint على عتاد المطعم. |
| XState | `NOT NEEDED` | لم يُضف state machine لمجرد التعقيد. حالات المستندات والجلسات والصلاحيات تبقى server-authoritative، والتدفقات الحالية لا تقدم دليل انحدار transitions يبرر dependency جديدة. | لا dependency جديدة | القرار معماري وقابل للمراجعة إذا أُنجز split tender متعدد الخطوات أو ظهر خلل transition قابل لإعادة الإنتاج. |
| Electron Updater | `PARTIAL` — الكود آمن، النشر الخارجي `BLOCKED` | خدمة main-process فقط، قناة HTTPS ثابتة من بيئة التشغيل لا renderer، تنزيل/تثبيت يدويان، تحقق ناشر fail-closed، preflight للجلسات/KDS/الطباعة/الجرد/المساحة، ونسخة DB مفحوصة قبل التثبيت. UI عربية/إنجليزية ضمن الإعدادات. | `electron-updater 6.8.9`; `apps/desktop/src/updatePolicy.ts`; `updateService.ts`; `main.ts`; `preload.ts`; `apps/web/src/pages/settings-components/UpdateSettings.tsx` | 3 اختبارات سياسة ناجحة وبناء Desktop ناجح. اختبار A→B والتوقيع الحقيقي/الحزمة التالفة غير منفذ لعدم توفر شهادة Authenticode وخادم HTTPS موقّع؛ لذلك التحديث OFF افتراضيًا. |
| Sentry / Diagnostics | `DONE` للتشخيص المحلي، Sentry `BLOCKED` | لم تُثبت تبعية سحابية ولم يحدث أي إرسال. أضيف تصدير JSON محلي allowlist من Electron، وفحص DB دون سجلات أو مسارات أو PII، وسياسة خصوصية داخل الواجهة والوثائق. | `apps/desktop/src/localDiagnostics.ts`; `localDiagnostics.test.ts`; `docs/DIAGNOSTICS_PRIVACY.md` | اختبار privacy allowlist ناجح ويثبت إسقاط الاسم والهاتف والتوكن ومسار DB المحقونة. Sentry يحتاج DSN وسياسة منشورة وموافقة مالك المنشأة قبل أي تثبيت. |

## عقود البيانات الجديدة

- `GET /sales-invoices` يحتفظ بالعقد القديم عند عدم إرسال paging. عند إرسال `page/pageSize/search/sortBy/sortDir` يعيد `items + pagination + summary`، وتأتي `summary` من جميع النتائج المفلترة لا من الصفحة الحالية.
- Query keys تبدأ بنطاق: `runtimeMode + serverInstallationId + server URL + userId + branchId`.
- Money primitives تعيد decimal strings؛ التحويل إلى `number` موجود فقط عند حدود SQLite القديمة المتوافقة.
- IPC التحديث محصور في: قراءة الحالة، الفحص، التنزيل، التثبيت. لا يقبل renderer عنوان feed أو اسم ناشر.
- IPC التشخيص يسمح فقط بحفظ snapshot محلي منقح بعد اختيار المستخدم للمسار.

## قاعدة البيانات

لا توجد migration جديدة ضمن حزمة NextGen هذه، ولم تتغير أعمدة المال التاريخية أو بيانات العملاء أو القوالب. تغييرات الخدمات متوافقة مع SQLite REAL الحالي وتقرّب إلى منزلتين وفق السياسة المعلنة.

## الاختبارات الخارجية غير المنفذة

- Windows Authenticode release A→B وخادم تحديث HTTPS وقناة beta/stable: `NOT TESTED / BLOCKED`.
- طابعات 58/80 مم فعلية بعد التحديث: `NOT TESTED` ضمن هذه الدفعة.
- HOST + محطتا WORKSTATION + KDS على أجهزة منفصلة: `NOT TESTED` ضمن هذه الدفعة؛ اختبارات LAN البرمجية تسجل منفصلة عند تشغيلها.
- Sentry opt-in: `NOT INSTALLED` عمدًا، لأن DSN والموافقة وسياسة النشر غير متوفرة.

## نتيجة التحقق الآلي لهذه الدفعة

- `npm test`: **122/122** ناجحًا عبر 31 ملفًا.
- `npm test --workspace=@dms/api`: **197/197** ناجحًا، ويتضمن fresh DB، upgrade حتى آخر migration، سلامة النسخ، المحاسبة، POS، المرتجعات، الطباعة، LAN والتزامن.
- `npm run test:e2e:sales`: **1/1** ناجحًا؛ إنشاء فاتورة سطرين، refresh، ترحيل وسداد كامل.
- `npm run test:lan-host`: **PASS** على Host محلي مع قاعدة معزولة.
- `npm run typecheck`, `npm run lint`, `npm run check:i18n`, `npm run build`, `npm run verify:package`: **PASS**.
- `npm run benchmark:tables`: القرار **PAGINATION_SUFFICIENT**؛ لذلك لم تثبت `react-virtuoso`.
