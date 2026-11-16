import { describe, expect, it } from "vitest";
import {
  DEFAULT_NAVIGATION_SETTINGS,
  NavigationSettingsSchema,
  SettingsUpdateSchema,
} from "./settings";

describe("navigation settings schema", () => {
  it("provides a complete safe default configuration", () => {
    expect(NavigationSettingsSchema.parse({})).toEqual(
      DEFAULT_NAVIGATION_SETTINGS,
    );
  });

  it("accepts the navigation category through the settings contract", () => {
    expect(
      SettingsUpdateSchema.parse({ category: "navigation", data: {} }).category,
    ).toBe("navigation");
  });

  it("rejects oversized navigation identifiers", () => {
    const result = NavigationSettingsSchema.safeParse({
      hiddenItemIds: ["x".repeat(121)],
    });
    expect(result.success).toBe(false);
  });
});
