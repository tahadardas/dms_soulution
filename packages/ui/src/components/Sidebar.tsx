import React from "react";
import "./Sidebar.css";

export interface SidebarItem {
  id: string;
  label: string;
  icon?: React.ReactNode;
  href?: string;
  onClick?: (event: React.MouseEvent<HTMLAnchorElement>) => void;
  active?: boolean;
}

export interface SidebarSection {
  id?: string;
  title?: string;
  icon?: React.ReactNode;
  items: SidebarItem[];
}

export interface SidebarProps {
  sections: SidebarSection[];
  header?: React.ReactNode;
  toolbar?: React.ReactNode;
  footer?: React.ReactNode;
  collapsed?: boolean;
  density?: "comfortable" | "compact";
  showSectionTitles?: boolean;
  collapsedSectionIds?: string[];
  onSectionToggle?: (sectionId: string) => void;
  onToggleCollapsed?: () => void;
  collapseLabel?: string;
  expandLabel?: string;
  expandSectionLabel?: string;
  collapseSectionLabel?: string;
  ariaLabel?: string;
  emptyState?: React.ReactNode;
}

export const Sidebar: React.FC<SidebarProps> = ({
  sections,
  header,
  toolbar,
  footer,
  collapsed = false,
  density = "comfortable",
  showSectionTitles = true,
  collapsedSectionIds = [],
  onSectionToggle,
  onToggleCollapsed,
  collapseLabel = "Collapse sidebar",
  expandLabel = "Expand sidebar",
  expandSectionLabel = "Expand section",
  collapseSectionLabel = "Collapse section",
  ariaLabel = "Main navigation",
  emptyState,
}) => {
  return (
    <aside
      className={`dms-sidebar dms-sidebar--${density} ${collapsed ? "dms-sidebar--collapsed" : ""}`}
    >
      <div className="dms-sidebar__header">
        <div className="dms-sidebar__header-content">{header}</div>
        {onToggleCollapsed && (
          <button
            type="button"
            className="dms-sidebar__collapse-toggle"
            onClick={onToggleCollapsed}
            aria-label={collapsed ? expandLabel : collapseLabel}
            title={collapsed ? expandLabel : collapseLabel}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              {collapsed ? (
                <>
                  <path d="M9 18l6-6-6-6" />
                  <path d="M4 4v16" />
                </>
              ) : (
                <>
                  <path d="M15 18l-6-6 6-6" />
                  <path d="M20 4v16" />
                </>
              )}
            </svg>
          </button>
        )}
      </div>
      {toolbar && <div className="dms-sidebar__toolbar">{toolbar}</div>}
      <nav className="dms-sidebar__nav" aria-label={ariaLabel}>
        {sections.length === 0 && emptyState && (
          <div className="dms-sidebar__empty">{emptyState}</div>
        )}
        {sections.map((section, idx) => {
          const sectionId = section.id || `sidebar-section-${idx}`;
          const sectionCollapsed = collapsedSectionIds.includes(sectionId);
          const sectionOpen =
            collapsed || !showSectionTitles || !sectionCollapsed;
          const contentId = `dms-sidebar-section-${sectionId.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
          const active = section.items.some((item) => item.active);
          return (
            <section
              key={sectionId}
              className={`dms-sidebar__section ${active ? "dms-sidebar__section--active" : ""}`}
            >
              {section.title && showSectionTitles && (
                <button
                  type="button"
                  className="dms-sidebar__section-toggle"
                  onClick={() => {
                    if (collapsed) onToggleCollapsed?.();
                    if (sectionCollapsed) onSectionToggle?.(sectionId);
                    else if (!collapsed) onSectionToggle?.(sectionId);
                  }}
                  aria-expanded={sectionOpen}
                  aria-controls={contentId}
                  title={
                    collapsed
                      ? section.title
                      : sectionCollapsed
                        ? expandSectionLabel
                        : collapseSectionLabel
                  }
                >
                  <span className="dms-sidebar__section-heading">
                    {section.icon && (
                      <span className="dms-sidebar__section-icon">
                        {section.icon}
                      </span>
                    )}
                    <span className="dms-sidebar__section-title">
                      {section.title}
                    </span>
                  </span>
                  <svg
                    className="dms-sidebar__section-chevron"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    aria-hidden="true"
                  >
                    <path d="M6 9l6 6 6-6" />
                  </svg>
                </button>
              )}
              <div
                id={contentId}
                className={`dms-sidebar__section-content ${sectionOpen ? "" : "dms-sidebar__section-content--collapsed"}`}
                aria-hidden={!sectionOpen}
                hidden={!sectionOpen}
              >
                <ul className="dms-sidebar__list">
                  {section.items.map((item) => (
                    <li key={item.id}>
                      <a
                        href={item.href || "#"}
                        onClick={item.onClick}
                        className={`dms-sidebar__item ${item.active ? "dms-sidebar__item--active" : ""}`}
                        aria-current={item.active ? "page" : undefined}
                        tabIndex={sectionOpen ? undefined : -1}
                        title={collapsed ? item.label : undefined}
                      >
                        {item.icon && (
                          <span className="dms-sidebar__icon">{item.icon}</span>
                        )}
                        <span className="dms-sidebar__label">{item.label}</span>
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            </section>
          );
        })}
      </nav>
      {footer && <div className="dms-sidebar__footer">{footer}</div>}
    </aside>
  );
};
