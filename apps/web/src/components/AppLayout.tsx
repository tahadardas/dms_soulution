import React, { useEffect, useLayoutEffect, useMemo, useState } from "react";
import {
  AdminLayout,
  Button,
  Sidebar,
  TopBar,
  useToast,
  useTheme,
} from "@dms/ui";
import {
  DEFAULT_NAVIGATION_SETTINGS,
  NavigationSettingsSchema,
  type NavigationSettings,
} from "@dms/shared";
import { Outlet, useLocation, useNavigate, matchPath } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useAppConfig } from "../context/AppConfigContext";
import { useApi } from "../hooks/useApi";
import { useConnectionStatus, type ConnectionState } from "../services/connectionStatusService";
import { APP_ROUTES, getBreadcrumbs } from "../routes";
import { BackButton } from "./BackButton";
import { useBackNavigation } from "../hooks/useBackNavigation";
import { Breadcrumbs } from "./Breadcrumbs";
import { ARABIC_ROLE_LABELS, PERMISSIONS } from "../lib/permissions";
import { useTranslation } from "react-i18next";
import { DEFAULT_CURRENCY, setStoredCurrency } from "../utils/format";
import {
  FileText,
  HelpCircle,
  LogOut,
  Menu,
  Moon,
  Search,
  ShoppingCart,
  Sun,
  UtensilsCrossed,
} from "lucide-react";
import {
  filterVisibleNavigationRoutes,
  getNavigationSectionId,
} from "../features/navigation/navigationModel";
import { ROUTE_ICONS, SECTION_ICONS } from "../features/navigation/routeIcons";
import "../styles/AppShell.css";
import { useDMSHotkey } from "../shortcuts/DMSShortcutProvider";

interface StoredSidebarPreferences {
  collapsed?: boolean;
  collapsedSectionIds?: string[];
}

interface AppSidebarItem {
  id: string;
  label: string;
  href: string;
  icon: React.ReactNode;
  active: boolean;
  onClick: (event: React.MouseEvent<HTMLAnchorElement>) => void;
}

interface AppSidebarSection {
  id: string;
  title: string;
  icon: React.ReactNode;
  items: AppSidebarItem[];
}

const defaultNavigationSettings = (): NavigationSettings => ({
  ...DEFAULT_NAVIGATION_SETTINGS,
  hiddenSectionIds: [],
  hiddenItemIds: [],
  defaultCollapsedSectionIds: [],
});

const readSidebarPreferences = (key: string): StoredSidebarPreferences => {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as StoredSidebarPreferences;
    return {
      collapsed:
        typeof parsed.collapsed === "boolean" ? parsed.collapsed : undefined,
      collapsedSectionIds: Array.isArray(parsed.collapsedSectionIds)
        ? parsed.collapsedSectionIds.filter(
            (value) => typeof value === "string",
          )
        : undefined,
    };
  } catch {
    return {};
  }
};

const writeSidebarPreferences = (
  key: string,
  value: StoredSidebarPreferences,
): void => {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // A locked-down workstation may disable local storage. The menu still
    // works for the current session in that case.
  }
};

