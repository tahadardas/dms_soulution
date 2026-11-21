import { z } from "zod";

// --- Accounting Settings ---
export const AccountingSettingsSchema = z.object({
  chartOfAccountsMapping: z
    .record(z.string(), z.string())
    .describe('Maps logical names to account codes (e.g., "Cash" -> "1010")'),
  currencyCode: z.string().length(3).default("SYP"),
  baseCurrencyCode: z.string().length(3).default("SYP"),
  currencySymbol: z.string().min(1).max(12).default("ل.س"),
  exchangeRate: z.number().positive().default(1),
  postingPolicy: z.enum(["IMMEDIATE", "MANUAL", "BATCH"]).default("IMMEDIATE"),
  fiscalYearStartMonth: z.number().min(1).max(12).default(1),
  fiscalYearStartDay: z.number().min(1).max(28).default(1),
  fiscalPeriodType: z
    .enum(["MONTHLY", "QUARTERLY", "YEARLY"])
    .default("MONTHLY"),
  allowManualJournalEntries: z.boolean().default(true),
});

// --- Costing Settings ---
export const CostingSettingsSchema = z.object({
  defaultAllocationMethod: z
    .enum(["DIRECT", "STEP_DOWN", "RECIPROCAL"])
    .default("DIRECT"),
  allocationBasis: z.enum(["SALES", "UNITS", "LABOR_HOURS"]).default("SALES"),
  costCentersEnabled: z.boolean().default(false),
  defaultCostCenter: z.string().default("GENERAL"),
  costClassificationDefault: z
    .enum(["DIRECT", "INDIRECT", "OVERHEAD"])
    .default("DIRECT"),
  autoCalculateUnitCost: z.boolean().default(true),
});

// --- Inventory Settings ---
export const InventorySettingsSchema = z.object({
  valuationMethod: z.enum(["WAC"]).default("WAC"),
  defaultUnit: z.string().default("Unit"),
  lowStockThresholdGlobal: z.number().default(10),
  autoDeductStockOnSale: z.boolean().default(true),
  allowNegativeStock: z.boolean().default(false),
  quantityPrecision: z.number().min(0).max(4).default(2),
  unitConversionPolicy: z.enum(["STRICT", "FLEXIBLE"]).default("STRICT"),
  recipesEnabled: z.boolean().default(false),
});

// --- POS Settings ---
export const POSSettingsSchema = z.object({
  restaurantMode: z.enum(["COUNTER", "TABLE_SERVICE"]).default("COUNTER"),
  defaultDineInPaymentMode: z.enum(["PAY_NOW", "PAY_LATER"]).default("PAY_NOW"),
  stationId: z.string().default("MAIN-POS"),
  stationName: z.string().default("نقطة البيع الرئيسية"),
  tablesEnabled: z.boolean().default(true),
  serviceChargePercentage: z.number().min(0).max(100).default(0),
  allowDiscounts: z.boolean().default(true),
  maxDiscountPercentage: z.number().min(0).max(100).default(100),
  discountReasonRequired: z.boolean().default(false),
  tipsEnabled: z.boolean().default(true),
  allowReturns: z.boolean().default(true),
  returnWindowMinutes: z.number().min(0).default(1440), // 24 hours
  returnReasonRequired: z.boolean().default(true),
  refundWindowMinutes: z.number().optional(),

  // Optional manual WhatsApp confirmation. Opening wa.me never means that a
  // message was sent, and saving an order never depends on this setting.
  whatsappManualEnabled: z.boolean().default(false),
  whatsappDefaultCountryCode: z.string().regex(/^\d{1,4}$/).default("963"),
  whatsappConfirmationTemplate: z.string().trim().min(1).max(500).default(
    "مرحباً {{customer_name}}، تم استلام طلبك رقم {{order_number}} من {{business_name}}.",
  ),

  // Accounting Control Policies
  cashDifferenceToleranceAmount: z.number().default(0),
  cashDifferenceRequiresManager: z.boolean().default(true),
  allowCloseSessionWithPendingDelivery: z.boolean().default(false),
  pendingDeliveryCloseRequiresManager: z.boolean().default(true),
  maxCashierDiscountPercent: z.number().default(5),
  maxCashierDiscountAmount: z.number().default(0),
  managerRequiredDiscountPercent: z.number().default(5),
  managerRequiredReturnAmount: z.number().default(0),
  kdsWarningMinutes: z.number().int().positive().default(10),
  kdsCriticalMinutes: z.number().int().positive().default(20),
  managerRequiredVoidAfterPayment: z.boolean().default(true),
  managerRequiredReprint: z.boolean().default(true),
  requireReasonForReturn: z.boolean().default(true),
  requireReasonForVoid: z.boolean().default(true),
  requireReasonForCashDifference: z.boolean().default(true),

  // Keyboard Shortcuts
  shortcuts: z
    .object({
      saveOrder: z.string().default("F8"),
      printReceipt: z.string().default("F9"),
      printKOT: z.string().default("F10"),
      clearCart: z.string().default("F5"),
    })
    .default({
      saveOrder: "F8",
      printReceipt: "F9",
      printKOT: "F10",
      clearCart: "F5",
    }),
});

