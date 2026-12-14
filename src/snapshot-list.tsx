import { useSwitchRead } from "./workspace-switch";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Download, RefreshCw, Trash2 } from "lucide-react";
import type { LosslessNumber } from "lossless-json";
import * as db from "./database";
import { ErrorNotice } from "./desktop";
import type { Translate } from "./i18n";
import { useMutationConfirmation } from "./mutation-confirmation";

/** 节点返回的集合快照描述。 */
export interface Snapshot {
  /** 服务端文件名。 */ name: string;
  /** 节点记录的创建时间。 */ creation_time?: string | null;
  /** 文件字节数，保留服务端整数精度。 */ size?: LosslessNumber | number | null;
}

/** 集合与文件名共同标识一个可下载或删除的快照。 */
interface CollectionSnapshot extends Snapshot {
  /** 返回此条记录的集合。 */ collection: string;
}

/** 用户完成系统保存对话框后，将指定集合的快照流式写入选定路径。取消时返回 null。 */
async function saveSnapshot(id: string, collection: string, name: string) {
  const path = await invoke<string | null>("pick_snapshot_file", { save: true, name });
  if (!path) return null;
  const { bytes } = await invoke<{ /** 实际写入文件的字节数。 */ bytes: number }>("download_snapshot", { id, collection, name, path });
  return { name, bytes };
}

/** 一次清单读取，包括成功结果和各集合独立的读取错误。 */
interface SnapshotList {
  /** 本次读取的集合，包含尚无快照的集合。 */ collections: string[];
  /** 按节点创建时间从新到旧排列的文件。 */ items: CollectionSnapshot[];
  /** 读取清单失败的集合及原因。 */ failures: Map<string, db.DatabaseError>;
  /** 无法读取连接的集合目录时的错误。 */ error: db.DatabaseError | null;
}

/** 分批读取目录。页面离开或目标改变时停止领取剩余集合。 */
async function readSnapshotList(id: string, active: () => boolean): Promise<SnapshotList> {
  const list: SnapshotList = { collections: [], items: [], failures: new Map(), error: null };
  try {
    list.collections = (await db.collections(id)).sort((a, b) => a.localeCompare(b));
    const remaining = list.collections.values();
    // 最多同时读取四个集合。切换连接或离开页面后，停止领取后续集合。
    async function readCollections() {
      while (active()) {
        const next = remaining.next();
        if (next.done) return;
        const name = next.value;
        try {
          const response = await db.request(id, "GET", db.collectionPath(name) + "/snapshots");
          for (const item of db.result<Snapshot[]>(response)) list.items.push({ ...item, collection: name });
        } catch (reason) { list.failures.set(name, db.databaseError(reason)); }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, list.collections.length) }, readCollections));
    list.items.sort((a, b) => (b.creation_time ?? "").localeCompare(a.creation_time ?? "")
      || a.collection.localeCompare(b.collection) || a.name.localeCompare(b.name));
  } catch (reason) { list.error = db.databaseError(reason); }
  return list;
}

/** 打开快照列表或手动刷新时读取当前连接各集合的快照。 */
function useSnapshotList(id: string) {
  const [revision, setRevision] = useState(0);
  const { initial, skipFirstRead } = useSwitchRead("snapshots", () => readSnapshotList(id, () => true));
  const [result, setResult] = useState(initial?.data ? { id, revision, list: initial.data } : null);
  useEffect(() => {
    if (skipFirstRead.current) { skipFirstRead.current = false; return; }
    let active = true;
    void readSnapshotList(id, () => active).then((list) => { if (active) setResult({ id, revision, list }); });
    return () => { active = false; };
  }, [id, revision]);
  const list = result?.id === id ? result.list : null;
  return { list, loading: !list || result?.revision !== revision, reload: () => setRevision((value) => value + 1) };
}

