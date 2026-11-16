import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';

interface CoaDefinition {
    code: string;
    name: string;
    type: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
    parentCode: string | null;
    isSystem: boolean;
    systemRole?: string;
}

export const SYRIAN_RESTAURANT_COA: CoaDefinition[] = [
    // -------------------------------------------------------------
    // 1. الأصول (الموجودات) - 1000
    // -------------------------------------------------------------
    { code: '1000', name: 'الأصول (الموجودات)', type: 'ASSET', parentCode: null, isSystem: true },
    { code: '1100', name: 'الأصول المتداولة', type: 'ASSET', parentCode: '1000', isSystem: true },

    // النقدية وما يعادلها
    { code: '1010', name: 'الصندوق والنقدية', type: 'ASSET', parentCode: '1100', isSystem: true, systemRole: 'CASH' },
    { code: '1011', name: 'صندوق الكاشير الرئيسي', type: 'ASSET', parentCode: '1010', isSystem: false },
    { code: '1012', name: 'صندوق المصاريف والنثريات اليومية', type: 'ASSET', parentCode: '1010', isSystem: false },
    { code: '1013', name: 'صندوق كباتن التوصيل (الدليفري)', type: 'ASSET', parentCode: '1010', isSystem: false },

    // المصارف والبنوك
    { code: '1020', name: 'المصارف والبنوك', type: 'ASSET', parentCode: '1100', isSystem: true, systemRole: 'BANK' },
    { code: '1021', name: 'الحساب الجاري بالمصرف', type: 'ASSET', parentCode: '1020', isSystem: false },
    { code: '1022', name: 'أجهزة نقاط البيع الإلكترونية P.O.S', type: 'ASSET', parentCode: '1020', isSystem: false },

    // الذمم المدينة والزبائن
    { code: '1110', name: 'الذمم المدينة (الزبائن والعملاء)', type: 'ASSET', parentCode: '1100', isSystem: true, systemRole: 'AR_CONTROL' },
    { code: '1111', name: 'ذمم زبائن الصالة والحفلات', type: 'ASSET', parentCode: '1110', isSystem: false },
    { code: '1112', name: 'ذمم طلبات التوصيل (المناديب)', type: 'ASSET', parentCode: '1110', isSystem: false },
    { code: '1113', name: 'شركات وتطبيقات التوصيل الوسيطة', type: 'ASSET', parentCode: '1110', isSystem: false },

    // السلف والأمانات
    { code: '1160', name: 'سلف ودفعات مقدمة للموردين', type: 'ASSET', parentCode: '1100', isSystem: true, systemRole: 'SUPPLIER_ADVANCE_CONTROL' },
    { code: '1170', name: 'سلف ومستحقات العاملين', type: 'ASSET', parentCode: '1100', isSystem: false },
    { code: '1180', name: 'تأمينات مستردة (تأمينات غاز وكهرباء)', type: 'ASSET', parentCode: '1100', isSystem: false },

    // المخزون والمستودعات
    { code: '1200', name: 'مخزون الأغذية والمشروبات والمستودعات', type: 'ASSET', parentCode: '1100', isSystem: true, systemRole: 'INVENTORY' },
    { code: '1210', name: 'مستودع اللحوم والدواجن والأسماك', type: 'ASSET', parentCode: '1200', isSystem: false },
    { code: '1220', name: 'مستودع الخضار والفواكه الطازجة', type: 'ASSET', parentCode: '1200', isSystem: false },
    { code: '1230', name: 'مستودع المواد التموينية والزيوت والبهارات', type: 'ASSET', parentCode: '1200', isSystem: false },
    { code: '1240', name: 'مستودع المشروبات والعصائر والبن', type: 'ASSET', parentCode: '1200', isSystem: false },
    { code: '1250', name: 'مستودع مواد التعبئة والتغليف والسفري', type: 'ASSET', parentCode: '1200', isSystem: false },
    { code: '1260', name: 'مستودع المنظفات والمستهلكات', type: 'ASSET', parentCode: '1200', isSystem: false },

    // الأصول الثابتة
    { code: '1500', name: 'الأصول الثابتة (الموجودات الثابتة)', type: 'ASSET', parentCode: '1000', isSystem: true },
    { code: '1510', name: 'معدات وآلات المطبخ والأفران', type: 'ASSET', parentCode: '1500', isSystem: false },
    { code: '1520', name: 'أثاث وتجهيزات وديكورات الصالة', type: 'ASSET', parentCode: '1500', isSystem: false },
    { code: '1530', name: 'أجهزة التبريد والتكييف والتهوية', type: 'ASSET', parentCode: '1500', isSystem: false },
    { code: '1540', name: 'أجهزة نقاط البيع والحواسب والشبكة', type: 'ASSET', parentCode: '1500', isSystem: false },
    { code: '1550', name: 'وسائط النقل ودراجات التوصيل (دليفري)', type: 'ASSET', parentCode: '1500', isSystem: false },
    { code: '1590', name: 'مجمع اهتلاك الأصول الثابتة', type: 'ASSET', parentCode: '1500', isSystem: false },

    // -------------------------------------------------------------
    // 2. الالتزامات (المطاليب والخصوم) - 2000
    // -------------------------------------------------------------
    { code: '2000', name: 'الالتزامات (المطاليب والخصوم)', type: 'LIABILITY', parentCode: null, isSystem: true },
    { code: '2100', name: 'الالتزامات المتداولة', type: 'LIABILITY', parentCode: '2000', isSystem: true },

    // الموردون (الذمم الدائنة)
    { code: '2110', name: 'الذمم الدائنة (الموردون)', type: 'LIABILITY', parentCode: '2100', isSystem: true, systemRole: 'AP_CONTROL' },
    { code: '2111', name: 'موردو اللحوم والدواجن والأسماك', type: 'LIABILITY', parentCode: '2110', isSystem: false },
    { code: '2112', name: 'موردو الخضار والفواكه', type: 'LIABILITY', parentCode: '2110', isSystem: false },
    { code: '2113', name: 'موردو المواد التموينية والزيوت', type: 'LIABILITY', parentCode: '2110', isSystem: false },
    { code: '2114', name: 'موردو المشروبات والعصائر والبن', type: 'LIABILITY', parentCode: '2110', isSystem: false },
    { code: '2115', name: 'موردو مواد التعبئة والتغليف والسفري', type: 'LIABILITY', parentCode: '2110', isSystem: false },

    // دفعات وأمانات ومستحقات
    { code: '2130', name: 'دفعات مقدمة وعربونات من الزبائن', type: 'LIABILITY', parentCode: '2100', isSystem: true, systemRole: 'CUSTOMER_ADVANCE_CONTROL' },
    { code: '2140', name: 'رواتب وأجور مستحقة غير مدفوعة', type: 'LIABILITY', parentCode: '2100', isSystem: false },
    { code: '2150', name: 'مصاريف تشغيلية مستحقة', type: 'LIABILITY', parentCode: '2100', isSystem: false },

    // الضرائب والرسوم الحكومية
    { code: '2200', name: 'أمانات الرسوم والضرائب (رسم الإنفاق الاستهلاكي)', type: 'LIABILITY', parentCode: '2100', isSystem: true, systemRole: 'TAX_PAYABLE' },
    { code: '2210', name: 'رسم الإنفاق الاستهلاكي والمحلي للمطاعم', type: 'LIABILITY', parentCode: '2200', isSystem: false },
    { code: '2220', name: 'ضريبة دخل الأرباح والرواتب', type: 'LIABILITY', parentCode: '2200', isSystem: false },

    // -------------------------------------------------------------
    // 3. حقوق الملكية (صافي الموجودات) - 3000
    // -------------------------------------------------------------
    { code: '3000', name: 'حقوق الملكية (صافي الموجودات)', type: 'EQUITY', parentCode: null, isSystem: true },
    { code: '3100', name: 'رأس المال المدفوع', type: 'EQUITY', parentCode: '3000', isSystem: true, systemRole: 'CAPITAL' },
    { code: '3200', name: 'الأرباح المدورة (المحتجزة)', type: 'EQUITY', parentCode: '3000', isSystem: true, systemRole: 'RETAINED_EARNINGS' },
    { code: '3300', name: 'جاري الشركاء والمسحوبات الشخصية', type: 'EQUITY', parentCode: '3000', isSystem: false },
    { code: '3310', name: 'جاري الشريك 1', type: 'EQUITY', parentCode: '3300', isSystem: false },
    { code: '3320', name: 'جاري الشريك 2', type: 'EQUITY', parentCode: '3300', isSystem: false },

    // -------------------------------------------------------------
    // 4. الإيرادات (المبيعات والحواصل) - 4000
    // -------------------------------------------------------------
    { code: '4000', name: 'الإيرادات (المبيعات والحواصل)', type: 'REVENUE', parentCode: null, isSystem: true },
    { code: '4100', name: 'إيرادات مبيعات المطعم (الأغذية والمشروبات)', type: 'REVENUE', parentCode: '4000', isSystem: true, systemRole: 'SALES_REVENUE' },
    { code: '4110', name: 'مبيعات الصالة (طاولات)', type: 'REVENUE', parentCode: '4100', isSystem: false },
    { code: '4120', name: 'مبيعات السفري (تيك أواي)', type: 'REVENUE', parentCode: '4100', isSystem: false },
    { code: '4130', name: 'مبيعات التوصيل (دليفري)', type: 'REVENUE', parentCode: '4100', isSystem: false },
    { code: '4140', name: 'مبيعات الحفلات والمناسبات والضيافة الخارجية', type: 'REVENUE', parentCode: '4100', isSystem: false },

    // الخصومات والمسموحات
    { code: '4200', name: 'الخصومات والمسموحات الممنوحة', type: 'REVENUE', parentCode: '4000', isSystem: true, systemRole: 'DISCOUNTS' },
    { code: '4210', name: 'خصومات العروض والزبائن الترويجية', type: 'REVENUE', parentCode: '4200', isSystem: false },
    { code: '4220', name: 'خصومات الضيافة والعلاقات العامة', type: 'REVENUE', parentCode: '4200', isSystem: false },
    { code: '4230', name: 'خصومات موظفي المطعم', type: 'REVENUE', parentCode: '4200', isSystem: false },

    // خدمات ورسوم وإيرادات أخرى
    { code: '4300', name: 'إيرادات خدمات ورسوم التوصيل (الدليفري)', type: 'REVENUE', parentCode: '4000', isSystem: false },
    { code: '4400', name: 'إيرادات أخرى متنوعة', type: 'REVENUE', parentCode: '4000', isSystem: false },

    // -------------------------------------------------------------
    // 5. المصروفات وتكاليف النشاط - 5000
    // -------------------------------------------------------------
    { code: '5000', name: 'المصروفات وتكاليف التشغيل', type: 'EXPENSE', parentCode: null, isSystem: true },

    // تكلفة المبيعات (F&B Cost)
    { code: '5100', name: 'تكلفة المبيعات (تكلفة الأغذية والمشروبات)', type: 'EXPENSE', parentCode: '5000', isSystem: true, systemRole: 'COGS' },
    { code: '5110', name: 'تكلفة اللحوم والدواجن والأسماك', type: 'EXPENSE', parentCode: '5100', isSystem: false },
    { code: '5120', name: 'تكلفة الخضار والفواكه الطازجة', type: 'EXPENSE', parentCode: '5100', isSystem: false },
    { code: '5130', name: 'تكلفة المواد التموينية والزيوت والبهارات', type: 'EXPENSE', parentCode: '5100', isSystem: false },
    { code: '5140', name: 'تكلفة المشروبات الساخنة والباردة والعصائر', type: 'EXPENSE', parentCode: '5100', isSystem: false },
    { code: '5150', name: 'تكلفة مواد التعبئة والتغليف والسفري', type: 'EXPENSE', parentCode: '5100', isSystem: false },
    { code: '5160', name: 'تكلفة الهدر والتالف من الأغذية (Food Waste)', type: 'EXPENSE', parentCode: '5100', isSystem: false },

    // المصروفات التشغيلية للمطعم
    { code: '5200', name: 'المصروفات التشغيلية للمطعم', type: 'EXPENSE', parentCode: '5000', isSystem: true },
    { code: '5210', name: 'إيجار صالة المطعم والمستودع', type: 'EXPENSE', parentCode: '5200', isSystem: false },
    { code: '5220', name: 'محروقات وطاقة (غاز المطبخ ومازوت المولدات)', type: 'EXPENSE', parentCode: '5200', isSystem: false },
    { code: '5230', name: 'فواتير الكهرباء والمياه', type: 'EXPENSE', parentCode: '5200', isSystem: false },
    { code: '5240', name: 'مصاريف ووقود وصيانة دراجات التوصيل', type: 'EXPENSE', parentCode: '5200', isSystem: false },
    { code: '5250', name: 'مواد التنظيف والتعقيم والمستهلكات والزي الموحد', type: 'EXPENSE', parentCode: '5200', isSystem: false },
    { code: '5260', name: 'صيانة دورية للمعدات والأفران والتكييف', type: 'EXPENSE', parentCode: '5200', isSystem: false },
    { code: '5270', name: 'أدوات مطبخ ومستهلكات تشغيلية صغيرة', type: 'EXPENSE', parentCode: '5200', isSystem: false },

    // الرواتب والأجور وملحقاتها
    { code: '5300', name: 'الرواتب والأجور وملحقاتها', type: 'EXPENSE', parentCode: '5000', isSystem: true },
    { code: '5310', name: 'رواتب وأجور طهاة وعمال المطبخ', type: 'EXPENSE', parentCode: '5300', isSystem: false },
    { code: '5320', name: 'رواتب وأجور كادر الصالة والكاشير', type: 'EXPENSE', parentCode: '5300', isSystem: false },
    { code: '5330', name: 'رواتب ومكافآت كباتن وسائقي التوصيل', type: 'EXPENSE', parentCode: '5300', isSystem: false },
    { code: '5340', name: 'وجبات وطعام العاملين (طعام الموظفين)', type: 'EXPENSE', parentCode: '5300', isSystem: false },
    { code: '5350', name: 'مكافآت وبدلات وحوافز العاملين', type: 'EXPENSE', parentCode: '5300', isSystem: false },

    // المصروفات التسويقية
    { code: '5400', name: 'المصروفات التسويقية والترويجية', type: 'EXPENSE', parentCode: '5000', isSystem: false },
    { code: '5410', name: 'إعلانات وتصوير المنيو والسوشيال ميديا', type: 'EXPENSE', parentCode: '5400', isSystem: false },
    { code: '5420', name: 'مطبوعات وبروشورات تسويقية', type: 'EXPENSE', parentCode: '5400', isSystem: false },

    // المصاريف الإدارية والعمومية
    { code: '5500', name: 'المصروفات الإدارية والعمومية', type: 'EXPENSE', parentCode: '5000', isSystem: false },
    { code: '5510', name: 'مصاريف اتصالات وإنترنت وتطبيقات', type: 'EXPENSE', parentCode: '5500', isSystem: false },
    { code: '5520', name: 'رسوم ورخص بلدية وسياحية وسجلات تجارية', type: 'EXPENSE', parentCode: '5500', isSystem: false },
    { code: '5530', name: 'قرطاسية ومطبوعات مكتبية', type: 'EXPENSE', parentCode: '5500', isSystem: false },
    { code: '5540', name: 'أتعاب محاسبة واستشارات وبرمجيات', type: 'EXPENSE', parentCode: '5500', isSystem: false },
    { code: '5550', name: 'نثريات ومصروفات إدارية أخرى', type: 'EXPENSE', parentCode: '5500', isSystem: false },

    // الاهتلاك
    { code: '5900', name: 'مصروف اهتلاك الأصول الثابتة', type: 'EXPENSE', parentCode: '5000', isSystem: false }
];

