# POS Accounting Policy

## Payment Methods

كل قيد POS يجب أن يكون متوازنا: total debit = total credit.

| Method | Debit |
| --- | --- |
| `CASH` | Cash |
| `CARD` | Bank |
| `TRANSFER` | Bank |
| `CREDIT` | Customer Receivable |

القيد القياسي للبيع:

| Debit | Credit |
| --- | --- |
| Cash/Bank/Customer Receivable | Sales Revenue |
| Sales Discount, if any | Service Charge Revenue, if any |
| COGS | Tips Payable, if any |
|  | Inventory |

## Delivery Accounting Policy

الإعداد `pos.deliveryAccountingPolicy` يدعم:

- `RECOGNIZE_ON_COLLECTION` وهو الافتراضي.
- `RECOGNIZE_ON_ORDER`.
- `RECOGNIZE_ON_DELIVERY`.

### RECOGNIZE_ON_COLLECTION

طلب الديليفري المعلق لا يخفض المخزون ولا يسجل COGS عند الإنشاء. عند التحصيل:

- يتم تخفيض المخزون.
- يتم تسجيل Sales Revenue و COGS.
- إذا كان التحصيل نقدا يدخل فقط في جلسة التحصيل، وليس جلسة إنشاء الطلب.

### RECOGNIZE_ON_ORDER

عند إنشاء طلب ديليفري مؤجل:

- Dr Delivery Receivable أو Customer Receivable.
- Cr Sales Revenue.
- Dr COGS.
- Cr Inventory.

عند التحصيل:

- Dr Cash/Bank.
- Cr Delivery Receivable أو Customer Receivable.

### RECOGNIZE_ON_DELIVERY

حاليا يتم التعامل معه مثل `RECOGNIZE_ON_COLLECTION` لأن النظام لا يملك حدث تسليم منفصل عن التحصيل في الخدمة الحالية.

## POS Session Close

`expected_cash` يحسب:

```text
opening_cash + cash payments + cash in - cash refunds - cash out
```

ولا يدخل فيه:

- card
- transfer
- credit
- pending delivery غير المحصل

تقرير الجلسة يعرض: نقد، بطاقة، تحويل، آجل، ديليفري معلق، مرتجعات، خصومات، COGS، و gross margin.
