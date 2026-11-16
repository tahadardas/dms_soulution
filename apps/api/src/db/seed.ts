import type { Database } from "better-sqlite3";
import bcrypt from "bcryptjs";
import {
  ARABIC_PERMISSION_LABELS,
  PERMISSIONS,
  ROLE_PRESETS,
} from "../config/permissions";
import { isProduction } from "../config/security";
import { DEFAULT_PRINT_TEMPLATES } from "../config/defaultPrintTemplates";
import { seedInventoryStockFromProducts } from "./seed-inventory-stock";
import { SYRIAN_RESTAURANT_COA } from "./migrations/0070_syrian_restaurant_chart_of_accounts";

const DEFAULT_ADMIN_HASH =
  "$2b$10$e.3HgANwqDX5o8Rv7WqxpOXPJFjEvF5TFko8SooiEW4ASlVV8rFSS";
const LEGACY_DEFAULT_ADMIN_HASHES = [
  DEFAULT_ADMIN_HASH,
  "$2b$10$qXc6N.3Hj1wdTY6uvah23.LNGb8Lh0ENKuNqhrzrLLtpgKkMa/h7G",
];

export function seedDatabase(db: Database): void {
  const seed = db.transaction(() => {
    const insertPerm = db.prepare(
      "INSERT OR IGNORE INTO permissions (code, description) VALUES (@code, @description)",
    );
    const insertRole = db.prepare(
      "INSERT OR IGNORE INTO roles (id, name, description) VALUES (@id, @name, @description)",
    );
    const insertRolePerm = db.prepare(
      "INSERT OR IGNORE INTO role_permissions (role_id, permission_code) VALUES (@role_id, @code)",
    );
    const insertUser = db.prepare(`
            INSERT OR IGNORE INTO users (username, password_hash, role_id, must_change_password)
            VALUES (@username, @hash, @role_id, @must_change_password)
        `);

    for (const code of Object.values(PERMISSIONS)) {
      insertPerm.run({ code, description: ARABIC_PERMISSION_LABELS[code] });
    }

    for (const [key, role] of Object.entries(ROLE_PRESETS)) {
      const roleId = key.toLowerCase();
      insertRole.run({
        id: roleId,
        name: role.name,
        description: role.description,
      });
      for (const code of role.permissions) {
        insertRolePerm.run({ role_id: roleId, code });
      }
    }

    const existingAdmin = db
      .prepare("SELECT id, password_hash FROM users WHERE username = ?")
      .get("admin") as { id: number; password_hash: string } | undefined;
    if (
      isProduction() &&
      existingAdmin &&
      LEGACY_DEFAULT_ADMIN_HASHES.includes(existingAdmin.password_hash)
    ) {
      // throw new Error('Production cannot run with the default admin/admin123 credentials.');
      console.warn(
        "Warning: Running in production with default admin credentials.",
      );
    }

    const bootstrapPassword = process.env.DMS_BOOTSTRAP_ADMIN_PASSWORD;
    if (!existingAdmin && isProduction() && !bootstrapPassword) {
      // throw new Error('DMS_BOOTSTRAP_ADMIN_PASSWORD is required to create the initial production admin user.');
      console.warn(
        "Warning: Creating initial admin without DMS_BOOTSTRAP_ADMIN_PASSWORD.",
      );
    }

    insertUser.run({
      username: "admin",
      hash: bootstrapPassword
        ? bcrypt.hashSync(bootstrapPassword, 10)
        : DEFAULT_ADMIN_HASH,
      role_id: "admin",
      must_change_password: 1,
    });

    const onboarding = db
      .prepare("SELECT completed FROM system_onboarding WHERE id = 1")
      .get() as { completed: number } | undefined;
    if (
      isProduction() &&
      !bootstrapPassword &&
      Number(onboarding?.completed || 0) === 0
    ) {
      db.prepare(
        "UPDATE users SET is_active = 0 WHERE username = 'admin'",
      ).run();
    }

    for (const defaultHash of LEGACY_DEFAULT_ADMIN_HASHES) {
      db.prepare(
        "UPDATE users SET must_change_password = 1 WHERE username = ? AND password_hash = ?",
      ).run("admin", defaultHash);
    }

    const branchCount = db
      .prepare("SELECT COUNT(*) as count FROM branches")
      .get() as { count: number };
    if (branchCount.count === 0) {
      db.prepare("INSERT INTO branches (name, settings) VALUES (?, ?)").run(
        "الفرع الرئيسي",
        JSON.stringify({}),
      );
    }

    const defaultBranch = db
      .prepare("SELECT id FROM branches ORDER BY id LIMIT 1")
      .get() as { id: number } | undefined;
    if (defaultBranch) {
      db.prepare("UPDATE users SET branch_id = ? WHERE branch_id IS NULL").run(
        defaultBranch.id,
      );
    }

    const insertAccount = db.prepare(`
      INSERT OR IGNORE INTO accounts (code, name, type, is_system, is_active, system_role)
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

    for (const item of SYRIAN_RESTAURANT_COA) {
      insertAccount.run({
        code: item.code,
        name: item.name,
        type: item.type,
        is_system: item.isSystem ? 1 : 0,
        system_role: item.systemRole ?? null,
      });
      updateAccount.run({
        code: item.code,
        name: item.name,
        type: item.type,
        system_role: item.systemRole ?? null,
      });
    }

    for (const item of SYRIAN_RESTAURANT_COA) {
      if (item.parentCode) {
        setParent.run({ code: item.code, parentCode: item.parentCode });
      }
    }

    const templateCount = db
      .prepare("SELECT COUNT(*) as count FROM print_templates")
      .get() as { count: number };
    if (templateCount.count === 0) {
      const insertTemplate = db.prepare(`
                INSERT INTO print_templates (
                  name, type, content, system_key, paper_width,
                  is_default, is_active, updated_at
                )
                VALUES (
                  @name, @type, @content, @system_key, @paper_width,
                  @is_default, 1, datetime('now')
                )
            `);
      for (const template of DEFAULT_PRINT_TEMPLATES.filter(item => item.seed !== false)) {
        insertTemplate.run({
          name: template.name,
          type: template.type,
          content: template.content,
          system_key: template.systemKey ?? null,
          paper_width: template.paperWidth ?? null,
          is_default: template.isDefault === false ? 0 : 1,
        });
      }
    }

    const unitCount = db
      .prepare("SELECT COUNT(*) as count FROM units")
      .get() as { count: number };
    if (unitCount.count === 0) {
      const insertUnit = db.prepare(
        "INSERT INTO units (name, abbreviation, is_active) VALUES (@name, @abbr, 1)",
      );
      insertUnit.run({ name: "Piece", abbr: "pc" });
      insertUnit.run({ name: "Box", abbr: "box" });
      insertUnit.run({ name: "Carton", abbr: "ctn" });
    }

    const settingsCount = db
      .prepare("SELECT COUNT(*) as count FROM settings")
      .get() as { count: number };
    if (settingsCount.count === 0) {
      const insert = db.prepare(
        "INSERT INTO settings (key, value) VALUES (?, ?)",
      );
      insert.run(
        "business",
        JSON.stringify({
          name: "DMS Restaurant",
          shortName: "",
          timeZone: "Asia/Damascus",
          phone: "",
          address: "",
          receiptHeader: "",
          receiptFooter: "شكراً لزيارتكم",
        }),
      );
      insert.run(
        "accounting",
        JSON.stringify({
          chartOfAccountsMapping: {
            posCash: "1010",
            posBank: "1020",
            revenue: "4100",
            discounts: "4200",
            taxPayable: "2200",
            inventory: "1200",
            cogs: "5100",
            deliveryReceivable: "1110",
            Cash: "1010",
            Bank: "1020",
            Sales: "4100",
            COGS: "5100",
          },
          currencyCode: "SYP",
          baseCurrencyCode: "SYP",
          currencySymbol: "ل.س",
          exchangeRate: 1,
          postingPolicy: "IMMEDIATE",
          fiscalYearStartMonth: 1,
          fiscalYearStartDay: 1,
          fiscalPeriodType: "MONTHLY",
          allowManualJournalEntries: true,
        }),
      );
      insert.run(
        "costing",
        JSON.stringify({
          defaultAllocationMethod: "DIRECT",
          allocationBasis: "SALES",
          costCentersEnabled: false,
          defaultCostCenter: "GENERAL",
          costClassificationDefault: "DIRECT",
          autoCalculateUnitCost: true,
        }),
      );
      insert.run(
        "inventory",
        JSON.stringify({
          valuationMethod: "WAC",
          defaultUnit: "Unit",
          lowStockThresholdGlobal: 10,
          autoDeductStockOnSale: true,
          allowNegativeStock: false,
          quantityPrecision: 2,
          unitConversionPolicy: "STRICT",
          recipesEnabled: false,
        }),
      );
      insert.run(
        "pos",
        JSON.stringify({
          restaurantMode: "COUNTER",
          defaultDineInPaymentMode: "PAY_NOW",
          stationId: "MAIN-POS",
          stationName: "نقطة البيع الرئيسية",
          tablesEnabled: true,
          serviceChargePercentage: 0,
          allowDiscounts: true,
          maxDiscountPercentage: 100,
          discountReasonRequired: false,
          tipsEnabled: true,
          allowReturns: true,
          returnWindowMinutes: 1440,
          returnReasonRequired: true,
          refundWindowMinutes: 1440,
          requireReasonForCashDifference: true,
          cashDifferenceRequiresManager: true,
          managerRequiredCashDifferenceAmount: 25,
          deliveryAccountingPolicy: "RECOGNIZE_ON_COLLECTION",
          allowCloseSessionWithPendingDelivery: true,
          pendingDeliveryCloseRequiresManager: false,
          requireReasonForVoid: true,
          managerRequiredVoidAfterPayment: true,
          managerRequiredReprint: true,
          kdsWarningMinutes: 10,
          kdsCriticalMinutes: 20,
          shortcuts: {
            saveOrder: "F8",
            printReceipt: "F9",
            printKOT: "F10",
            clearCart: "F5",
          },
        }),
      );
      insert.run(
        "printing",
        JSON.stringify({
          defaultReceiptTemplate: "standard",
          defaultKOTTemplate: "kitchen-basic",
          defaultZReportTemplate: "z-report",
          autoPrintReceipt: false,
          autoPrintKOT: true,
          receiptAfterSale: "ASK",
          kitchenPrintMode: "AUTO",
          receiptPrinterIds: [],
          handoverPrinterIds: [],
          centralPrintDeviceKey: "",
          businessName: "DMS Restaurant",
          receiptHeader: "",
          receiptPhone: "",
          receiptAddress: "",
          receiptFooter: "شكراً لزيارتكم",
          currencyCode: "SYP",
        }),
      );
      insert.run(
        "theme",
        JSON.stringify({
          mode: "light",
          accentColor: "#3b82f6",
          borderRadius: 8,
        }),
      );
      insert.run(
        "navigation",
        JSON.stringify({
          defaultCollapsed: false,
          density: "comfortable",
          showSearch: true,
          showSectionTitles: true,
          showUserCard: true,
          showQuickPosButton: true,
          autoExpandActiveSection: false,
          hiddenSectionIds: [],
          hiddenItemIds: [],
          defaultCollapsedSectionIds: [],
        }),
      );
    }
  });

  seed();
  seedInventoryStockFromProducts(db);
}
