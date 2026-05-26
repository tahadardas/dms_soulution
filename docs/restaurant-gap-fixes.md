# Restaurant Gap Fixes

## المنجز

تم تنفيذ مراحل حرجة لتحويل POS العام باتجاه Restaurant Management System:

- عقد POS صار صريحاً عبر `CreatePOSOrderSchema` في `@dms/shared` بدون `passthrough` للطلب الحساس.
- تم منع تسريب تكلفة المنتجات من `/pos/products` عبر `POSProductDTO`.
- تم تقوية JWT عبر `token_version` وقراءة المستخدم من قاعدة البيانات في كل طلب.
- أضيفت صفحة تنبيهات نقص المخزون وودجت لوحة التحكم.
- أضيفت إدارة مناطق وطاولات المطعم، جلسات الطاولات، وأحداث النقل/الدمج.
- أضيفت شاشة KDS فعلية مع تذاكر مطبخ ومحطات وتحويل حالات عبر API وواجهة عربية.
- أضيف SSE realtime للأحداث العامة وKDS.
- أضيف Split/Merge/Transfer آمن بدون خصم مخزون أو COGS مكرر.
- أضيف Waste/Spoilage workflow كحركة مخزون مستقلة عن المبيعات.
- أضيفت قواعد خصم وكوبونات مع تحقق usage limit والتواريخ.

## الجداول الجديدة

- `restaurant_areas`
- `restaurant_tables`
- `table_sessions`
- `table_session_events`
- `kitchen_stations`
- `kitchen_tickets`
- `kitchen_ticket_lines`
- `waste_events`
- `discount_rules`
- `coupons`
- `coupon_redemptions`

## أعمدة جديدة مهمة

- `users.token_version`
- `users.last_password_change_at`
- `products.requires_kitchen`
- `products.kitchen_station_id`
- `orders.split_from_order_id`
- `orders.merged_into_order_id`
- `orders.coupon_id`
- `orders.coupon_code`

## migrations

- `0031_auth_token_version`
- `0032_restaurant_tables`
- `0033_kds_realtime`
- `0034_restaurant_operations`

## endpoints جديدة

### Restaurant Tables

- `GET /restaurant/areas`
- `POST /restaurant/areas`
- `PUT /restaurant/areas/:id`
- `DELETE /restaurant/areas/:id`
- `GET /restaurant/tables`
- `POST /restaurant/tables`
- `PUT /restaurant/tables/:id`
- `DELETE /restaurant/tables/:id`
- `GET /restaurant/tables/board`
- `POST /restaurant/tables/:tableId/open`
- `POST /restaurant/table-sessions/:sessionId/close`
- `POST /restaurant/table-sessions/:sessionId/transfer`
- `POST /restaurant/table-sessions/merge`
- `POST /restaurant/orders/:orderId/assign-table`

### KDS / Realtime

- `GET /kds/stations`
- `POST /kds/stations`
- `PUT /kds/stations/:id`
- `DELETE /kds/stations/:id`
- `GET /kds/tickets`
- `GET /kds/tickets/:id`
- `PATCH /kds/tickets/:id/status`
- `PATCH /kds/ticket-lines/:id/status`
- `POST /kds/tickets/:id/serve`
- `POST /kds/tickets/:id/cancel`
- `GET /events`
- `GET /kds/events`

### Restaurant Operations

- `POST /pos/orders/:orderId/split`
- `POST /pos/orders/merge`
- `POST /pos/orders/:orderId/transfer-table`
- `GET /inventory/waste`
- `POST /inventory/waste`
- `GET /reports/waste`
- `GET /discount-rules`
- `POST /discount-rules`
- `PUT /discount-rules/:id`
- `DELETE /discount-rules/:id`
- `GET /coupons`
- `POST /coupons`
- `POST /pos/coupons/validate`

## Frontend pages

- `/inventory/low-stock-alerts`
- `/restaurant/tables`
- `/restaurant/table-board`
- `/kds`
- `/settings/kitchen-stations`
- `/inventory/waste`
- `/reports/waste`
- `/settings/discount-rules`
- `/settings/coupons`

## صلاحيات جديدة

- `REST.TableView`
- `REST.TableManage`
- `REST.TableOpen`
- `REST.TableTransfer`
- `REST.TableMerge`
- `REST.TableClose`
- `KDS.View`
- `KDS.Update`
- `KDS.ManageStations`
- `POS.OrderSplit`
- `POS.OrderMerge`
- `POS.OrderTransferTable`
- `POS.CouponApply`
- `INV.WasteCreate`
- `INV.WasteView`
- `RPT.WasteView`
- `SET.ManageDiscounts`

## تشغيل migrations

تشغيل التطبيق أو الاختبارات يستدعي نظام migrations الحالي تلقائياً. للتحقق اليدوي شغل:

```bash
npm test --workspace=@dms/api
```

## سيناريوهات اختبار مغطاة

- POS paid order ينشئ payment ويخصم inventory وينشئ journal entry.
- DELIVERY PAY_LATER يبقى غير مدفوع.
- collect delivery يمنع التحصيل المكرر.
- فتح الطاولة يمنع جلسة ثانية لنفس الطاولة.
- نقل الطاولة يسجل event.
- إنشاء POS order ينتج kitchen ticket.
- تغيير حالة kitchen ticket يعمل.
- split bill لا ينشئ خصم مخزون مكرر.
- waste يخصم المخزون ولا ينشئ بيع POS.
- coupon منتهي أو مستهلك يرفض.
- token_version القديم يرفض بعد تغيير كلمة المرور.

## ملاحظات backward compatibility

- `tableNumber` ما زال مدعوماً للطلبات القديمة، و`tableId` يستخدم عند اختيار طاولة من board.
- root routes ما زالت كما كانت؛ تعطيل legacy root routes لم ينفذ بعد في هذه الدفعة.
- KOT print لم يتم حذفه أو تغييره.

## لم يكتمل بعد

- Offline Outbox الكامل باستخدام IndexedDB/idempotent `clientOrderUuid`.
- Manager Approvals dashboard.
- تقارير Delivery Courier polish الإضافية.
- توحيد legacy root routes عبر `DMS_ENABLE_LEGACY_ROOT_ROUTES`.
