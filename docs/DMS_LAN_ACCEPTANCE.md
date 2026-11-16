# DMS LAN Edition — تقرير القبول

تاريخ التنفيذ: 2026-09-26  
البيئة الآلية: Windows 10.0.26200، Electron 41.10.3، قواعد SQLite مؤقتة ومعزولة.  
النتيجة: تنفيذ LAN مكتمل برمجيًا، والحزمة Release Candidate إلى أن تنجح اختبارات إعادة التشغيل والطابعات على أجهزة المطعم الفعلية.

لم تُستخدم أو تُعدّل قاعدة بيانات المطعم في أي اختبار. اختبارات الترقية والاستعادة استخدمت نسخًا مؤقتة فقط.

## المعمارية المنفذة

- `SINGLE_PC`: واجهة Desktop وAPI محلي واحد على loopback، مع ترقية إعدادات النسخ القديمة تلقائيًا دون إعادة First Run.
- `HOST`: API مركزي وقاعدة SQLite وحيدة محلية تحت `C:\DMS`، واجهة Web production، Task Scheduler عند إقلاع Windows تحت `SYSTEM`، lock لمالك قاعدة البيانات، وحالة تشغيل وصيانة مركزية.
- `WORKSTATION`: واجهة Desktop محلية فقط؛ لا تبدأ API ولا تفتح أو تنشئ قاعدة مطعم. تثبّت هوية HOST وتتصل بهوية Agent محفوظة بواسطة Windows DPAPI.
- الطباعة: `POS → HOST API → print_jobs + route snapshot → device-bound Agent → Windows printer`؛ خروج الموظف لا يلغي هوية Agent، وإلغاء المحطة يوقفها.
- Realtime: تذاكر SSE قصيرة العمر ولمرة واحدة، مع نطاق فرع/صلاحية، دون Access JWT في عنوان URL.

## الملفات الرئيسية التي تغيرت لهذه المهمة

- Shared: `packages/shared/src/schemas/runtimeConfig.ts`, `packages/shared/src/schemas/runtimeConfig.test.ts`, `packages/shared/src/permissions.ts`, `packages/shared/src/index.ts`.
- API: `apps/api/src/index.ts`, `apps/api/src/config/security.ts`, `apps/api/src/config/permissions.ts`, `apps/api/src/runtime/serverLock.ts`, `apps/api/src/runtime/webHosting.ts`, `apps/api/src/middleware/deviceAgent.ts`, `apps/api/src/routes/lan.routes.ts`, `apps/api/src/routes/onboarding.routes.ts`, `apps/api/src/routes/realtime.routes.ts`, `apps/api/src/routes/printing.routes.ts`, `apps/api/src/routes/backup.routes.ts`, `apps/api/src/services/lanIdentityService.ts`, `apps/api/src/services/realtimeTicketService.ts`، وعزل الفروع في POS/KDS/session services.
- Desktop: `apps/desktop/src/main.ts`, `apps/desktop/src/preload.ts`, `apps/desktop/src/runtimeConfig.ts`, `apps/desktop/src/hostRuntime.ts`, `apps/desktop/src/runtimeConfig.test.ts`, `apps/desktop/scripts/configure-lan-host.ps1`, `apps/desktop/scripts/start-dms-host.ps1`, `apps/desktop/scripts/host-bootstrap.cjs`, `apps/desktop/electron-builder.json5`.
- Web: `apps/web/src/components/LanSetupGate.tsx`, `apps/web/src/components/LanSetupGate.css`, `apps/web/src/components/NetworkStatusBanner.tsx`, `apps/web/src/pages/DeviceConfigPage.tsx`, `apps/web/src/styles/DeviceConfigPage.css`, `apps/web/src/hooks/useRealtimeEvents.ts`, `apps/web/src/context/AppConfigContext.tsx`, `apps/web/src/main.tsx`, ملفات الترجمة العربية/الإنكليزية وtypes الخاصة بـElectron.
- تحقق وتوثيق: `scripts/verify-package.js`, `scripts/lan-host-smoke.js`, `docs/DMS_LAN_INSTALL.md`, وهذا التقرير.

## المهاجرات الجديدة

