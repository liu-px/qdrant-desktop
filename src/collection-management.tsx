import { useEffect, useMemo, useRef, useState } from "react";
import { Database, Plus, RefreshCw, Trash2 } from "lucide-react";
import * as db from "./database";
import { ErrorNotice, type WorkspaceProps } from "./desktop";
import { OperationView } from "./operations";
import { useSwitchRead } from "./workspace-switch";
import { useMutationConfirmation } from "./mutation-confirmation";
import { collectionStatusLabel } from "./collection-overview";
import { collectionVectors } from "./query-vectors";
import { ExamplesWorkspace } from "./examples-workspace";

/** 列表行中的集合元数据，与单集合详情共用服务器字段。 */
interface CollectionRow {
  /** 集合名称。 */ name: string;
  /** 集合状态。 */ status?: string;
  /** Point 估计数量。 */ points_count?: unknown;
  /** 向量配置。 */ config?: { params?: unknown };
  /** 单个集合读取失败也保留其行。 */ error?: db.DatabaseError;
}
/** 最多四个并发请求，集合目录和某一行失败各自呈现。 */
async function readCatalog(profile: string, names: string[]) {
  const rows: CollectionRow[] = [];
  let cursor = 0;
  async function reader() {
    while (cursor < names.length) {
      const name = names[cursor++]!;
      try { rows.push({ ...db.result<CollectionRow>(await db.request(profile, "GET", db.collectionPath(name))), name }); }
      catch (e) { rows.push({ name, error: db.databaseError(e) }); }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, names.length) }, reader));
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/** 集合目录按页展示，删除结果区固定高度，刷新保留已有行。 */
function CollectionsTable({ profile, collection, t, collections, refresh, open, create }: WorkspaceProps & {
  /** 当前连接最新的集合目录。 */ collections: string[];
  /** 重新读取侧栏目录。 */ refresh: (created?: string) => Promise<void>;
  /** 打开所选集合的数据浏览。 */ open: (name: string) => void;
  /** 切换至创建表单。 */ create: () => void;
}) {
  const { initial, skipFirstRead } = useSwitchRead("collections-catalog", () => readCatalog(profile.id, collections));
  const [rows, setRows] = useState<CollectionRow[]>(initial?.data ?? []);
  const [revision, setRevision] = useState(0), [busy, setBusy] = useState(!initial), [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<db.DatabaseError | null>(initial?.error ?? null);
  const [filter, setFilter] = useState(""), [sort, setSort] = useState("name"), [page, setPage] = useState(0);
  const [selected, setSelected] = useState(new Set<string>()), [results, setResults] = useState<{ name: string; error?: string }[]>([]);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const { confirmation, confirmMutation } = useMutationConfirmation(t, profile.id);
  // 目录变化时移除已经不存在的选择，避免部分失败后留下不可见的选中项。
  useEffect(() => {
    setSelected((current) => new Set([...current].filter((name) => collections.includes(name))));
  }, [JSON.stringify(collections)]);
  useEffect(() => {
    if (skipFirstRead.current) { skipFirstRead.current = false; return; }
    let active = true; setBusy(true);
    readCatalog(profile.id, collections).then((list) => { if (active) { setRows(list); setError(null); } })
      .catch((e) => { if (active) setError(db.databaseError(e)); }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [profile.id, JSON.stringify(collections), revision]);
  const filtered = useMemo(() => rows.filter((r) => r.name.toLowerCase().includes(filter.toLowerCase())).sort((a, b) =>
    sort === "points" ? Number(b.points_count ?? -1) - Number(a.points_count ?? -1) || a.name.localeCompare(b.name) : a.name.localeCompare(b.name)), [rows, filter, sort]);
  const pages = Math.max(1, Math.ceil(filtered.length / 20)), current = Math.min(page, pages - 1), visible = filtered.slice(current * 20, current * 20 + 20);
  /** 一次确认列出全部目标，逐项报告结果，不把部分成功当作全部成功。 */
  async function remove() {
    const names = [...selected].filter((n) => collections.includes(n));
    if (!names.length || deleting || profile.readOnly) return;
    setDeleting(true); setResults([]);
    try {
      if (!await confirmMutation({ action: t("deleteSelected"), details: { name: profile.name, target: names.join(", ") }, consequence: "deleteCollectionEffect", body: db.pretty({ collections: names }) })) return;
      const report: { name: string; error?: string }[] = [];
      for (const name of names) {
        if (!alive.current) break;
        try { await db.request(profile.id, "DELETE", db.collectionPath(name)); report.push({ name }); }
        catch (e) { report.push({ name, error: db.databaseError(e).detail }); }
        if (alive.current) setResults([...report]);
      }
      if (!alive.current) return;
      setSelected(new Set(report.filter((r) => r.error).map((r) => r.name)));
      await refresh(); setRevision((n) => n + 1);
    } finally { if (alive.current) setDeleting(false); }
  }
  return <div className="catalog-page">
    <div className="field-actions">
      <label className="grow">{t("collectionSearch")}<input value={filter} onChange={(e) => { setFilter(e.target.value); setPage(0); }} /></label>
      <label>{t("sortBy")}<select value={sort} onChange={(e) => setSort(e.target.value)}><option value="name">{t("collectionName")}</option><option value="points">{t("approxPoints")}</option></select></label>
      <button disabled={busy || deleting} onClick={async () => { await refresh(); setRevision((n) => n + 1); }}><RefreshCw size={15} />{t("refresh")}</button>
      <button disabled={profile.readOnly || deleting} onClick={create}><Plus size={15} />{t("create")}</button>
      <button className="danger" disabled={profile.readOnly || !selected.size || busy || deleting} onClick={() => void remove()}><Trash2 size={15} />{t("deleteSelected")}</button>
    </div>
    <ErrorNotice error={error} t={t} />
    <div className="table-scroll catalog-table" role="region" aria-label={t("collectionsTable")} tabIndex={0} aria-busy={busy}>
      <table><thead><tr><th><input type="checkbox" aria-label={t("selectedCount", { count: visible.length })} disabled={profile.readOnly || deleting} checked={!!visible.length && visible.every((r) => selected.has(r.name))}
        onChange={(e) => setSelected((prev) => { const next = new Set(prev); for (const r of visible) e.target.checked ? next.add(r.name) : next.delete(r.name); return next; })} /></th>
        <th>{t("collectionName")}</th><th>{t("collectionState")}</th><th>{t("approxPoints")}</th><th>{t("vectorFields")}</th></tr></thead>
        <tbody>{visible.map((r) => <tr key={r.name} className={r.name === collection ? "selected-row" : ""}>
          <td><input type="checkbox" aria-label={r.name} disabled={profile.readOnly || deleting} checked={selected.has(r.name)} onChange={(e) => setSelected((prev) => { const next = new Set(prev); e.target.checked ? next.add(r.name) : next.delete(r.name); return next; })} /></td>
          <td><button className="cell-button" title={r.name} onClick={() => open(r.name)}><Database size={14} />{r.name}</button></td>
          <td title={r.error?.detail}>{r.error ? t(r.error.code) : r.status ? collectionStatusLabel(r.status, t) : "—"}</td>
          <td>{db.pointId(r.points_count) || "—"}</td><td>{r.config?.params ? collectionVectors(r.config.params).map((v) => (v.name || t("defaultVector")) + " · " + (v.size ?? t("sparseVector"))).join(" / ") : "—"}</td>
        </tr>)}
        {!visible.length && <tr><td colSpan={5} className="table-empty">{t(busy ? "loading" : "noCollections")}</td></tr>}</tbody></table>
    </div>
    <nav className="pagination"><span>{t("totalCollections", { count: filtered.length })} · {t("selectedCount", { count: selected.size })}</span><span className="spacer" />
      <button disabled={!current || deleting} onClick={() => setPage(current - 1)}>{t("previous")}</button><span>{current + 1} / {pages}</span>
      <button disabled={current + 1 >= pages || deleting} onClick={() => setPage(current + 1)}>{t("next")}</button></nav>
    <div className="catalog-report" aria-live="polite">{results.length > 0 && <details open><summary>{t("deletionResults")} · {results.length}</summary>
      {results.map((r) => <p key={r.name} className={r.error ? "error-text" : "muted"}>{r.name} · {r.error ?? t("successLabel")}</p>)}</details>}</div>{confirmation}
  </div>;
}

/** 集合列表、创建、其他操作与示例共用原有数据管理入口。 */
export function CollectionManagement(props: WorkspaceProps & {
  /** 最新集合目录。 */ collections: string[];
  /** 目录读取中。 */ listing: boolean;
  /** 重新读取目录。 */ refresh: (created?: string) => Promise<void>;
  /** 选定集合并打开数据浏览。 */ open: (name: string) => void;
}) {
  const [tab, setTab] = useState("collectionsTable");
  return <section className="management-page">
    <nav className="tabs" aria-label={props.t("manage")}>{(["collectionsTable", "createForm", "advancedOperations", "examples"] as const).map((v) =>
      <button key={v} aria-current={tab === v} disabled={v === "createForm" && props.profile.readOnly} onClick={() => setTab(v)}>{props.t(v)}</button>)}</nav>
    {tab === "collectionsTable" ? <CollectionsTable key={props.profile.id} {...props} create={() => setTab("createForm")} /> :
      tab === "examples" ? <ExamplesWorkspace key={props.profile.id} {...props} /> :
      <OperationView key={tab} {...props} area="manage" initialCreate={tab === "createForm"} />}
  </section>;
}