export const AppLayout: React.FC = () => {
  const { user, logout, hasPermission, updateUserSettings } = useAuth();
  const { apiUrl, runtimeConfig } = useAppConfig();
  const { theme, setTheme } = useTheme();
  const api = useApi();
  const location = useLocation();
  const navigate = useNavigate();
  const { goBack } = useBackNavigation();
  const { state: connectionState } = useConnectionStatus(
    apiUrl,
    runtimeConfig.serverInstallationId,
    Boolean(user && !user.mustChangePassword && apiUrl),
  );
  const [navigationSettings, setNavigationSettings] =
    useState<NavigationSettings>(defaultNavigationSettings);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [collapsedSectionIds, setCollapsedSectionIds] = useState<string[]>([]);
  const [sidebarQuery, setSidebarQuery] = useState("");
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const sidebarPreferenceKey = `dms:sidebar:${user?.username || "anonymous"}`;

  useEffect(() => {
    if (!user || user.mustChangePassword) return;
    api<{ currencyCode?: string }>("/settings/accounting")
      .then((data) => {
        const nextCurrency = data?.currencyCode || DEFAULT_CURRENCY;
        setStoredCurrency(nextCurrency);
      })
      .catch(() => null);
  }, [api, user]);

  useEffect(() => {
    if (!user || user.mustChangePassword) return;
    let active = true;
    let preferencesInitialized = false;

    const applySettings = (raw: unknown) => {
      const parsed = NavigationSettingsSchema.safeParse(raw || {});
      const nextSettings = parsed.success
        ? parsed.data
        : defaultNavigationSettings();
      if (!active) return;
      setNavigationSettings(nextSettings);

      if (!preferencesInitialized) {
        const saved = readSidebarPreferences(sidebarPreferenceKey);
        setSidebarCollapsed(saved.collapsed ?? nextSettings.defaultCollapsed);
        setCollapsedSectionIds(
          saved.collapsedSectionIds ?? nextSettings.defaultCollapsedSectionIds,
        );
        preferencesInitialized = true;
      }
    };

    const loadNavigationSettings = () => {
      api<unknown>("/settings/navigation")
        .then(applySettings)
        .catch(() => applySettings(DEFAULT_NAVIGATION_SETTINGS));
    };

    const handleSettingsUpdate = (event: Event) => {
      const category = (event as CustomEvent<{ category?: string }>).detail
        ?.category;
      if (!category || category === "navigation") loadNavigationSettings();
    };

    loadNavigationSettings();
    window.addEventListener("dms:settings-updated", handleSettingsUpdate);
    return () => {
      active = false;
      window.removeEventListener("dms:settings-updated", handleSettingsUpdate);
    };
  }, [api, sidebarPreferenceKey, user]);

  useDMSHotkey("global.back", () => goBack(), {}, [goBack]);

  useLayoutEffect(() => {
    const content = document.querySelector<HTMLElement>(
      ".dms-admin-layout__content",
    );
    if (content) {
      content.scrollTop = 0;
      content.scrollLeft = 0;
    }
    window.scrollTo(0, 0);
  }, [location.pathname]);

  const breadcrumbs = useMemo(
    () => getBreadcrumbs(location.pathname),
    [location.pathname],
  );

  const navSections = useMemo(() => {
    const navRoutes = APP_ROUTES.filter(
      (route) => route.navLabelKey && route.layout !== "public",
    );
    const permittedRoutes = navRoutes.filter((route) => {
      if (!route.permissions || route.permissions.length === 0) return true;
      return route.permissions.some((permission) => hasPermission(permission));
    });

    const visibleRoutes = filterVisibleNavigationRoutes(
      permittedRoutes,
      navigationSettings,
    );
    const normalizedQuery = sidebarQuery.trim().toLocaleLowerCase();
    const sections = new Map<string, AppSidebarSection>();

    visibleRoutes.forEach((route) => {
      const label = route.navLabelKey
        ? t(route.navLabelKey)
        : t(route.titleKey);
      const sectionId = getNavigationSectionId(route);
      const sectionTitle = t(sectionId);
      if (
        normalizedQuery &&
        !label.toLocaleLowerCase().includes(normalizedQuery) &&
        !sectionTitle.toLocaleLowerCase().includes(normalizedQuery)
      ) {
        return;
      }

      const ItemIcon = ROUTE_ICONS[route.id] || FileText;
      const SectionIcon = SECTION_ICONS[sectionId] || Menu;
      const item = {
        id: route.id,
        label,
        href: route.path,
        icon: <ItemIcon aria-hidden="true" />,
        active: !!matchPath({ path: route.path, end: true }, location.pathname),
        onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
          event.preventDefault();
          setSidebarQuery("");
          navigate(route.path);
        },
      };
      const section: AppSidebarSection = sections.get(sectionId) || {
        id: sectionId,
        title: sectionTitle,
        icon: <SectionIcon aria-hidden="true" />,
        items: [],
      };
      section.items.push(item);
      sections.set(sectionId, section);
    });

    return Array.from(sections.values());
  }, [
    hasPermission,
    location.pathname,
    navigate,
    navigationSettings,
    sidebarQuery,
    t,
  ]);

  const effectiveCollapsedSectionIds = useMemo(() => {
    if (sidebarQuery.trim()) return [];
    if (!navigationSettings.autoExpandActiveSection) return collapsedSectionIds;
    const activeSectionIds = new Set(
      navSections
        .filter((section) => section.items.some((item) => item.active))
        .map((section) => section.id),
    );
    return collapsedSectionIds.filter(
      (sectionId) => !activeSectionIds.has(sectionId),
    );
  }, [
    collapsedSectionIds,
    navSections,
    navigationSettings.autoExpandActiveSection,
    sidebarQuery,
  ]);

  const toggleSidebar = () => {
    setSidebarCollapsed((previous) => {
      const next = !previous;
      const saved = readSidebarPreferences(sidebarPreferenceKey);
      writeSidebarPreferences(sidebarPreferenceKey, {
        ...saved,
        collapsed: next,
      });
      return next;
    });
  };

  const toggleSidebarSection = (sectionId: string) => {
    setCollapsedSectionIds((previous) => {
      const next = previous.includes(sectionId)
        ? previous.filter((id) => id !== sectionId)
        : [...previous, sectionId];
      const saved = readSidebarPreferences(sidebarPreferenceKey);
      writeSidebarPreferences(sidebarPreferenceKey, {
        ...saved,
        collapsedSectionIds: next,
      });
      return next;
    });
  };

  const isDark = useMemo(() => {
    if (theme === "system") {
      return window.matchMedia("(prefers-color-scheme: dark)").matches;
    }
    return theme === "dark";
  }, [theme]);

  const toggleTheme = () => {
    if (theme === "dark") {
      setTheme("light");
    } else if (theme === "light") {
      setTheme("dark");
    } else {
      const isSystemDark = window.matchMedia(
        "(prefers-color-scheme: dark)",
      ).matches;
      setTheme(isSystemDark ? "light" : "dark");
    }
  };

  const changeLanguage = async (lang: "en" | "ar") => {
    if (i18n.language === lang) return;
    await i18n.changeLanguage(lang);
    if (user) {
      try {
        await updateUserSettings({ language: lang });
      } catch (err: any) {
        toast.error(err?.message || t("errors.languageSync"));
      }
    }
  };

  const connectionLabelMap: Record<ConnectionState, string> = {
    CONNECTED: t("nav.topbar.apiOnline"),
    RECONNECTING: t("lan.status.reconnecting"),
    OFFLINE: t("nav.topbar.apiOffline"),
    MAINTENANCE: t("lan.status.maintenance"),
    IDENTITY_MISMATCH: t("lan.status.identityMismatch"),
  };

  return (
    <AdminLayout
      sidebar={
        <Sidebar
          header={
            <div className="app-sidebar__brand">
              <span className="app-sidebar__brand-mark">
                <UtensilsCrossed aria-hidden="true" />
              </span>
              <span className="app-sidebar__brand-copy">
                <strong className="app-sidebar__brand-name">
                  {t("common.appTitle")}
                </strong>
                <small>{t("settings.navigation.workspaceLabel")}</small>
              </span>
            </div>
          }
          toolbar={
            (navigationSettings.showQuickPosButton &&
              hasPermission(PERMISSIONS.POS_SALE)) ||
            (navigationSettings.showSearch && !sidebarCollapsed) ? (
              <div className="app-sidebar__tools">
                {navigationSettings.showQuickPosButton &&
                  hasPermission(PERMISSIONS.POS_SALE) && (
                    <button
                      type="button"
                      className="app-sidebar__pos-button"
                      onClick={() => navigate("/pos")}
                      title={t("nav.topbar.launchPos")}
                    >
                      <ShoppingCart aria-hidden="true" />
                      <span>{t("nav.topbar.launchPos")}</span>
                    </button>
                  )}
                {navigationSettings.showSearch && !sidebarCollapsed && (
                  <label className="app-sidebar__search">
                    <Search aria-hidden="true" />
                    <input
                      value={sidebarQuery}
                      onChange={(event) => setSidebarQuery(event.target.value)}
                      placeholder={t("settings.navigation.searchMenu")}
                    />
                  </label>
                )}
              </div>
            ) : undefined
          }
          sections={navSections}
          collapsed={sidebarCollapsed}
          density={navigationSettings.density}
          showSectionTitles={navigationSettings.showSectionTitles}
          collapsedSectionIds={effectiveCollapsedSectionIds}
          onToggleCollapsed={toggleSidebar}
          onSectionToggle={toggleSidebarSection}
          collapseLabel={t("settings.navigation.collapseSidebar")}
          expandLabel={t("settings.navigation.expandSidebar")}
          expandSectionLabel={t("settings.navigation.expandSection")}
          collapseSectionLabel={t("settings.navigation.collapseSection")}
          ariaLabel={t("settings.navigation.mainNavigation")}
          emptyState={<span>{t("settings.navigation.noResults")}</span>}
          footer={
            user && navigationSettings.showUserCard ? (
              <div
                className={`app-sidebar__footer ${sidebarCollapsed ? "app-sidebar__footer--collapsed" : ""}`}
              >
                <span className="app-sidebar__avatar">
                  {user.username.slice(0, 1).toLocaleUpperCase()}
                </span>
                <div className="app-sidebar__user">
                  <span className="app-sidebar__username">{user.username}</span>
                  <span className="app-sidebar__role">
                    {ARABIC_ROLE_LABELS[user.role] || user.role}
                  </span>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => logout()}
                  title={t("nav.topbar.signOut")}
                  aria-label={t("nav.topbar.signOut")}
                >
                  <LogOut size={17} aria-hidden="true" />
                  <span>{t("nav.topbar.signOut")}</span>
                </Button>
              </div>
            ) : null
          }
        />
      }
      topbar={
        <TopBar
          logo={<BackButton className="app-topbar__back" />}
          title={t("common.appTitle")}
          actions={
            <div className="app-topbar__actions">
              <span
                className={`app-health app-health--${connectionState.toLowerCase()}`}
                role="status"
                aria-live="polite"
              >
                {connectionLabelMap[connectionState]}
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="app-command-trigger"
                onClick={() => window.dispatchEvent(new CustomEvent("dms:command-palette-open"))}
                title={t("ux.command.open", "البحث العام (Ctrl+K)")}
                aria-label={t("ux.command.open", "البحث العام (Ctrl+K)")}
              >
                <Search size={18} aria-hidden="true" />
                <span>Ctrl K</span>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => window.dispatchEvent(new CustomEvent("dms:tour-start"))}
                title={t("ux.tours.restart", "بدء الجولة التعليمية")}
                aria-label={t("ux.tours.restart", "بدء الجولة التعليمية")}
              >
                <HelpCircle size={18} aria-hidden="true" />
              </Button>
              <div className="app-topbar__lang">
                <Button
                  variant={i18n.language === "ar" ? "primary" : "ghost"}
                  size="sm"
                  onClick={() => changeLanguage("ar")}
                >
                  {t("common.language.ar")}
                </Button>
                <Button
                  variant={i18n.language === "en" ? "primary" : "ghost"}
                  size="sm"
                  onClick={() => changeLanguage("en")}
                >
                  {t("common.language.en")}
                </Button>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={toggleTheme}
                className="theme-toggle-btn"
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: "2.5rem",
                  height: "2.5rem",
                  flex: "0 0 2.5rem",
                  padding: 0,
                }}
                aria-label={
                  isDark ? t("common.theme.light") : t("common.theme.dark")
                }
                aria-pressed={isDark}
                title={
                  isDark ? t("common.theme.light") : t("common.theme.dark")
                }
              >
                {isDark ? (
                  <Sun
                    size={18}
                    style={{ color: "#F59E0B" }}
                  />
                ) : (
                  <Moon size={18} style={{ color: "#3B82F6" }} />
                )}
              </Button>
            </div>
          }
        >
          <Breadcrumbs items={breadcrumbs} />
        </TopBar>
      }
    >
      <div className="app-content">
        <Outlet />
      </div>
    </AdminLayout>
  );
};

export default AppLayout;