- `0063_lan_runtime_identity.ts`: هوية تثبيت HOST، أكواد pairing لمرة واحدة، خصائص أمان وحالة محطات العمل، وحالة صيانة الخادم.
- `0064_agent_credential_rotation.ts`: انتهاء وتجديد credentials محدودة للـAgent.
- `0065_host_lifecycle.ts`: حالات `STARTING/READY/DEGRADED/STOPPED/UPDATING` وPID وheartbeat والخطأ الأخير.

المهاجرات forward-only؛ لم تتغير IDs أو ملفات migration التاريخية. اختبار نسخة عند `0054` حفظ المستخدم والمنتج والطلب والسطر وقالب العميل ثم طبق `0055…0065`، أنشأ backup قبل migration، أعاد `integrity_check=ok` و`foreign_key_check=0` وحافظ على الأعداد والبيانات. اختبار مستقل عند `0062` طبق `0063…0065` وحافظ على المنتجات والمستخدمين والقوالب والمحطة القديمة وهوية الخادم المستقرة.

## نتائج LAN 01–22

| الاختبار | الحالة | الدليل أو سبب عدم التشغيل |
|---|---|---|
| 01 — ترقية SINGLE_PC قديم | NOT RUN | اختبار runtime يثبت التحويل إلى SINGLE_PC دون تحريك/مسح DB، واختبارات الطباعة المحلية ناجحة؛ لم تُنفذ ترقية مثبت قديم على جهاز staging فعلي. |
| 02 — HOST مستقل عن نافذة الكاشير | NOT RUN | `npm run test:lan-host` نجح فعليًا لـAPI وهوية HOST وWeb/KDS/assets على DB مؤقتة، والحزمة تحتوي Boot Task؛ إغلاق GUI والتحقق بعد reboot يحتاج تثبيت Windows فعلي. |
| 03 — CLIENT بلا API/DB | NOT RUN | اختبارات startup policy تثبت `CONNECT_WORKSTATION` دون local API، وpackage audit يثبت الفصل؛ لم يُراقب `C:\DMS` على تثبيت Client نظيف فعلي. |
| 04 — Onboarding بعيد محدود | PASS | status بعيد minimal؛ progress/complete/edit مرفوضة؛ HOST المحلي يستعيد الـdraft ويكمل المسار. |
| 05 — بيع متزامن وNegative OFF | PASS | اختبار central concurrency يقبل نتيجة واحدة فقط ويحفظ مخزونًا غير سالب. |
| 06 — بيع متزامن وNegative ON | PASS | العمليتان تُقبلان مرة واحدة والرصيد النهائي صحيح على DB المركزية. |
| 07 — طاولة مشتركة ومحطتان | PASS | فتح واحد، منع جلستين، إضافة لاحقة وdelta KOT، idempotent replay، تسوية، ومنع إغلاق غير المدفوع. |
| 08 — CASH/CARD ومرتجع بعد الخصم | NOT RUN | اختبارات النقد والبطاقة وZ وتوزيع خصم المرتجع كلها ناجحة منفردة على DB المركزية؛ سيناريو جهازين الفعلي المركب لم يُشغّل على LAN جهازين. |
| 09 — Stocktake concurrency | PASS | بيع بعد baseline يولد conflict، والمصالحة الصريحة تحفظ البيع، وإعادة الاعتماد لا تكرر الحركة. |
| 10 — توجيه A/B ومطبخ وSSE | PASS | route snapshot يعزل إيصالات A/B، KOT يذهب لمحطة المطبخ، ASK/AUTO مستقلان، وSSE فرعي ومحدود الصلاحية. إخراج الورق الفعلي مشمول في Test 20. |
| 11 — منع انتحال deviceKey | PASS | Agent A لا يستطيع طلب Jobs B، المحاولة مسجلة في audit، ولا تتسرب مهمة B. |
| 12 — Agent مستقل عن JWT الموظف | PASS | endpoint الطباعة يقبل `DMS-Agent` وحده لمهام الجهاز، بلا employee JWT؛ rotation/revoke مختبران. |
| 13 — retry UUID بعد انقطاع الرد | PASS | UUID نفسه يعيد DTO الأصلي دون تكرار order/journal/stock/KDS/print job. |
| 14 — WAN/LAN outage | NOT RUN | banner يعتمد health + Server ID ولا يعتمد `navigator.onLine`، والـoutbox لا يؤكد العملية قبل HOST؛ قطع الشبكة وإعادتها فعليًا لم يُنفذ. |
| 15 — عزل الفروع | PASS | POS orders وKDS tickets/tables/sessions وSSE مقيدة بالفرع؛ المعرف المخمّن لا يعبر النطاق. |
| 16 — Browser من جهاز آخر | NOT RUN | Host smoke نجح لـ`/`, `/login`, `/dashboard`, `/kds`, `/uploads` وJSON 404 ومنع source maps؛ لم يُفتح من كمبيوتر LAN ثانٍ. |
| 17 — خادم صحيح باسم وهوية خاطئة | PASS | اختبار Desktop يرفض Host صحيًا عند اختلاف Server Installation ID، ويرفض API compatibility غير المتوافق. |
| 18 — reboot HOST/CLIENT وغموض PRINTING | NOT RUN | Boot Task وrestart-on-failure packaged، وPRINTING لا يُعاد تلقائيًا في الاختبارات؛ reboot فعلي لم يُنفذ. |
| 19 — migration/backup/restore | PASS | اختبارات `0054→0065` و`0062→0065` سليمة؛ restore route يرفض خارج الصيانة وينجح بعد تفعيلها مع integrity/FK checks. |
| 20 — printer/driver و80/58 | NOT RUN | اختبارات CSS/HTML و20 صنفًا والعربية الطويلة وعدم أسعار KOT وleases/retry ناجحة؛ قياس الورق وdriver مفقود يحتاج طابعات فعلية. |
| 21 — أمن الإنتاج | PASS | CORS production،JWT-free SSE URL، RBAC/branch،pairing،rotation/revoke والانتحال مختبرة؛ لا تُكشف مسارات DB في meta. |
| 22 — تدقيق حزمة الإصدار | PASS | `verify:package` يثبت Web/API/migrations/runtime scripts، appId ثابت، uninstall يحفظ البيانات، ولا DB/env/credentials داخل build؛ NSIS x64 بُني. |

