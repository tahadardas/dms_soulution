import Database, { Database as DatabaseType } from "better-sqlite3";
import {
  AccountingSettingsSchema,
  BusinessSettingsSchema,
  CostingSettingsSchema,
  InventorySettingsSchema,
  NavigationSettingsSchema,
  POSSettingsSchema,
  PrintingSettingsSchema,
  ThemeSettingsSchema,
} from "@dms/shared/src/schemas/settings";
import { AppError } from "../errors/errorContract";

export const SETTINGS_CATEGORIES = [
  "business",
  "accounting",
  "costing",
  "inventory",
  "pos",
  "printing",
  "theme",
  "navigation",
] as const;
export type SettingsCategory = (typeof SETTINGS_CATEGORIES)[number];

export class SettingsService {
  private db: DatabaseType;

  constructor(db: DatabaseType) {
    this.db = db;
  }

  private normalizeForCompatibility(category: string, value: any): any {
    if (category === "inventory" && value && typeof value === "object") {
      return {
        ...value,
        // Older builds exposed FIFO even though inventory movements have always
        // been valued with WAC. Keep legacy databases and clients operable.
        valuationMethod: "WAC",
      };
    }
    return value;
  }

  /**
   * Get settings for a specific category or the whole system.
   */
  getSettings(category: string = "all"): any {
    if (category === "all") {
      const rows = this.db.prepare("SELECT key, value FROM settings").all() as {
        key: string;
        value: string;
      }[];
      const settings: any = {};
      rows.forEach((row) => {
        settings[row.key] = this.normalizeForCompatibility(
          row.key,
          JSON.parse(row.value),
        );
      });
      return settings;
    } else {
      const row = this.db
        .prepare("SELECT value FROM settings WHERE key = ?")
        .get(category) as { value: string } | undefined;
      return row
        ? this.normalizeForCompatibility(category, JSON.parse(row.value))
        : null;
    }
  }

  /**
   * Update settings for a category, tracking version and history.
   */
  updateSettings(category: string, data: any, userId: number): void {
    // Validate if category is valid
    if (!(SETTINGS_CATEGORIES as readonly string[]).includes(category)) {
      throw new Error(`Invalid settings category: ${category}`);
    }

    const schemaMap: Record<string, any> = {
      business: BusinessSettingsSchema,
      accounting: AccountingSettingsSchema,
      costing: CostingSettingsSchema,
      inventory: InventorySettingsSchema,
      pos: POSSettingsSchema,
      printing: PrintingSettingsSchema,
      theme: ThemeSettingsSchema,
      navigation: NavigationSettingsSchema,
    };

    const normalizedInput = { ...(data || {}) };

    if (category === "accounting") {
      if (
        normalizedInput.fiscalYearStartMonth == null &&
        normalizedInput.fiscalPeriodStartMonth != null
      ) {
        normalizedInput.fiscalYearStartMonth =
          normalizedInput.fiscalPeriodStartMonth;
      }
      if (normalizedInput.currencyCode) {
        normalizedInput.currencyCode = String(
          normalizedInput.currencyCode,
        ).toUpperCase();
      }
      normalizedInput.baseCurrencyCode = String(
        normalizedInput.baseCurrencyCode ||
          normalizedInput.currencyCode ||
          "SYP",
      ).toUpperCase();
      normalizedInput.exchangeRate = Number(normalizedInput.exchangeRate || 1);
    }
    if (category === "costing") {
      const allowedMethods = ["DIRECT", "STEP_DOWN", "RECIPROCAL"];
      if (
        normalizedInput.defaultAllocationMethod &&
        !allowedMethods.includes(normalizedInput.defaultAllocationMethod)
      ) {
        normalizedInput.defaultAllocationMethod = "DIRECT";
      }
    }
    if (category === "inventory") {
      // FIFO was mistakenly presented by older clients while only WAC was
      // implemented. Normalize every legacy/unsupported value instead of
      // preventing administrators from saving unrelated inventory settings.
      normalizedInput.valuationMethod = "WAC";
    }
    if (category === "pos") {
      if (
        normalizedInput.returnWindowMinutes == null &&
        normalizedInput.refundWindowMinutes != null
      ) {
        normalizedInput.returnWindowMinutes =
          normalizedInput.refundWindowMinutes;
      }
    }
    if (category === "printing") {
      if (!normalizedInput.receiptAfterSale) {
        normalizedInput.receiptAfterSale =
          normalizedInput.autoPrintReceipt === true ? "AUTO" : "ASK";
      }
      if (!normalizedInput.kitchenPrintMode) {
        normalizedInput.kitchenPrintMode =
          normalizedInput.autoPrintKOT === true ? "AUTO" : "NONE";
      }
      normalizedInput.autoPrintReceipt =
        normalizedInput.receiptAfterSale === "AUTO";
      normalizedInput.autoPrintKOT =
        normalizedInput.kitchenPrintMode === "AUTO";
    }
    if (category === "theme") {
      if (!normalizedInput.accentColor && normalizedInput.primaryColor) {
        normalizedInput.accentColor = normalizedInput.primaryColor;
      }
    }

    if (category === "accounting") {
      if ("approvedCurrencyConversion" in normalizedInput) {
        throw new AppError("CURRENCY_CONFIGURATION_INVALID", 409, {
          reason: "currency_conversion_unsupported",
        });
      }
    }

    const schema = schemaMap[category];
    const parsed = schema.safeParse(normalizedInput);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const path = issue?.path?.length ? issue.path.join(".") : "settings";
      throw new Error(`Invalid ${category} settings: ${path} ${issue.message}`);
    }
    const normalized = parsed.data;

