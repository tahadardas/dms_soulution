# API Endpoints

المسار الرسمي هو `/api`. مسارات root ما زالت مسجلة مؤقتا للتوافق مع عملاء قدامى، ويجب اعتبارها deprecated.

| Area | Method | Endpoint | Purpose |
| --- | --- | --- | --- |
| Health | GET | `/api/health` | فحص جاهزية API |
| Health | GET | `/health` | توافق مؤقت |
| Meta | GET | `/api/meta` | معلومات التطبيق والبيئة ومسار DB masked |
| Auth | POST | `/api/auth/login` | تسجيل الدخول |
| Auth | POST | `/api/auth/refresh` | تحديث access token |
| Auth | POST | `/api/auth/change-password` | تغيير كلمة المرور |
| POS | POST | `/api/pos/sessions/open` | فتح جلسة صندوق |
| POS | POST | `/api/pos/sessions/close` | إغلاق جلسة صندوق |
| POS | GET | `/api/pos/sessions/active` | الجلسة النشطة |
| POS | GET | `/api/pos/sessions/:sessionId/stats` | تقرير الجلسة |
| POS | GET | `/api/pos/products` | منتجات POS |
| POS | POST | `/api/pos/orders` | إنشاء طلب POS |
| POS | GET | `/api/pos/orders` | قائمة الطلبات |
| POS | POST | `/api/pos/orders/:orderId/void` | إلغاء طلب |
| POS | POST | `/api/pos/returns` | مرتجع POS |
| POS | POST | `/api/pos/cash-in` | إدخال نقد |
| POS | POST | `/api/pos/cash-out` | إخراج نقد |
| POS | GET | `/api/pos/orders/pending-delivery` | طلبات الديليفري المعلقة |
| POS | POST | `/api/pos/orders/:orderId/collect-delivery` | تحصيل ديليفري |
| Invoices | POST | `/api/purchase-invoices` | إنشاء فاتورة شراء |
| Invoices | POST | `/api/purchase-invoices/:id/post` | ترحيل فاتورة شراء |
| Invoices | POST | `/api/purchase-invoices/:id/return` | عكس فاتورة شراء |
| Invoices | POST | `/api/sales-invoices` | إنشاء فاتورة مبيعات |
| Invoices | POST | `/api/sales-invoices/:id/post` | ترحيل فاتورة مبيعات |
| Invoices | POST | `/api/sales-invoices/:id/payments` | تسجيل دفعة |
| Invoices | POST | `/api/sales-invoices/:id/return` | عكس فاتورة مبيعات |
| Accounting | GET | `/api/accounting/accounts` | دليل الحسابات |
| Accounting | POST | `/api/accounting/accounts` | إنشاء حساب |
| Accounting | POST | `/api/accounting/entries` | إنشاء قيد |
| Accounting | POST | `/api/accounting/entries/:id/post` | ترحيل قيد |
| Accounting | POST | `/api/accounting/entries/:id/reverse` | عكس قيد |
| Reports | GET | `/api/reports/sales` | تقرير المبيعات |
| Reports | GET | `/api/reports/inventory` | تقرير المخزون |
| Reports | GET | `/api/reports/margins` | تقرير الهوامش |
| Reports | GET | `/api/reports/sessions-z` | Z Report للجلسات |
| Reports | GET | `/api/accounting/reports/trial-balance` | ميزان المراجعة |
| Reports | GET | `/api/accounting/reports/ledger` | دفتر الأستاذ |
| Printing | GET | `/api/printing/jobs` | مهام الطباعة |
| Printing | POST | `/api/printing/jobs/:id/lock` | حجز مهمة طباعة |
| Printing | POST | `/api/printing/jobs/:id/complete` | إنهاء مهمة طباعة |
| Printing | POST | `/api/printing/jobs/:id/fail` | تعليم مهمة كفاشلة |
| Printing | GET | `/api/printing/printers` | الطابعات |
| Printing | POST | `/api/printing/printers` | إنشاء طابعة |
| Printing | GET | `/api/printing/templates` | قوالب الطباعة |
