const test = require('node:test');
const assert = require('node:assert/strict');
process.env.DMS_DB_PATH = ':memory:';
const { classifyCloseSessionError } = require('../src/routes/pos.routes');

test('close-session business errors map to specific codes instead of a generic 400', () => {
    const cases = [
        ['يجب إدخال سبب لفرق الصندوق.', 'CASH_DIFFERENCE_REASON_REQUIRED'],
        ['يوجد فرق صندوق بقيمة -50. يتطلب موافقة مدير.', 'CASH_DIFFERENCE_MANAGER_REQUIRED'],
        ['لا يمكن إغلاق الجلسة، توجد طلبات توصيل معلقة غير محصلة.', 'PENDING_DELIVERY_BLOCKS_CLOSE'],
        ['يوجد طلبات توصيل معلقة. يتطلب موافقة مدير لإغلاق الجلسة.', 'PENDING_DELIVERY_MANAGER_REQUIRED'],
        ['Manager approval is required for this action.', 'MANAGER_APPROVAL_REQUIRED'],
        ['بيانات المدير غير صحيحة.', 'MANAGER_CREDENTIALS_INVALID'],
        ['لا يمكن للمستخدم الموافقة على عمليته الخاصة.', 'MANAGER_SELF_APPROVAL'],
        ['هذا المستخدم لا يملك صلاحية الموافقة على هذه العملية.', 'MANAGER_NOT_AUTHORIZED'],
        ['يجب إدخال المبلغ الفعلي الموجود في الصندوق ويكون رقماً صحيحاً.', 'CASH_AMOUNT_INVALID'],
        ['Session not found or already closed', 'SESSION_ALREADY_CLOSED']
    ];
    for (const [message, code] of cases) assert.equal(classifyCloseSessionError(message), code, message);
    assert.equal(classifyCloseSessionError('something unexpected'), null);
});
