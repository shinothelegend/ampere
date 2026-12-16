/** Light and dark themes. The choice lives on <html data-theme> and in localStorage. */
import { useSyncExternalStore } from "react";

export type Theme = "dark" | "light";
const KEY = "ampere-theme";
const EVENT = "ampere-theme";

export const currentTheme = (): Theme => (document.documentElement.dataset.theme === "light" ? "light" : "dark");

export function setTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "light" ? "#f4edff" : "#0e0220");
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // Private mode: the choice lasts for this page only.
  }
  window.dispatchEvent(new Event(EVENT));
}

export function onTheme(listener: () => void) {
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}

export function useTheme(): [Theme, (t: Theme) => void] {
  return [useSyncExternalStore(onTheme, currentTheme, () => "dark"), setTheme];
}
