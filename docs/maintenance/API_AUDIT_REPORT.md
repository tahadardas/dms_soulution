# API Audit Report

Date: 2026-05-26

## Summary

تم توحيد إعداد API بين Web وVite وElectron، وتمت إضافة `ApiError` و`NetworkError` وtimeout وإعادة محاولة refresh عند 401. أصبح `/api` هو prefix الرسمي مع إبقاء root routes مؤقتا للتوافق.

## Issues Fixed

| Issue | Fix |
| --- | --- |
| Browser web كان يستخدم `127.0.0.1:4780` كافتراضي | default المتصفح أصبح `/api` |
| احتمال `/api/api` | `buildApiUrl` يمنع التكرار |
| Vite proxy كان يزيل `/api` | proxy يمرر prefix كما هو |
| `apiFetch` كان ينهار مع non-JSON أو ينتظر بلا timeout | parsing آمن وtimeout 15000ms |
| 401 كان قد يؤدي إلى logout مباشر | AuthContext يحاول refresh مرة واحدة |
| DeviceConfig لم يكن يختبر الاتصال بوضوح | زر اختبار اتصال عربي يعرض العنوان النهائي |
| API health/meta غير موحدة | تمت إضافة `/api/health`, `/health`, `/api/meta` |
| routes مالية كانت تعتمد على body غير موثق | Zod validation مع `VALIDATION_ERROR` |
| Electron production كان يحتوي secrets ثابتة وDevTools مفتوحة | secrets محلية وDevTools فقط مع `DMS_DEBUG=true` |

## Verification

| Command | Result |
| --- | --- |
| `npm install` | Passed; npm audit reports 7 high severity findings |
| `npm run typecheck --workspaces --if-present` | Passed |
| `npm run build` | Passed |
| `npm run test --workspace=@dms/api` | Passed: 61 tests |
| `npm run db:verify --workspace=@dms/api` | Passed |
| `npx vitest run apps/web/src/lib/api.test.ts` | Passed: 4 tests |

## Commits

- `acd512d` API config and fetch hardening
- `4a65b20` API prefix and invoice route contract
- `e550f5e` invoice and POS accounting hardening
- `9cd5e3f` financial route validation
- `4f061cb` auth guard and migration trigger hardening
- `2254aae` Electron and startup scripts
- Documentation commit: `docs: document api and accounting maintenance`

## Remaining Notes

- npm audit findings were present at baseline and were not changed in this maintenance pass.
- Root API routes remain temporarily for compatibility and are marked deprecated in code comments/docs.
