# DMS LAN Edition — دليل التثبيت والتشغيل

## قواعد أساسية

- يوجد **HOST واحد فقط** يملك `C:\DMS\data\dms.db` وuploads والنسخ الاحتياطية.
- WORKSTATION لا تُنشئ قاعدة مطعم ولا تستخدم مشاركة SMB. جميع عملياتها تمر عبر API الخاص بالـHOST.
- استخدم شبكة مطعم خاصة موثوقة واجعل Windows Network Profile من النوع **Private**. اتصال HTTP داخل LAN غير مشفّر؛ استخدم Reverse Proxy وشهادة موثوقة قبل عبور شبكة غير موثوقة.
- حدّث HOST أولًا، تحقق من صحته، ثم حدّث CLIENTs المتوافقة.

## تثبيت SINGLE_PC

1. ثبّت الحزمة بنفس `appId` والمسار المعتاد. لا تحذف `C:\DMS` عند الترقية.
2. النسخة القديمة التي تملك DB أو إعدادات Electron تُهاجر تلقائيًا إلى `SINGLE_PC` دون إظهار اختيار الشبكة.
3. في تثبيت نظيف اختر «جهاز واحد»، ثم أعد التشغيل وأكمل First Run Wizard.

## تثبيت HOST

1. على الكمبيوتر الرئيسي ثبّت DMS واختر «الكمبيوتر الرئيسي HOST».
2. عند تحويل SINGLE_PC قائم، وافق على النسخة الاحتياطية؛ تُنشأ `pre-host-conversion-*.db` قبل تغيير الوضع.
3. DMS يسجل، بعد موافقة UAC، مهمة Windows Task Scheduler باسم `DMS Restaurant POS Host` تعمل عند إقلاع Windows تحت حساب `SYSTEM`. تشغّل المهمة API مباشرة عبر Node المضمّن في الحزمة، بلا BrowserWindow وبلا حاجة إلى تسجيل دخول موظف، وتعيد تشغيله تلقائيًا عند الفشل.
4. حماية ACL على `C:\DMS` إلزامية وتُطبق حتى إذا لم توافق على فتح المنفذ. فعّل خيار جدار الحماية في شاشة HOST للسماح على ملف تعريف الشبكة **Private فقط**. ويمكن تنفيذ الإعداد يدويًا من PowerShell كمسؤول:

   ```powershell
   & "$env:ProgramFiles\DMS SOULUTION POS\resources\runtime-scripts\configure-lan-host.ps1" -Port 4780
   ```

   السكربت يتطلب وجود شبكة مطعم **Private** فعّالة، ويفتح TCP 4780 على ملف Private فقط، ويقصر صلاحيات `C:\DMS` على حساب التثبيت وSYSTEM وAdministrators. وجود VPN أو محول افتراضي آخر مصنّف Public لا يمنع الإعداد ولا تُفتح القاعدة عليه.
5. تحقق محليًا:

   ```powershell
   Invoke-RestMethod http://127.0.0.1:4780/api/health
   Invoke-RestMethod http://127.0.0.1:4780/api/server-info
   schtasks /Query /TN "DMS Restaurant POS Host" /V /FO LIST
   ```

6. أكمل First Run من تطبيق HOST المحلي. لا يمكن لعميل LAN قراءة draft أو تنفيذ progress/complete.
7. من «إعداد هذا الجهاز» أنشئ رمز ربط قصير المدة وحدد الفرع ونوع المحطة.

## تثبيت WORKSTATION

1. ثبّت الحزمة نفسها واختر «محطة عمل CLIENT».
2. أدخل أصل HOST مثل `http://192.168.1.10:4780`؛ العناوين العامة وuserinfo والبروتوكولات الأخرى مرفوضة.
3. اختبر الخادم وتحقق من اسمه وإصداره ومعرف تثبيته.
4. أدخل رمز الربط لمرة واحدة واسم/نوع المحطة. يحفظ Agent credential بواسطة Windows DPAPI عبر Electron `safeStorage`، وليس في React LocalStorage.
5. بعد إعادة التشغيل يتحقق العميل من Server Installation ID. إذا أصبح IP يشير إلى مطعم آخر، يتوقف الاتصال بدل التحويل الصامت.
6. اربط طابعات Windows بهذه المحطة. Agent يسحب مهام deviceKey الخاص به فقط ويستمر بعد خروج موظف POS.

## الصيانة والنسخ الاحتياطي والاستعادة

1. من إدارة LAN فعّل Maintenance Mode مع سبب واضح؛ يعيد HOST حالة 503 لكل mutations التشغيلية الجديدة.
2. أغلق جلسات POS المفتوحة وانتظر انتهاء/تسوية مهام الطباعة.
3. أنشئ نسخة احتياطية وتحقق منها. الاستعادة على HOST مرفوضة ما لم يكن Maintenance Mode فعالًا.
4. أجرِ الاستعادة ثم أعد تشغيل مهمة HOST وتحقق من `PRAGMA integrity_check` و`foreign_key_check` عبر أداة التحقق.
5. عطّل Maintenance Mode، ثم أعد اتصال العملاء.

## التشخيص والتعافي

- البيانات والسجلات على HOST: `C:\DMS\data`, `C:\DMS\backups`, `C:\DMS\logs`.
- إعداد الخدمة غير السري في `C:\DMS\config\host-runtime.json`، والأسرار في المجلد المحمي نفسه. لا تنسخ هذا المجلد إلى CLIENT.
- لا تنسخ `dms.db` يدويًا أثناء الكتابة. استخدم BackupService أو نسخة verified في نافذة الصيانة.
- انقطاع الإنترنت الخارجي لا يؤثر ما دامت LAN سليمة. انقطاع LAN يظهر Disconnected ولا يعني أن البيع وصل للخادم.
- مهمة PRINTING بعد وصولها إلى Windows تبقى `PRINTING` عند غموض التأكيد، ولا يعاد طبعها تلقائيًا.
- لإزالة قاعدة Firewall:

  ```powershell
  & "$env:ProgramFiles\DMS SOULUTION POS\resources\runtime-scripts\configure-lan-host.ps1" -Port 4780 -Remove
  ```
