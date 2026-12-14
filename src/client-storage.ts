import { invoke, isTauri } from "@tauri-apps/api/core";

/** 设置页目录响应，路径均由原生端解析。 */
export interface StorageLocation {
  /** 当前生效的客户端数据目录。 */ directory: string;
  /** 用户的系统默认目录。 */ defaultDirectory: string;
  /** 迁移成功但仍有旧文件时，提示用户检查此目录。 */ retainedSource: string | null;
}

const journal = "qdt.pending.";
const lock = "qdrant.client-preferences";
/** 原生文件的内存视图。浏览器预览沿用浏览器存储。 */
let values: Map<string, string> | undefined;
/** 本窗口各键最后一条日志的 ID，用于合并连续编辑同一个文档。 */
const latest = new Map<string, string>();
/** 已显示的修改时间，避免其他窗口延迟到达的事件覆盖本窗口的新值。 */
const observed = new Map<string, number>();

/** 一笔尚未收到磁盘确认的修改。独立 ID 允许多个窗口安全清理自己的记录。 */
interface Edit {
  /** 应用偏好键。 */ key: string;
  /** 新值，null 表示删除。 */ value: string | null;
  /** 本次编辑时间，用于恢复不同键或窗口的修改顺序。 */ time: number;
}

/** 枚举指定前缀的 WebView 键值，仅用于旧版迁移和重试尚未确认的写入。 */
function entries(prefix: string): [string, string][] {
  const result: [string, string][] = [];
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(prefix)) continue;
    const value = localStorage.getItem(key);
    if (value !== null) result.push([key, value]);
  }
  return result;
}

/** 提交尚未落盘的键。成功后清理对应日志，期间发生的新编辑留给下一批。 */
async function drain(recovered?: Map<string, string>): Promise<void> {
  for (;;) {
    const pending = entries(journal).map(([id, raw]) => ({ id, edit: JSON.parse(raw) as Edit }))
      .sort((a, b) => a.edit.time - b.edit.time);
    if (!pending.length) return;
    const changes = Object.fromEntries(pending.map(({ edit }) => [edit.key, edit.value]));
    await invoke("update_client_preferences", { changes });
    for (const { id, edit } of pending) {
      if (recovered) apply(recovered, edit.key, edit.value);
      localStorage.removeItem(id);
      if (latest.get(edit.key) === id) latest.delete(edit.key);
    }
  }
}

/** 将待写偏好刷到当前目录。跨窗口串行提交；失败时保留日志供重试或重启恢复。 */
export function flushPreferences(): Promise<void> {
  if (!values) return Promise.resolve();
  return navigator.locks.request(lock, () => drain()).then(() => {
    window.dispatchEvent(new CustomEvent("client-storage-error", { detail: null }));
  });
}

/** 更新一个键的内存视图，null 表示删除。 */
function apply(map: Map<string, string>, key: string, value: string | null) {
  if (value === null) map.delete(key);
  else map.set(key, value);
}

/** 同步其他 WebView 的修改，同时通知订阅模板库的组件刷新。 */
function fromOtherWindow(event: StorageEvent) {
  if (!values || !event.key?.startsWith(journal) || event.newValue === null) return;
  const { key, value, time } = JSON.parse(event.newValue) as Edit;
  if (time < (observed.get(key) ?? 0)) return;
  observed.set(key, time);
  apply(values, key, value);
  window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
}

/** 首次启动导入旧版 qdrant.* 数据，再使用磁盘偏好及未完成的写入恢复界面。 */
export async function initializePreferences(): Promise<void> {
  if (!isTauri() || values) return;
  await navigator.locks.request(lock, async () => {
    const legacy = entries("qdrant.");
    const saved = await invoke<Record<string, string>>("load_client_preferences", { legacy: Object.fromEntries(legacy) });
    const recovered = new Map(Object.entries(saved));
    await drain(recovered);
    for (const [key, raw] of legacy) {
      if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
    }
    values = recovered;
    window.addEventListener("storage", fromOtherWindow);
  });
}

/** 同步记录一次编辑，原生端确认后移除 WebView 中暂存的修改。 */
function write(key: string, value: string | null) {
  if (!values) {
    if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value);
    return;
  }
  if ((values.get(key) ?? null) === value) return;
  const id = journal + crypto.randomUUID();
  const previous = latest.get(key);
  const time = performance.timeOrigin + performance.now();
  localStorage.setItem(id, JSON.stringify({ key, value, time } satisfies Edit));
  if (previous) localStorage.removeItem(previous);
  observed.set(key, time);
  latest.set(key, id);
  apply(values, key, value);
  void flushPreferences().catch((error: unknown) => {
    window.dispatchEvent(new CustomEvent("client-storage-error", { detail: error }));
  });
}

/** 供同步渲染使用的偏好接口，沿用旧键名和字符串格式。 */
export const preferences = {
  /** 获取指定键，缺失时返回 null。 */
  getItem(key: string): string | null { return values ? values.get(key) ?? null : localStorage.getItem(key); },
  /** 保存键值，写入暂存失败时同步抛错。 */
  setItem(key: string, value: string): void { write(key, value); },
  /** 移除指定键，操作会随下一次磁盘提交持久化。 */
  removeItem(key: string): void { write(key, null); },
};

/** 获取当前和默认数据目录。无入参，文件系统错误由调用方展示。 */
export function dataLocation(): Promise<StorageLocation> { return invoke("client_data_location"); }

/** reset 指定恢复默认目录；否则打开目录选择器。返回实际位置，取消时返回 null。 */
export async function changeDataLocation(reset: boolean): Promise<StorageLocation | null> {
  await flushPreferences();
  return invoke("change_client_data_location", { reset });
}
