import { preferences } from "./client-storage.ts";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** 高对比度使用深色窗口和独立色板，跟随系统时由窗口与页面响应系统设置。 */
export type ThemePreference = "system" | "light" | "dark" | "contrast";

/** 本地保存的主题偏好键。 */
const storageKey = "qdrant.theme";

/** 读取上次选择。没有可识别的值时使用系统外观。 */
export function initialTheme(): ThemePreference {
  const value = preferences.getItem(storageKey);
  return value === "light" || value === "dark" || value === "contrast" ? value : "system";
}

/** 两种 Monaco 编辑器共用窗口外观；系统设置变更时由编辑器的媒体监听器重读。 */
export function editorTheme() {
  const theme = document.documentElement.dataset.theme;
  if (theme === "contrast") return "hc-black";
  if (theme === "light" || theme === "dark") return theme === "dark" ? "vs-dark" : "vs";
  return matchMedia("(prefers-color-scheme: dark)").matches ? "vs-dark" : "vs";
}

/** 应用页面色板并保存偏好。设置在绘制之前生效。 */
export function applyTheme(theme: ThemePreference) {
  document.documentElement.dataset.theme = theme;
  preferences.setItem(storageKey, theme);
}

/** 更新桌面窗口主题，包括 Windows 标题栏。浏览器开发预览只切换页面色板。 */
export async function syncWindowTheme(theme: ThemePreference) {
  if (!isTauri()) return;
  try {
    await getCurrentWindow().setTheme(theme === "system" ? null : theme === "contrast" ? "dark" : theme);
  } catch (error) {
    console.warn("Unable to apply the native window theme", error);
  }
}