    const current = this.db
      .prepare("SELECT value, version FROM settings WHERE key = ?")
      .get(category) as { value: string; version: number } | undefined;

    if (category === "accounting") {
      let currentValue: Record<string, unknown> = {};
      try {
        currentValue = current ? JSON.parse(current.value) : {};
      } catch {
        currentValue = {};
      }
      const previousBaseCurrency = String(
        currentValue.baseCurrencyCode || currentValue.currencyCode || "SYP"
      ).trim().toUpperCase();
      const nextBaseCurrency = String(normalized.baseCurrencyCode || "SYP").trim().toUpperCase();
      if (previousBaseCurrency !== nextBaseCurrency) {
        const openSession = this.db
          .prepare("SELECT id FROM pos_sessions WHERE status = 'OPEN' LIMIT 1")
          .get();
        if (openSession) {
          throw new AppError("CURRENCY_CONFIGURATION_INVALID", 409, {
            reason: "open_pos_session",
          });
        }
        const hasLedgers = this.db
          .prepare(`
            SELECT 1 FROM journal_entries
            UNION ALL
            SELECT 1 FROM orders
            UNION ALL
            SELECT 1 FROM purchase_invoices
            UNION ALL
            SELECT 1 FROM sales_invoices
            LIMIT 1
          `)
          .get();
        if (hasLedgers) {
          throw new AppError("CURRENCY_CONFIGURATION_INVALID", 409, {
            reason: "existing_financial_ledgers",
          });
        }
      }
    }

    const newVersion = (current?.version || 0) + 1;
    const valueJson = JSON.stringify(normalized);

    const transaction = this.db.transaction(() => {
      // Update current settings
      this.db
        .prepare(
          `
                INSERT INTO settings (key, value, version, updated_at)
                VALUES (?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    version = excluded.version,
                    updated_at = excluded.updated_at
            `,
        )
        .run(category, valueJson, newVersion);

      // Record history
      this.db
        .prepare(
          `
                INSERT INTO settings_history (key, value, version, changed_by)
                VALUES (?, ?, ?, ?)
            `,
        )
        .run(category, valueJson, newVersion, userId);
    });

    transaction();
  }

  /**
   * Get history of changes for a category.
   */
  getHistory(category: string) {
    return this.db
      .prepare(
        `
            SELECT sh.*, u.username as changed_by_name
            FROM settings_history sh
            LEFT JOIN users u ON sh.changed_by = u.id
            WHERE sh.key = ?
            ORDER BY sh.version DESC
        `,
      )
      .all(category);
  }
}
