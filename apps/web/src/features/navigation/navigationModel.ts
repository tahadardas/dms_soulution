import type { NavigationSettings } from "@dms/shared";

export const GENERAL_NAVIGATION_SECTION_ID = "nav.sections.general";
export const PROTECTED_NAVIGATION_ITEM_IDS = new Set(["settings"]);

export interface NavigationRouteLike {
  id: string;
  navSectionKey?: string;
}

export const getNavigationSectionId = (route: NavigationRouteLike): string =>
  route.navSectionKey || GENERAL_NAVIGATION_SECTION_ID;

export const isProtectedNavigationItem = (itemId: string): boolean =>
  PROTECTED_NAVIGATION_ITEM_IDS.has(itemId);

export const isNavigationRouteVisible = (
  route: NavigationRouteLike,
  settings: NavigationSettings,
): boolean => {
  if (isProtectedNavigationItem(route.id)) return true;
  if (settings.hiddenItemIds.includes(route.id)) return false;
  return !settings.hiddenSectionIds.includes(getNavigationSectionId(route));
};

export const filterVisibleNavigationRoutes = <
  TRoute extends NavigationRouteLike,
>(
  routes: TRoute[],
  settings: NavigationSettings,
): TRoute[] =>
  routes.filter((route) => isNavigationRouteVisible(route, settings));

export const setIdVisibility = (
  hiddenIds: string[],
  id: string,
  visible: boolean,
): string[] => {
  if (visible) return hiddenIds.filter((hiddenId) => hiddenId !== id);
  return hiddenIds.includes(id) ? hiddenIds : [...hiddenIds, id];
};
