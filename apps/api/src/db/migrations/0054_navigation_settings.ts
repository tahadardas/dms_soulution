import type { Database } from "better-sqlite3";
import type { Migration } from "../migrate";

const DEFAULT_NAVIGATION_SETTINGS = JSON.stringify({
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
});

export const migration: Migration = {
  version: "0054",
  name: "navigation_settings",
  up(db: Database): void {
    const existingSettings = db
      .prepare("SELECT COUNT(*) AS count FROM settings")
      .get() as { count: number };

    // The seed step owns the complete settings bundle for a brand-new install.
    // Adding one row before seeding would make its legacy guard skip every
    // other category. Existing restaurants still receive this additive row.
    if (existingSettings.count === 0) return;

    db.prepare(
      `
            INSERT OR IGNORE INTO settings (key, value, version, updated_at)
            VALUES ('navigation', ?, 1, CURRENT_TIMESTAMP)
        `,
    ).run(DEFAULT_NAVIGATION_SETTINGS);
  },
};

export default migration;
