# Accounting Flows

## Sales Invoice Posting

عند ترحيل فاتورة مبيعات `DRAFT`:

- يتم التحقق من العميل، حساب الذمم المدينة، الفرع، والسطور.
- يتم خصم المخزون لكل سطر عبر weighted average cost وقت البيع.
- يتم إنشاء قيد متوازن:

| Debit | Credit |
| --- | --- |
| Customer Receivable | Sales Revenue |
| Sales Discount, if any | VAT Output, if any |
| COGS | Inventory |

يتم تحديث الفاتورة إلى `POSTED` وربط `journal_entry_id` وتحديث الوثيقة الموحدة إلى `POSTED`.

## Purchase Invoice Posting

عند ترحيل فاتورة شراء:

- يتم التحقق من المورد وحساب payable والفرع والسطور.
- يتم توزيع `landed_cost_amount` على السطور حسب صافي قيمة السطر.
- يتم توزيع خصم الفاتورة العام على السطور حتى تتطابق تكلفة المخزون مع القيد.
- لا تدخل VAT Input ضمن Inventory.

| Debit | Credit |
| --- | --- |
| Inventory, net after discounts plus landed cost | Supplier Payable |
| VAT Input, if any |  |

Supplier Payable يساوي صافي الفاتورة بعد الخصومات + landed cost + VAT.

## Payments

- دفعة فاتورة مبيعات تنشئ Customer Receipt وتخفض الذمم المدينة.
- دفعة مورد تنشئ Supplier Payment وتخفض الذمم الدائنة.
- لا يتم قبول دفعة مبيعات قبل ترحيل الفاتورة.

## Returns

- عكس فاتورة مبيعات POSTED يعيد المخزون ويعكس القيد الأصلي ويربط مستند المرتجع بالمصدر.
- عكس فاتورة شراء POSTED يخرج المخزون ويعكس القيد الأصلي ويربط مستند المرتجع بالمصدر.
- لا يسمح بعكس فاتورة غير POSTED.
