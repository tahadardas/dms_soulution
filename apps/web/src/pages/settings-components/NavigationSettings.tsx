import React, { useMemo, useState } from "react";
import { Button, Switch } from "@dms/ui";
import {
  DEFAULT_NAVIGATION_SETTINGS,
  type NavigationSettings as NavigationSettingsValue,
} from "@dms/shared";
import {
  ChevronDown,
  Eye,
  EyeOff,
  Grip,
  LockKeyhole,
  Menu,
  PanelLeftClose,
  RotateCcw,
  Search,
  Sparkles,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { APP_ROUTES } from "../../routes";
import {
  getNavigationSectionId,
  isNavigationRouteVisible,
  isProtectedNavigationItem,
  setIdVisibility,
} from "../../features/navigation/navigationModel";

interface NavigationSettingsProps {
  value: NavigationSettingsValue;
  onChange: (value: NavigationSettingsValue) => void;
}

interface NavigationCatalogSection {
  id: string;
  label: string;
  items: Array<{ id: string; label: string }>;
}

export const NavigationSettings: React.FC<NavigationSettingsProps> = ({
  value,
  onChange,
}) => {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");

  const catalog = useMemo<NavigationCatalogSection[]>(() => {
    const sections = new Map<string, NavigationCatalogSection>();
    APP_ROUTES.filter(
      (route) => route.navLabelKey && route.layout !== "public",
    ).forEach((route) => {
      const sectionId = getNavigationSectionId(route);
      const section = sections.get(sectionId) || {
        id: sectionId,
        label: t(sectionId),
        items: [],
      };
      section.items.push({
        id: route.id,
        label: t(route.navLabelKey || route.titleKey),
      });
      sections.set(sectionId, section);
    });
    return Array.from(sections.values());
  }, [t]);

  const filteredCatalog = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    if (!normalized) return catalog;
    return catalog
      .map((section) => ({
        ...section,
        items: section.items.filter((item) =>
          item.label.toLocaleLowerCase().includes(normalized),
        ),
      }))
      .filter(
        (section) =>
          section.label.toLocaleLowerCase().includes(normalized) ||
          section.items.length > 0,
      );
  }, [catalog, query]);

  const update = (patch: Partial<NavigationSettingsValue>) =>
    onChange({ ...value, ...patch });
  const visibleItemCount = catalog.reduce(
    (count, section) =>
      count +
      section.items.filter((item) =>
        isNavigationRouteVisible(
          { id: item.id, navSectionKey: section.id },
          value,
        ),
      ).length,
    0,
  );
  const totalItemCount = catalog.reduce(
    (count, section) => count + section.items.length,
    0,
  );

  const setSectionVisible = (
    section: NavigationCatalogSection,
    visible: boolean,
  ) => {
    if (section.items.some((item) => isProtectedNavigationItem(item.id)))
      return;
    update({
      hiddenSectionIds: setIdVisibility(
        value.hiddenSectionIds,
        section.id,
        visible,
      ),
    });
  };

  const setItemVisible = (itemId: string, visible: boolean) => {
    if (isProtectedNavigationItem(itemId)) return;
    update({
      hiddenItemIds: setIdVisibility(value.hiddenItemIds, itemId, visible),
    });
  };

  const toggleDefaultCollapsedSection = (sectionId: string) => {
    const shouldExpand = value.defaultCollapsedSectionIds.includes(sectionId);
    update({
      defaultCollapsedSectionIds: setIdVisibility(
        value.defaultCollapsedSectionIds,
        sectionId,
        shouldExpand,
      ),
    });
  };

  const restoreDefaults = () =>
    onChange({
      ...DEFAULT_NAVIGATION_SETTINGS,
      hiddenSectionIds: [],
      hiddenItemIds: [],
      defaultCollapsedSectionIds: [],
    });

  return (
    <div className="navigation-settings">
      <section className="navigation-settings__hero">
        <div className="navigation-settings__hero-icon">
          <Sparkles aria-hidden="true" />
        </div>
        <div>
          <span className="navigation-settings__eyebrow">
            {t("settings.navigation.eyebrow")}
          </span>
          <h2>{t("settings.navigation.title")}</h2>
          <p>{t("settings.navigation.description")}</p>
        </div>
        <div className="navigation-settings__counter">
          <strong>{visibleItemCount}</strong>
          <span>
            {t("settings.navigation.visibleOf", { total: totalItemCount })}
          </span>
        </div>
      </section>

      <div className="navigation-settings__layout">
        <div className="navigation-settings__controls">
          <section className="navigation-settings__card">
            <div className="navigation-settings__card-heading">
              <div>
                <h3>{t("settings.navigation.appearanceTitle")}</h3>
                <p>{t("settings.navigation.appearanceDescription")}</p>
              </div>
              <Menu aria-hidden="true" />
            </div>

            <div className="navigation-settings__choice-grid">
              <button
                type="button"
                className={!value.defaultCollapsed ? "is-selected" : ""}
                onClick={() => update({ defaultCollapsed: false })}
              >
                <Menu aria-hidden="true" />
                <strong>{t("settings.navigation.expanded")}</strong>
                <span>{t("settings.navigation.expandedHint")}</span>
              </button>
              <button
                type="button"
                className={value.defaultCollapsed ? "is-selected" : ""}
                onClick={() => update({ defaultCollapsed: true })}
              >
                <PanelLeftClose aria-hidden="true" />
                <strong>{t("settings.navigation.collapsed")}</strong>
                <span>{t("settings.navigation.collapsedHint")}</span>
              </button>
            </div>

            <div
              className="navigation-settings__segmented"
              role="group"
              aria-label={t("settings.navigation.density")}
            >
              <button
                type="button"
                className={value.density === "comfortable" ? "is-selected" : ""}
                onClick={() => update({ density: "comfortable" })}
              >
                {t("settings.navigation.comfortable")}
              </button>
              <button
                type="button"
                className={value.density === "compact" ? "is-selected" : ""}
                onClick={() => update({ density: "compact" })}
              >
                {t("settings.navigation.compact")}
              </button>
            </div>

            <div className="navigation-settings__switches">
              {(
                [
                  ["showSearch", "showSearch", "showSearchHint"],
                  [
                    "showSectionTitles",
                    "showSectionTitles",
                    "showSectionTitlesHint",
                  ],
                  ["showUserCard", "showUserCard", "showUserCardHint"],
                  ["showQuickPosButton", "showQuickPos", "showQuickPosHint"],
                  [
                    "autoExpandActiveSection",
                    "autoExpandActive",
                    "autoExpandActiveHint",
                  ],
                ] as const
              ).map(([key, labelKey, hintKey]) => (
                <div className="navigation-settings__switch-row" key={key}>
                  <div>
                    <strong>{t(`settings.navigation.${labelKey}`)}</strong>
                    <span>{t(`settings.navigation.${hintKey}`)}</span>
                  </div>
                  <Switch
                    checked={value[key]}
                    onCheckedChange={(checked) => update({ [key]: checked })}
                    label={t(`settings.navigation.${labelKey}`)}
                  />
                </div>
              ))}
            </div>
          </section>

          <section className="navigation-settings__card navigation-settings__catalog">
            <div className="navigation-settings__card-heading">
              <div>
                <h3>{t("settings.navigation.visibilityTitle")}</h3>
                <p>{t("settings.navigation.visibilityDescription")}</p>
              </div>
              <Eye aria-hidden="true" />
            </div>
            <div className="navigation-settings__catalog-tools">
              <label>
                <Search aria-hidden="true" />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t("settings.navigation.searchPlaceholder")}
                />
              </label>
              <Button variant="ghost" size="sm" onClick={restoreDefaults}>
                <RotateCcw size={16} aria-hidden="true" />
                {t("settings.navigation.restoreDefaults")}
              </Button>
            </div>

            <div className="navigation-settings__groups">
              {filteredCatalog.map((section) => {
                const protectedSection = section.items.some((item) =>
                  isProtectedNavigationItem(item.id),
                );
                const sectionVisible =
                  protectedSection ||
                  !value.hiddenSectionIds.includes(section.id);
                const startsCollapsed =
                  value.defaultCollapsedSectionIds.includes(section.id);
                return (
                  <article
                    className={`navigation-settings__group ${sectionVisible ? "" : "is-hidden"}`}
                    key={section.id}
                  >
                    <header>
                      <div className="navigation-settings__group-title">
                        <span className="navigation-settings__group-icon">
                          <Grip aria-hidden="true" />
                        </span>
                        <div>
                          <strong>{section.label}</strong>
                          <span>
                            {t("settings.navigation.itemCount", {
                              count: section.items.length,
                            })}
                          </span>
                        </div>
                      </div>
                      <div className="navigation-settings__group-actions">
                        <button
                          type="button"
                          className={startsCollapsed ? "is-active" : ""}
                          onClick={() =>
                            toggleDefaultCollapsedSection(section.id)
                          }
                          title={t("settings.navigation.startCollapsed")}
                        >
                          <ChevronDown aria-hidden="true" />
                        </button>
                        <Switch
                          checked={sectionVisible}
                          disabled={protectedSection}
                          onCheckedChange={(checked) =>
                            setSectionVisible(section, checked)
                          }
                          label={t("settings.navigation.toggleSection", {
                            section: section.label,
                          })}
                        />
                      </div>
                    </header>
                    {protectedSection && (
                      <div className="navigation-settings__protected-note">
                        <LockKeyhole aria-hidden="true" />
                        {t("settings.navigation.protectedSection")}
                      </div>
                    )}
                    <div className="navigation-settings__items">
                      {section.items.map((item) => {
                        const protectedItem = isProtectedNavigationItem(
                          item.id,
                        );
                        const itemVisible =
                          protectedItem ||
                          !value.hiddenItemIds.includes(item.id);
                        return (
                          <div
                            className={itemVisible ? "" : "is-hidden"}
                            key={item.id}
                          >
                            <span>
                              {itemVisible ? (
                                <Eye aria-hidden="true" />
                              ) : (
                                <EyeOff aria-hidden="true" />
                              )}
                              {item.label}
                            </span>
                            {protectedItem ? (
                              <LockKeyhole
                                className="navigation-settings__lock"
                                aria-label={t(
                                  "settings.navigation.protectedItem",
                                )}
                              />
                            ) : (
                              <Switch
                                checked={itemVisible}
                                disabled={!sectionVisible}
                                onCheckedChange={(checked) =>
                                  setItemVisible(item.id, checked)
                                }
                                label={t("settings.navigation.toggleItem", {
                                  item: item.label,
                                })}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        </div>

        <aside className="navigation-settings__preview-wrap">
          <div
            className={`navigation-settings__preview ${value.defaultCollapsed ? "is-collapsed" : ""}`}
          >
            <div className="navigation-settings__preview-brand">
              <span>D</span>
              {!value.defaultCollapsed && <strong>DMS SOULUTION</strong>}
            </div>
            {value.showSearch && !value.defaultCollapsed && (
              <div className="navigation-settings__preview-search">
                <Search aria-hidden="true" />
                {t("settings.navigation.searchPreview")}
              </div>
            )}
            <div className="navigation-settings__preview-menu">
              {catalog.map((section) => {
                const visibleItems = section.items.filter((item) =>
                  isNavigationRouteVisible(
                    { id: item.id, navSectionKey: section.id },
                    value,
                  ),
                );
                if (visibleItems.length === 0) return null;
                return (
                  <div key={section.id}>
                    {value.showSectionTitles && !value.defaultCollapsed && (
                      <span>{section.label}</span>
                    )}
                    {visibleItems.slice(0, 3).map((item, index) => (
                      <div
                        className={
                          index === 0 && section.id === catalog[0]?.id
                            ? "is-active"
                            : ""
                        }
                        key={item.id}
                      >
                        <i />
                        {!value.defaultCollapsed && <b>{item.label}</b>}
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          </div>
          <p>{t("settings.navigation.previewHint")}</p>
        </aside>
      </div>
    </div>
  );
};
