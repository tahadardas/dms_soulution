import { describe, expect, it } from "vitest";
import { DEFAULT_NAVIGATION_SETTINGS } from "@dms/shared";
import {
  filterVisibleNavigationRoutes,
  getNavigationSectionId,
  isNavigationRouteVisible,
  setIdVisibility,
} from "./navigationModel";

const settings = (
  overrides: Partial<typeof DEFAULT_NAVIGATION_SETTINGS> = {},
) => ({
  ...DEFAULT_NAVIGATION_SETTINGS,
  ...overrides,
});

describe("navigationModel", () => {
  it("hides a configured item without affecting its siblings", () => {
    const routes = [
      { id: "inventory", navSectionKey: "nav.sections.inventory" },
      { id: "suppliers", navSectionKey: "nav.sections.inventory" },
    ];

    expect(
      filterVisibleNavigationRoutes(
        routes,
        settings({ hiddenItemIds: ["suppliers"] }),
      ),
    ).toEqual([routes[0]]);
  });

  it("hides a section but preserves the protected settings entry", () => {
    const hiddenAdministration = settings({
      hiddenSectionIds: ["nav.sections.administration"],
    });

    expect(
      isNavigationRouteVisible(
        { id: "users", navSectionKey: "nav.sections.administration" },
        hiddenAdministration,
      ),
    ).toBe(false);
    expect(
      isNavigationRouteVisible(
        { id: "settings", navSectionKey: "nav.sections.administration" },
        hiddenAdministration,
      ),
    ).toBe(true);
  });

  it("uses a stable general section id when a route does not declare one", () => {
    expect(getNavigationSectionId({ id: "orphan" })).toBe(
      "nav.sections.general",
    );
  });

  it("updates hidden ids without creating duplicates", () => {
    expect(setIdVisibility(["reports"], "reports", false)).toEqual(["reports"]);
    expect(setIdVisibility(["reports"], "reports", true)).toEqual([]);
  });
});
