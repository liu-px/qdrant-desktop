import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { ArrowLeft, Contrast, Folder, Languages, Monitor, Moon, Sun } from "lucide-react";
import { changeDataLocation, dataLocation, type StorageLocation } from "./client-storage";
import { databaseError } from "./database";
import { HelpTip } from "./help-tip";
import type { Language, Translate } from "./i18n";
import type { ThemePreference } from "./theme";

/** 偏好设置页使用桌面根组件的当前值，改动直接更新已打开的工作区。 */
interface SettingsProps {
  /** 正在使用的界面语言。 */
  language: Language;
  /** 用户选择的外观，system 表示跟随系统。 */
  theme: ThemePreference;
  /** 当前语言的翻译函数。 */
  t: Translate;
  /** 选择新语言时立即更新界面并保存。 */
  onLanguageChange: (language: Language) => void;
  /** 选择新主题时立即更新窗口并保存。 */
  onThemeChange: (theme: ThemePreference) => void;
  /** 返回进入设置前打开的工作区。 */
  onBack: () => void;
}

/** 外观选项的显示顺序与图标。 */
const themes = [
  { value: "system", label: "themeSystem", Icon: Monitor },
  { value: "light", label: "themeLight", Icon: Sun },
  { value: "dark", label: "themeDark", Icon: Moon },
  { value: "contrast", label: "themeContrast", Icon: Contrast },
] as const;

/** 显示原生客户端目录，选定新位置后迁移数据，取消选择时保留原显示。 */
function StorageSettings({ t }: { /** 当前界面语言。 */ t: Translate }) {
  const [location, setLocation] = useState<StorageLocation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const pending = useRef(false);
  useEffect(() => {
    let active = true;
    let sequence = 0;
    function refresh() {
      if (pending.current) return;
      const request = ++sequence;
      dataLocation().then(value => {
        if (active && request === sequence && !pending.current) { setLocation(value); setError(""); }
      }).catch(reason => {
        if (active && request === sequence && !pending.current) setError(databaseError(reason).detail);
      });
    }
    refresh();
    window.addEventListener("focus", refresh);
    return () => { active = false; window.removeEventListener("focus", refresh); };
  }, [revision]);
  /** reset 选择默认目录，其他情况打开系统选择器；原生端完成迁移后更新显示。 */
  async function change(reset: boolean) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const next = await changeDataLocation(reset);
      if (next) setLocation(next);
    } catch (reason) { setError(databaseError(reason).detail); }
    finally { pending.current = false; setBusy(false); }
  }
  return <section className="settings-section settings-storage" aria-labelledby="data-directory-title">
    <div className="storage-location">
      <h2 className="field-title" id="data-directory-title"><Folder size={17} aria-hidden="true" />{t("dataDirectory")}
        <HelpTip title={t("dataDirectory")} t={t}>{t("dataDirectoryHelp")}</HelpTip>
      </h2>
      <p className="mono" aria-live="polite">{location?.directory ?? (error ? "—" : t("loading"))}</p>
    </div>
    <div className="action-row">
      {location && location.directory !== location.defaultDirectory && <button disabled={busy} onClick={() => void change(true)}>{t("defaultDirectory")}</button>}
      {!location && error ? <button onClick={() => setRevision(value => value + 1)}>{t("retry")}</button>
        : <button disabled={busy || !location} aria-busy={busy} onClick={() => void change(false)}>{t("chooseDirectory")}</button>}
    </div>
    {error && <p className="notice error" role="alert">{error.startsWith("destination_exists:") ? t("directoryConflict") : error}</p>}
    {location?.retainedSource && <p role="status">{t("oldDataRetained", { path: location.retainedSource })}</p>}
  </section>;
}

/** 主题、语言与原生客户端数据目录的设置页。 */
export function SettingsView({ language, theme, t, onLanguageChange, onThemeChange, onBack }: SettingsProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus(); }, []);

  return (
    <main className="workspace settings-workspace" id="app-settings" aria-labelledby="settings-title"
      onKeyDown={(event) => {
        // 展开的语言菜单先处理 Escape，下一次按键才返回工作区。
        if (event.key === "Escape" && !event.defaultPrevented && !event.currentTarget.querySelector("select:open")) onBack();
      }}>
      <header className="settings-header">
        <div className="settings-width">
          <button className="settings-back" type="button" onClick={onBack}><ArrowLeft size={16} aria-hidden="true" />{t("settingsBack")}</button>
          <h1 ref={heading} id="settings-title" tabIndex={-1}>{t("settings")}</h1>
        </div>
      </header>
      <div className="settings-width settings-body">
        <fieldset className="settings-section">
          <legend>{t("appearance")}</legend>
          <div className="theme-options">
            {themes.map(({ value, label, Icon }) => (
              <label className="theme-option" key={value}>
                <span className="theme-preview" data-theme={value === "system" ? undefined : value} aria-hidden="true">
                  <span className="theme-preview-window">
                    <span className="theme-preview-toolbar"><i /><i /><i /></span>
                    <span className="theme-preview-sidebar"><i /><i /><i /></span>
                    <span className="theme-preview-content"><i /><i /><i /></span>
                  </span>
                </span>
                <span className="theme-option-label">
                  <Icon size={16} aria-hidden="true" />
                  <span>{t(label)}</span>
                  <input type="radio" name="appearance" value={value} checked={theme === value}
                    onChange={() => onThemeChange(value)} />
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <section className="settings-section settings-language" aria-labelledby="settings-language-title">
          <div className="settings-language-copy">
            <Languages size={18} aria-hidden="true" />
            <div>
              <h2 id="settings-language-title"><label htmlFor="settings-language">{t("language")}</label></h2>
            </div>
          </div>
          <select id="settings-language" value={language}
            onChange={(event) => onLanguageChange(event.target.value === "zh-CN" ? "zh-CN" : "en")}>
            <option value="en" lang="en">English</option>
            <option value="zh-CN" lang="zh-CN">简体中文</option>
          </select>
        </section>
        {isTauri() && <StorageSettings t={t} />}
      </div>
    </main>
  );
}