/** 快照列表使用的连接、集合与文件操作入口。 */
interface SnapshotListProps {
  /** 快照所在的连接及写入权限。 */ profile: db.Profile;
  /** 侧栏选中的集合。 */ collection: string;
  /** 当前有操作等待确认或执行。 */ busy: boolean;
  /** 在工作区内串行执行文件操作并将错误反馈给本表格。 */
  run: (task: () => Promise<void>, onError: (error: db.DatabaseError) => void) => Promise<void>;
  /** 界面翻译。 */ t: Translate;
}

/** 全部集合共用一份快照清单。单集合筛选随侧栏选择更新。 */
export function SnapshotListPanel(props: SnapshotListProps) {
  const catalog = useSnapshotList(props.profile.id);
  const scope = `${props.profile.id}:${props.collection}`;
  // null 表示跨集合查看，空字符串表示切换连接后仍在等待其首个集合。
  const [filter, setFilter] = useState<string | null>(null);
  useLayoutEffect(() => {
    setFilter((current) => current === null ? null : props.collection);
  }, [scope]);
  return <SnapshotRows key={scope} {...props} {...catalog} filter={filter ?? ""}
    setFilter={(name) => setFilter(name || null)} />;
}

/** 分页和操作结果只属于当前资源，切换后旧下载或删除的回包不会更新新表格。 */
function SnapshotRows({ profile, busy, run, t, list, loading, reload, filter, setFilter }:
  SnapshotListProps & ReturnType<typeof useSnapshotList> & {
    /** 空串表示所有集合。 */ filter: string;
    /** 保存用户选择的筛选范围。 */ setFilter: (name: string) => void;
  }) {
  const { confirmation, confirmMutation } = useMutationConfirmation(t);
  const [page, setPage] = useState(0);
  const [deleted, setDeleted] = useState<CollectionSnapshot | null>(null);
  const [saved, setSaved] = useState<Awaited<ReturnType<typeof saveSnapshot>>>(null);
  const [error, setError] = useState<db.DatabaseError | null>(null);
  const selected = list && !list.collections.includes(filter) ? "" : filter;
  const rows = useMemo(() => selected ? list?.items.filter((item) => item.collection === selected) ?? [] : list?.items ?? [], [list, selected]);
  const failures = [...(list?.failures ?? [])].filter(([name]) => !selected || name === selected);
  const pageSize = 20;
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pages - 1);

  // 每次成功操作各显示四秒。切换提示或离开列表时取消旧计时器。
  useEffect(() => {
    if (!deleted && !saved) return;
    const timer = window.setTimeout(() => {
      setDeleted(null);
      setSaved(null);
    }, 4_000);
    return () => window.clearTimeout(timer);
  }, [deleted, saved]);

  /** 确认弹窗与 DELETE 路径都使用被点击行的集合与文件名。 */
  function remove(item: CollectionSnapshot) {
    if (profile.readOnly) return;
    void run(async () => {
      if (!await confirmMutation({ action: t("deleteSnapshot"), details: { name: profile.name, target: item.collection, snapshotName: item.name },
        consequence: "deleteSnapshotEffect" })) return;
      setError(null); setDeleted(null); setSaved(null);
      await db.request(profile.id, "DELETE", db.collectionPath(item.collection) + "/snapshots/" + encodeURIComponent(item.name) + "?wait=true");
      setDeleted(item);
      // 若本次删掉最后一页的最后一项，就留在前一页。
      setPage(Math.min(current, Math.max(0, Math.ceil((rows.length - 1) / pageSize) - 1)));
      reload();
    }, setError);
  }

  /** 只读连接也可以将当前行的快照保存到本地。 */
  function download(item: CollectionSnapshot) {
    void run(async () => {
      setError(null); setDeleted(null); setSaved(null);
      setSaved(await saveSnapshot(profile.id, item.collection, item.name));
    }, setError);
  }

  return <article className="operation-card snapshot-list" aria-label={t("snapshotList")}>
    <div className="snapshot-body">
      <div className="snapshot-list-tools"><label>{t("snapshotFilter")}<select id="snapshot-filter" value={selected} disabled={!list || busy}
        onChange={(event) => { setFilter(event.target.value); setPage(0); setDeleted(null); setSaved(null); setError(null); }}>
        <option value="">{t("allSnapshotCollections")}</option>
        {(list?.collections ?? (selected ? [selected] : [])).map((name) => <option key={name}>{name}</option>)}
      </select></label>
      <button type="button" disabled={loading || busy} onClick={reload}><RefreshCw size={15} />{t("refreshSnapshots")}</button></div>
      <ErrorNotice error={error ?? list?.error ?? null} t={t} />
      {failures.length > 0 && <div className="notice error" role="alert"><strong>{t("snapshotListFailed")}</strong>
        {failures.map(([name, issue]) => <details key={name}><summary>{name}</summary><p>{t(issue.code)}</p><pre>{issue.detail}</pre></details>)}</div>}
      {deleted && <p className="notice success" role="status">{t("snapshotDeleted", { collection: deleted.collection, name: deleted.name })}</p>}
      {saved && <p className="notice success" role="status">{t("snapshotSaved", saved)}</p>}
      <div key={selected + "/" + current} className="table-scroll snapshot-list-scroll" role="region" tabIndex={0}
        aria-label={t("snapshots")} aria-busy={loading}>
        <table><thead><tr><th scope="col">{t("snapshotName")}</th><th scope="col">{t("snapshotOwner")}</th>
          <th scope="col">{t("snapshotSize")}</th><th scope="col">{t("operation")}</th></tr></thead>
          <tbody>{rows.slice(current * pageSize, (current + 1) * pageSize).map((item) =>
            <tr key={JSON.stringify([item.collection, item.name])}><td><span className="snapshot-row-name" title={item.name}>{item.name}</span>
              {item.creation_time && <time dateTime={item.creation_time}>{t("snapshotNodeTime", { time: item.creation_time.replace("T", " ") })}</time>}</td>
              <td><span className="snapshot-row-name" title={item.collection}>{item.collection}</span></td>
              <td>{item.size == null ? "—" : t("snapshotByteCount", { bytes: Number.isSafeInteger(Number(item.size)) ? Number(item.size) : String(item.size) })}</td>
              <td><div className="snapshot-row-actions">
                <button type="button" disabled={busy || loading} onClick={() => download(item)} title={t("download")}
                  aria-label={t("download") + " · " + item.collection + " · " + item.name}><Download size={14} /><span>{t("download")}</span></button>
                <button type="button" className="danger" disabled={busy || loading || profile.readOnly} onClick={() => remove(item)} title={t("deleteSnapshotFile")}
                  aria-label={t("deleteSnapshot") + " · " + item.collection + " · " + item.name}><Trash2 size={14} /><span>{t("deleteSnapshotFile")}</span></button>
              </div></td></tr>)}
            {!rows.length && <tr><td colSpan={4} className="table-empty" role="status">{t(loading ? "loading" : list?.error || failures.length
              ? "snapshotListFailed" : selected ? "noSnapshots" : "noCollectionSnapshots")}</td></tr>}
          </tbody></table></div>
      <nav className="pagination" data-empty={!rows.length || undefined} aria-label={t("snapshots")}>
        <span>{t("resultRange", { first: current * pageSize + 1, last: Math.min((current + 1) * pageSize, rows.length), total: rows.length })}</span>
        <div className="page-navigation"><button disabled={busy || !current} onClick={() => setPage(current - 1)}>{t("previous")}</button>
          <span aria-live="polite">{t("page", { number: current + 1 })} / {pages}</span>
          <button disabled={busy || current + 1 >= pages} onClick={() => setPage(current + 1)}>{t("next")}</button></div></nav>
    </div>{confirmation}
  </article>;
}
