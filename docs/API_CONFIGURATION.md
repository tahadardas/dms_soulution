# API Configuration

يوجد ملف مركزي لإعداد عنوان الـ API في:

- `apps/web/src/config/apiConfig.ts`
- ودالة بناء العناوين في `apps/web/src/lib/api.ts` باسم `buildApiUrl(baseUrl, path)`

## Web Dev

- الواجهة تعمل على `http://localhost:5173`.
- API dev يعمل على `http://localhost:3000`.
- القيمة الافتراضية داخل المتصفح العادي هي `/api`.
- Vite يمرر `/api/*` إلى API dev بدون حذف prefix.

مثال:

```text
baseUrl = /api
path = /auth/login
final = /api/auth/login
```

## Desktop Dev

- Electron dev يفتح الواجهة من Vite.
- القيمة الافتراضية لـ Electron dev هي `http://localhost:3000`.
- عند استخدام base مطلق بدون `/api`، لا تضيف `buildApiUrl` prefix تلقائيا حتى يبقى التوافق مع root routes:

```text
http://localhost:3000 + /auth/login = http://localhost:3000/auth/login
```

لاستخدام المسار الرسمي مع base مطلق، استخدم path يبدأ بـ `/api` أو base ينتهي بـ `/api`.

## Desktop Production

- Electron packaged يشغل API المحلي على `http://127.0.0.1:4780`.
- هذا العنوان يستخدم فقط في Electron production.
- DeviceConfig لا يستطيع تغيير عنوان API في الإنتاج المعبأ؛ يتم تجاهل أي قيمة قديمة في `electron-store`.

## LAN / Manual Override

DeviceConfig يستطيع حفظ عنوان يدوي في Web أو Electron dev، مثل:

```text
http://localhost:3000
http://localhost:3000/api
http://192.168.1.10:3000
http://127.0.0.1:4780
```

زر اختبار الاتصال يستخدم `GET /health` عبر `buildApiUrl` ويعرض العنوان النهائي والنتيجة بالعربية.

## Correct Examples

| Base URL | Path | Final URL |
| --- | --- | --- |
| `/api` | `/auth/login` | `/api/auth/login` |
| `/api` | `/api/auth/login` | `/api/auth/login` |
| `http://localhost:3000` | `/auth/login` | `http://localhost:3000/auth/login` |
| `http://localhost:3000/api` | `/api/auth/login` | `http://localhost:3000/api/auth/login` |
| `http://192.168.1.10:3000` | `/api/reports/sales` | `http://192.168.1.10:3000/api/reports/sales` |
| `http://127.0.0.1:4780` | `/api/health` | `http://127.0.0.1:4780/api/health` |

## Wrong Examples

| Value | Problem |
| --- | --- |
| `http://127.0.0.1:4780` as browser default | يكسر Web dev عندما يعمل API على port 3000. |
| `/api/api/auth/login` | تكرار prefix ممنوع. |
| `localhost:3000` | ينقصه `http://`. |
| `http://localhost:5173/api` as API base | هذا عنوان Vite وليس API. |
