const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { POSLayoutService, getDefaultLayout } = require('../src/services/posLayout.service');

test('Arabic layout names receive stable non-empty ids and station resolution uses only assigned active layouts', () => {
    const db = initDB();
    const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
    const service = new POSLayoutService(db);
    const template = service.createTemplate({
        name: 'قالب المطعم الرئيسي',
        description: 'تخطيط عربي للاختبار',
        layout_json: getDefaultLayout(),
        screen_type: 'DESKTOP',
        mode: 'FAST_FOOD',
        is_active: true
    }, admin.id);

    assert.match(template.id, /^layout-/);
    assert.ok(template.id.length > 'layout-'.length);
    service.assignLayoutToStation('STATION-AR', { layout_template_id: template.id }, admin.id);
    const resolved = service.resolveStationLayout('STATION-AR');
    assert.equal(resolved.source, `template:${template.id}`);
    assert.equal(resolved.layout.widgets.some((item) => item.type === 'PRODUCT_GRID'), true);

    service.deleteTemplate(template.id, admin.id);
    assert.equal(service.getTemplate(template.id).is_active, 0);
    assert.ok(service.getStationLayout('STATION-AR'));
    assert.equal(service.resolveStationLayout('STATION-AR').source, 'builtin_default');
    assert.equal(service.resolveStationLayout('UNASSIGNED').source, 'builtin_default');
    db.close();
});
