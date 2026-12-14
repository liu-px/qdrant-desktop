import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Desktop, ErrorNotice } from "./desktop";
import { flushPreferences, initializePreferences } from "./client-storage";
import { databaseError, type DatabaseError } from "./database";
import { initialLanguage, translator } from "./i18n";
import { WindowControls } from "./window-controls";
import "./styles.css";
import "./motion.css";

/** 先恢复偏好再渲染工作区，避免默认值覆盖历史。磁盘不可用时保留修改并提供重试。 */
function App() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<DatabaseError | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    const changed = (event: Event) => {
      const reason = (event as CustomEvent).detail;
      setError(reason ? databaseError(reason) : null);
    };
    window.addEventListener("client-storage-error", changed);
    initializePreferences().then(() => { if (active) { setError(null); setReady(true); } })
      .catch(reason => { if (active) setError(databaseError(reason)); });
    return () => { active = false; window.removeEventListener("client-storage-error", changed); };
  }, [attempt]);
  function retry() {
    if (ready) void flushPreferences().catch(reason => setError(databaseError(reason)));
    else setAttempt(value => value + 1);
  }
  const t = translator(initialLanguage());
  return <>{ready ? <Desktop /> : <div className="window-strip"><div className="window-drag" data-tauri-drag-region /><WindowControls t={t} /></div>}{error && <section className={ready ? "storage-feedback notice error" : "empty"}>
    <h2>{t(ready ? "storageWriteFailure" : "storageReadFailure")}</h2>
    <ErrorNotice error={error} t={t} /><button onClick={retry}>{t("retry")}</button>
  </section>}</>;
}

createRoot(document.getElementById("root")!).render(<App />);
