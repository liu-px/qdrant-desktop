import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Minus, Square, X, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import type { Translate } from "./i18n";

/** 窗口按钮只在桌面版本出现。浏览器预览仍可正常使用业务页面。 */
export function WindowControls({ t }: { /** 窗口操作使用当前界面语言。 */ t: Translate }) {
  const native = isTauri();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!native) return;
    const appWindow = getCurrentWindow();
    let frame = 0;
    let disposed = false;

    /** 合并同一帧的尺寸变化，再读取操作系统的实际最大化状态。 */
    function syncMaximized() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        void appWindow.isMaximized().then((value) => {
          if (!disposed) setMaximized(value);
        }).catch(console.warn);
      });
    }

    syncMaximized();
    window.addEventListener("resize", syncMaximized);
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", syncMaximized);
    };
  }, [native]);

  if (!native) return null;

  /** 直接交给窗口管理器处理，页面本身无需模拟这些状态。 */
  async function control(action: "minimize" | "toggleMaximize" | "close") {
    try {
      const appWindow = getCurrentWindow();
      await appWindow[action]();
      if (action === "toggleMaximize") setMaximized(await appWindow.isMaximized());
    } catch (error) {
      console.warn("Unable to apply the window action", error);
    }
  }

  const resizeLabel = t(maximized ? "restoreWindow" : "maximizeWindow");
  return <div className="window-controls" role="group" aria-label={t("windowControls")}>
    <button type="button" aria-label={t("minimizeWindow")} title={t("minimizeWindow")} onClick={() => void control("minimize")}><Minus size={16} aria-hidden="true" /></button>
    <button type="button" aria-label={resizeLabel} title={resizeLabel} onClick={() => void control("toggleMaximize")}>
      {maximized ? <Copy size={13} aria-hidden="true" /> : <Square size={13} aria-hidden="true" />}
    </button>
    <button type="button" className="window-close" aria-label={t("closeWindow")} title={t("closeWindow")} onClick={() => void control("close")}><X size={17} aria-hidden="true" /></button>
  </div>;
}