## أوامر التحقق

| الأمر | النتيجة |
|---|---|
| `npm ci` | PASS — 729 package، وصفر ثغرات npm معلنة. |
| `npm test --workspace=@dms/api` | PASS — يشمل LAN والمخزون والطباعة والجرد والطاولات والمرتجعات والمهاجرات. |
| `npm test` | PASS — Shared/Web/Desktop unit tests. |
| `npm run typecheck` | PASS. |
| `npm run lint` | PASS بلا warnings. |
| `npm run build` | PASS لـShared/UI/API/Web/Desktop. |
| `npm run test:lan-host` | PASS على HTTP فعلي وDB مؤقتة. |
| `npm run verify:package` | PASS. |
| `npm run dist --workspace=@dms/desktop` | PASS — NSIS x64. |

## خطوات القبول الفيزيائي المتبقية

1. خذ backup موثوقًا من المطعم واستعده على جهاز staging، ثم ثبّت الإصدار فوق النسخة القديمة وتحقق من الطلبات والمنتجات والقوالب والطابعات.
2. اختر HOST، وافق على UAC، أغلق الواجهة، وتحقق أن `/api/health` يعمل؛ أعد تشغيل Windows قبل تسجيل الدخول وكرر الفحص.
3. ثبّت Clientين ومطبخًا، اربط كل واحد برمز لمرة واحدة، وتحقق أن أي Client لا ينشئ `C:\DMS\data\dms.db`.
4. نفذ Tests 08 و14 و16 من أجهزة LAN فعلية، ثم Test 18 بإعادة تشغيل HOST/CLIENT أثناء وجود مهمة `PRINTING` للمصالحة اليدوية.
5. اطبع رول 58 و80 مم: اسم عربي طويل، 20 صنفًا، ملاحظات مختلطة، Receipt وKOT؛ افصل الطابعة واحذف driver مؤقتًا وتحقق من FAILED/retry بلا إعادة صامتة.

تعليمات التثبيت والتحويل الآمن والجدار الناري والصيانة والاستعادة موجودة في `docs/DMS_LAN_INSTALL.md`.