export const migration: Migration = {
    version: '0070',
    name: 'syrian_restaurant_chart_of_accounts',
    up(db: Database): void {
        const insertAccount = db.prepare(`
            INSERT INTO accounts (code, name, type, is_system, is_active, system_role)
            VALUES (@code, @name, @type, @is_system, 1, @system_role)
        `);

        const updateAccount = db.prepare(`
            UPDATE accounts
            SET name = @name,
                type = @type,
                system_role = COALESCE(system_role, @system_role)
            WHERE code = @code
        `);

        const setParent = db.prepare(`
            UPDATE accounts
            SET parent_id = (SELECT id FROM accounts WHERE code = @parentCode)
            WHERE code = @code
        `);

        const clearParent = db.prepare(`
            UPDATE accounts
            SET parent_id = NULL
            WHERE code = @code
        `);

        const getAccount = db.prepare('SELECT id, name, is_system FROM accounts WHERE code = ?');

        // Pass 1: Upsert all Syrian Restaurant accounts with Arabic names
        for (const item of SYRIAN_RESTAURANT_COA) {
            const existing = getAccount.get(item.code) as { id: number; name: string; is_system: number } | undefined;
            if (!existing) {
                insertAccount.run({
                    code: item.code,
                    name: item.name,
                    type: item.type,
                    is_system: item.isSystem ? 1 : 0,
                    system_role: item.systemRole ?? null
                });
            } else {
                updateAccount.run({
                    code: item.code,
                    name: item.name,
                    type: item.type,
                    system_role: item.systemRole ?? null
                });
            }
        }

        // Pass 2: Establish parent-child hierarchy
        for (const item of SYRIAN_RESTAURANT_COA) {
            if (item.parentCode) {
                setParent.run({ code: item.code, parentCode: item.parentCode });
            } else {
                clearParent.run({ code: item.code });
            }
        }
    }
};

export default migration;
