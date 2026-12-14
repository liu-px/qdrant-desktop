import { preferences } from "./client-storage.ts";
import { useEffect, useState } from "react";

/** 原始请求历史，不保存响应或连接凭据。 */
export interface ApiHistoryEntry {
  /** HTTP 方法。 */ method: string;
  /** 执行时的真实路径。 */ path: string;
  /** 原始 JSON 正文。 */ body: string;
  /** ISO 时间，显示时再按语言格式化。 */ at: string;
  /** HTTP 状态，0 表示请求失败。 */ status: number;
}
/** 各连接独立保留最近 30 次请求，容忍损坏和旧格式本地存储。 */
export function readApiHistory(profile: string): ApiHistoryEntry[] {
  try {
    const value: unknown = JSON.parse(preferences.getItem("qdrant.api.history.v1." + profile) ?? "[]");
    return Array.isArray(value) ? value.filter((v) => v && typeof v.method === "string" && typeof v.path === "string" && typeof v.body === "string" && typeof v.at === "string" && typeof v.status === "number").slice(0, 30) : [];
  } catch { return []; }
}

/** 表单与文档共用持久历史；存储失败保留本次内存数据，并显式提示。 */
export function useApiHistory(profile: string) {
  const [data, setData] = useState({ profile, rows: readApiHistory(profile) });
  const [storageFailed, setStorageFailed] = useState(false);
  const rows = data.profile === profile ? data.rows : readApiHistory(profile);
  useEffect(() => {
    const reload = () => setData({ profile, rows: readApiHistory(profile) });
    reload(); window.addEventListener("qdrant-api-history", reload); window.addEventListener("storage", reload);
    return () => { window.removeEventListener("qdrant-api-history", reload); window.removeEventListener("storage", reload); };
  }, [profile]);
  function update(next: ApiHistoryEntry[] | ((items: ApiHistoryEntry[]) => ApiHistoryEntry[])) {
    const value = (typeof next === "function" ? next(storageFailed ? rows : readApiHistory(profile)) : next).slice(0, 30);
    setData({ profile, rows: value });
    try { preferences.setItem("qdrant.api.history.v1." + profile, JSON.stringify(value)); setStorageFailed(false); window.dispatchEvent(new Event("qdrant-api-history")); }
    catch { setStorageFailed(true); }
  }
  return { history: rows, setHistory: update, storageFailed };
}
