import React, { useEffect, useState } from "react";
import {
  Button,
  LoadingState,
  Tabs,
  useTheme,
  useToast,
  StandardPage,
} from "@dms/ui";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { DEFAULT_NAVIGATION_SETTINGS } from "@dms/shared";
import { useApi } from "../hooks/useApi";
import PermissionGate from "../components/PermissionGate";
import { PERMISSIONS } from "../lib/permissions";

// Sub-components
import { InventorySettings } from "./settings-components/InventorySettings";
import { POSSettings } from "./settings-components/POSSettings";
import { PrintingSettings } from "./settings-components/PrintingSettings";
import { ThemeSettings } from "./settings-components/ThemeSettings";
import { NavigationSettings } from "./settings-components/NavigationSettings";
import { RuntimeModeSettings } from "./settings-components/RuntimeModeSettings";
import { UpdateSettings } from "./settings-components/UpdateSettings";

import "../styles/SettingsPage.css";

type SettingsCategory =
  | "inventory"
  | "pos"
  | "printing"
  | "runtime"
  | "updates"
  | "theme"
  | "navigation";

const DEFAULT_SETTINGS: any = {
  accounting: {
    chartOfAccountsMapping: {
      posCash: "",
      posBank: "",
      revenue: "",
      discounts: "",
      taxPayable: "",
      inventory: "",
      cogs: "",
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
  },
  costing: {
    defaultAllocationMethod: "DIRECT",
    allocationBasis: "SALES",
    costCentersEnabled: false,
    defaultCostCenter: "GENERAL",
    costClassificationDefault: "DIRECT",
    autoCalculateUnitCost: true,
  },
  inventory: {
    valuationMethod: "WAC",
    defaultUnit: "Unit",
    lowStockThresholdGlobal: 10,
    autoDeductStockOnSale: true,
    allowNegativeStock: false,
    quantityPrecision: 2,
    unitConversionPolicy: "STRICT",
  },
  pos: {
    tablesEnabled: true,
    serviceChargePercentage: 0,
    allowDiscounts: true,
    maxDiscountPercentage: 100,
    discountReasonRequired: false,
    tipsEnabled: true,
    allowReturns: true,
    returnWindowMinutes: 1440,
    returnReasonRequired: true,
    whatsappManualEnabled: false,
    whatsappDefaultCountryCode: "963",
    whatsappConfirmationTemplate:
      "مرحباً {{customer_name}}، تم استلام طلبك رقم {{order_number}} من {{business_name}}.",
  },
  printing: {
    defaultReceiptTemplate: "standard",
    defaultKOTTemplate: "kitchen-basic",
    defaultZReportTemplate: "z-report",
    autoPrintReceipt: false,
    autoPrintKOT: true,
    receiptAfterSale: "ASK",
    kitchenPrintMode: "AUTO",
    receiptPrinterIds: [] as number[],
    handoverPrinterIds: [] as number[],
    centralPrintDeviceKey: "",
    businessName: "DMS Restaurant",
    receiptHeader: "",
    receiptPhone: "",
    receiptAddress: "",
    receiptFooter: "شكراً لزيارتكم",
    currencyCode: "SYP",
  },
  theme: { mode: "light", accentColor: "#3b82f6", borderRadius: 8 },
  navigation: {
    ...DEFAULT_NAVIGATION_SETTINGS,
    hiddenSectionIds: [],
    hiddenItemIds: [],
    defaultCollapsedSectionIds: [],
  },
};

export const SettingsPage: React.FC = () => {
  const api = useApi();
  const toast = useToast();
  const { setAccentColor, setBorderRadius } = useTheme();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<SettingsCategory>("pos");
  const [settings, setSettings] = useState<any>(DEFAULT_SETTINGS);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  // JSON of each category as last loaded/saved: used to warn about unsaved edits.
  const savedSnapshots = React.useRef<Record<string, string>>({});
  const isDirty = Boolean(
    savedSnapshots.current[activeTab] !== undefined &&
      JSON.stringify(settings[activeTab]) !== savedSnapshots.current[activeTab],
  );
  // Take the baseline once the loaded settings are on screen (defaults merged in).
  useEffect(() => {
    if (isLoading || Object.keys(savedSnapshots.current).length > 0) return;
    for (const key of Object.keys(settings)) {
      savedSnapshots.current[key] = JSON.stringify(settings[key]);
    }
  }, [isLoading, settings]);
  useEffect(() => {
    if (!isDirty) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [isDirty]);

  useEffect(() => {
    const loadSettings = async () => {
      setIsLoading(true);
      try {
        const data = await api<any>("/settings");
        const storedTheme = localStorage.getItem("dms-theme");
        const activeThemeMode =
          storedTheme === "light" ||
          storedTheme === "dark" ||
          storedTheme === "system"
            ? storedTheme
            : data.theme?.mode;

        setSettings((prev: any) => ({
          ...prev,
          ...data,
          accounting: { ...prev.accounting, ...data.accounting },
          costing: { ...prev.costing, ...data.costing },
          inventory: {
            ...prev.inventory,
            ...data.inventory,
            valuationMethod: "WAC",
          },
          pos: { ...prev.pos, ...data.pos },
          printing: { ...prev.printing, ...data.printing },
          theme: {
            ...prev.theme,
            ...data.theme,
            ...(activeThemeMode ? { mode: activeThemeMode } : {}),
          },
          navigation: { ...prev.navigation, ...data.navigation },
        }));

        if (data.theme?.accentColor) setAccentColor(data.theme.accentColor);
        if (Number.isFinite(data.theme?.borderRadius))
          setBorderRadius(data.theme.borderRadius);
      } catch (err) {
        console.error("Failed to load settings", err);
      } finally {
        setIsLoading(false);
      }
    };
    loadSettings();
  }, [api, setAccentColor, setBorderRadius]);

  const saveCategory = async () => {
    setIsSaving(true);
    try {
      await api(`/settings/${activeTab}`, {
        method: "PUT",
        body: JSON.stringify(settings[activeTab]),
      });
      // Re-read what the server really stored: a field the server dropped must not
      // look saved (it would silently vanish after leaving and returning).
      try {
        const fresh = await api<any>("/settings");
        if (fresh?.[activeTab]) {
          setSettings((prev: any) => ({
            ...prev,
            [activeTab]: { ...prev[activeTab], ...fresh[activeTab] },
          }));
          savedSnapshots.current[activeTab] = JSON.stringify({
            ...settings[activeTab],
            ...fresh[activeTab],
          });
        }
      } catch {
        savedSnapshots.current[activeTab] = JSON.stringify(settings[activeTab]);
      }
      toast.success(t("toast.settings.saved"));
      window.dispatchEvent(
        new CustomEvent("dms:settings-updated", {
          detail: { category: activeTab },
        }),
      );
    } catch (err: any) {
      toast.error(err.message || t("errors.settings.saveFailed"));
    } finally {
      setIsSaving(false);
    }
  };

  const tabs = [
    { id: "inventory", label: t("settings.tabs.inventory") },
    { id: "pos", label: t("settings.tabs.pos") },
    { id: "printing", label: t("settings.tabs.printing") },
    { id: "runtime", label: t("settings.tabs.runtime") },
    { id: "updates", label: t("settings.tabs.updates") },
    { id: "navigation", label: t("settings.tabs.navigation") },
    { id: "theme", label: t("settings.tabs.theme") },
  ];

  if (isLoading) return <LoadingState />;

  return (
    <StandardPage
      title={t("settings.title")}
      subtitle={t("settings.subtitle")}
      actions={
        <PermissionGate perm={PERMISSIONS.SET_MANAGE_SETTINGS}>
          <div className="settings-page__actions">
            <Button
              variant="secondary"
              onClick={() => navigate("/settings/onboarding")}
            >
              {t("settings.reviewOnboarding")}
            </Button>
            {activeTab !== "runtime" && activeTab !== "updates" && (
              <Button
                variant="primary"
                isLoading={isSaving}
                onClick={saveCategory}
              >
                {t("common.saveChanges")}
              </Button>
            )}
          </div>
        </PermissionGate>
      }
    >
      {isDirty && (
        <div
          role="status"
          style={{
            margin: "0 0 12px",
            padding: "8px 12px",
            borderRadius: 8,
            background: "var(--warning-bg, #fff4e5)",
            color: "var(--warning-text, #8a4b00)",
          }}
        >
          {t(
            "settings.unsavedChanges",
            "لديك تغييرات غير محفوظة في هذا القسم. اضغط «حفظ التغييرات» وإلا ستضيع عند مغادرة الصفحة.",
          )}
        </div>
      )}
      <Tabs
        tabs={tabs}
        defaultTab="pos"
        activeTab={activeTab}
        onTabChange={(tab) => setActiveTab(tab as SettingsCategory)}
        className="mb-6"
      />

      <div
        className={`settings-content ${activeTab === "navigation" ? "settings-content--wide" : "max-w-4xl"}`}
      >
        {activeTab === "inventory" && (
          <InventorySettings settings={settings} setSettings={setSettings} />
        )}
        {activeTab === "pos" && (
          <POSSettings settings={settings} setSettings={setSettings} />
        )}
        {activeTab === "printing" && (
          <PrintingSettings settings={settings} setSettings={setSettings} />
        )}
        {activeTab === "runtime" && <RuntimeModeSettings />}
        {activeTab === "updates" && <UpdateSettings />}
        {activeTab === "theme" && (
          <ThemeSettings settings={settings} setSettings={setSettings} />
        )}
        {activeTab === "navigation" && (
          <NavigationSettings
            value={settings.navigation}
            onChange={(navigation) =>
              setSettings((previous: any) => ({ ...previous, navigation }))
            }
          />
        )}
      </div>
    </StandardPage>
  );
};

export default SettingsPage;