// --- Printing Settings ---
export const PrintingSettingsSchema = z.object({
  defaultReceiptTemplate: z.string().default("standard"),
  defaultKOTTemplate: z.string().default("kitchen-basic"),
  defaultZReportTemplate: z.string().default("z-report"),
  autoPrintReceipt: z.boolean().default(true),
  autoPrintKOT: z.boolean().default(true),
  receiptAfterSale: z.enum(["NONE", "ASK", "AUTO"]).default("ASK"),
  kitchenPrintMode: z.enum(["NONE", "AUTO"]).default("AUTO"),
  receiptPrinterIds: z.array(z.number().int().positive()).max(10).default([]),
  handoverPrinterIds: z.array(z.number().int().positive()).max(10).default([]),
  // Device key of the main computer that executes every USB/Windows print job.
  centralPrintDeviceKey: z.string().trim().max(200).default(""),
  businessName: z.string().default("DMS Restaurant"),
  receiptHeader: z.string().default(""),
  receiptPhone: z.string().default(""),
  receiptAddress: z.string().default(""),
  receiptFooter: z.string().default("شكراً لزيارتكم"),
  currencyCode: z.string().default("SYP"),
});

export const BusinessSettingsSchema = z.object({
  name: z.string().trim().min(1).max(160),
  shortName: z.string().trim().max(80).default(""),
  timeZone: z.string().trim().default("Asia/Damascus").refine((value) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: value }).format(new Date());
      return true;
    } catch {
      return false;
    }
  }, "Invalid IANA time zone"),
  phone: z.string().trim().max(80).default(""),
  address: z.string().trim().max(300).default(""),
  receiptHeader: z.string().trim().max(300).default(""),
  receiptFooter: z.string().trim().max(300).default("شكراً لزيارتكم"),
});

// --- Theme Settings ---
export const ThemeSettingsSchema = z.object({
  mode: z.enum(["light", "dark", "system"]).default("light"),
  accentColor: z.string().default("#3b82f6"),
  primaryColor: z.string().optional(),
  borderRadius: z.number().default(8),
});

// --- Navigation Settings ---
export const DEFAULT_NAVIGATION_SETTINGS = {
  defaultCollapsed: false,
  density: "comfortable" as const,
  showSearch: true,
  showSectionTitles: true,
  showUserCard: true,
  showQuickPosButton: true,
  autoExpandActiveSection: false,
  hiddenSectionIds: [] as string[],
  hiddenItemIds: [] as string[],
  defaultCollapsedSectionIds: [] as string[],
};

const NavigationIdSchema = z.string().trim().min(1).max(120);

export const NavigationSettingsSchema = z.object({
  defaultCollapsed: z
    .boolean()
    .default(DEFAULT_NAVIGATION_SETTINGS.defaultCollapsed),
  density: z
    .enum(["comfortable", "compact"])
    .default(DEFAULT_NAVIGATION_SETTINGS.density),
  showSearch: z.boolean().default(DEFAULT_NAVIGATION_SETTINGS.showSearch),
  showSectionTitles: z
    .boolean()
    .default(DEFAULT_NAVIGATION_SETTINGS.showSectionTitles),
  showUserCard: z.boolean().default(DEFAULT_NAVIGATION_SETTINGS.showUserCard),
  showQuickPosButton: z
    .boolean()
    .default(DEFAULT_NAVIGATION_SETTINGS.showQuickPosButton),
  autoExpandActiveSection: z
    .boolean()
    .default(DEFAULT_NAVIGATION_SETTINGS.autoExpandActiveSection),
  hiddenSectionIds: z
    .array(NavigationIdSchema)
    .max(50)
    .default(DEFAULT_NAVIGATION_SETTINGS.hiddenSectionIds),
  hiddenItemIds: z
    .array(NavigationIdSchema)
    .max(200)
    .default(DEFAULT_NAVIGATION_SETTINGS.hiddenItemIds),
  defaultCollapsedSectionIds: z
    .array(NavigationIdSchema)
    .max(50)
    .default(DEFAULT_NAVIGATION_SETTINGS.defaultCollapsedSectionIds),
});

export type NavigationSettings = z.infer<typeof NavigationSettingsSchema>;

// --- Aggregated System Settings ---
export const SystemSettingsSchema = z.object({
  business: BusinessSettingsSchema,
  accounting: AccountingSettingsSchema,
  costing: CostingSettingsSchema,
  inventory: InventorySettingsSchema,
  pos: POSSettingsSchema,
  printing: PrintingSettingsSchema,
  theme: ThemeSettingsSchema,
  navigation: NavigationSettingsSchema,
});

export type SystemSettings = z.infer<typeof SystemSettingsSchema>;

// --- Settings History & API ---
export const SettingsUpdateSchema = z.object({
  category: z.enum([
    "business",
    "accounting",
    "costing",
    "inventory",
    "pos",
    "printing",
    "theme",
    "navigation",
    "all",
  ]),
  data: z.any(),
});
