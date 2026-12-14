import { VectorCell, VectorColumnHeading, VectorInspector, usePointVectors, type PointVectorSource } from "./point-vectors";
import { PointColumnResizer, usePointColumns, type PointColumn } from "./point-columns";
import { compactFilter } from "./filter-model";
import { FilterBuilder, appendFilter, matchCondition } from "./filter-builder";
import { PointDetails } from "./point-details";
export { PointDetails } from "./point-details";
import { useSwitchRead } from "./workspace-switch";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import * as db from "./database";
import { ErrorNotice, type WorkspaceProps } from "./desktop";
import type { Translate } from "./i18n";

/** 数据表格。查询与滚动浏览共用同一种详情入口。 */
export function PointTable({ points, selected, onSelect, scores, emptyMessage, t, vectorSource }: {
  /** 结果按服务端返回顺序呈现。 */ points: db.Point[];
  /** 当前详情对应的 ID。 */ selected?: string;
  /** 点击一行时打开该 Point。 */ onSelect: (point: db.Point) => void;
  /** 查询结果显示分数。 */ scores?: boolean;
  /** 向量列的只读目标，按点击或加载本页时才请求。 */ vectorSource?: PointVectorSource;
  /** 当前筛选条件无匹配时的提示。 */ emptyMessage?: string;
  /** 当前语言。 */ t: Translate;
}) {
  const vectors = usePointVectors(points, vectorSource);
  const [inspected, setInspected] = useState<db.Point | null>(null);
  const showVectors = !!vectorSource || points.some((point) => point.vector !== undefined);
  const columns: PointColumn[] = ["id", ...(scores ? ["score" as const] : []), "payload", ...(showVectors ? ["vector" as const] : [])];
  const layout = usePointColumns(columns);
  /** 列表只在用户点开某行时请求，查询结果自带向量则直接显示。 */
  function inspect(point: db.Point) {
    setInspected(point);
    void vectors.load([point]);
  }
  const active = inspected && points.includes(inspected) ? inspected : null;
  return <><table ref={layout.table} style={layout.style} className={showVectors ? "points-table has-vector-column" : "points-table"} data-scores={scores || undefined}>
    <colgroup>{columns.map((column, index) => <col key={column} style={layout.widths ? { width: layout.widths[index] } : undefined} />)}</colgroup>
    <thead><tr><th scope="col">{t("pointId")}<PointColumnResizer layout={layout} column="id" label={t("pointId")} t={t} /></th>
      {scores && <th scope="col" className="point-score-column">{t("score")}<PointColumnResizer layout={layout} column="score" label={t("score")} t={t} /></th>}
      <th scope="col">{t("payload")}<PointColumnResizer layout={layout} column="payload" label={t("payload")} t={t} /></th>
      {showVectors && <th scope="col" className="point-vector-column"><VectorColumnHeading t={t} vectors={vectors} /><PointColumnResizer layout={layout} column="vector" label={t("vector")} t={t} /></th>}</tr></thead>
    <tbody>
      {!points.length && <tr><td colSpan={2 + Number(!!scores) + Number(showVectors)} className="muted table-empty">{emptyMessage ?? t("noPoints")}</td></tr>}
      {points.map((point, index) => {
        const id = db.pointId(point.id);
        // 显示文本和悬停全文共用原始分数，不为适应列宽舍入查询结果。
        const score = String(point.score ?? "—");
        return <tr key={`${id}:${index}`} className={selected === id ? "selected-row" : ""}>
          <td><button className="cell-button mono" title={id} aria-pressed={selected === id} onClick={() => onSelect(point)}>{id}</button></td>
          {scores && <td className="point-score-cell"><span className="point-score-value mono" title={score}>{score}</span></td>}
          <td className="payload-cell" title={db.pretty(point.payload)}>{db.pretty(point.payload ?? {}).replace(/\s*\n\s*/g, " ")}</td>
          {showVectors && <td className="point-vector-cell"><VectorCell point={point} read={vectors.state(point)} open={inspect} t={t} /></td>}
        </tr>;
      })}
    </tbody>
  </table>
    {active && <VectorInspector key={db.pointId(active.id)} point={active} read={vectors.state(active)} source={vectorSource} t={t} close={() => setInspected(null)}
      load={() => void vectors.load([active])} />}
  </>;
}

/** 按服务端游标发起滚动浏览。过滤条件或页大小改变时，从第一页重新读取。 */
export function PointBrowser({ profile, collection, t, openGraph }: WorkspaceProps & {/** 打开当前点的近邻图。 */openGraph:(id:string)=>void}) {
  const { initial, skipFirstRead } = useSwitchRead("points-first-page", () => db.scroll(profile.id, collection, null, "", 50));
  const [points, setPoints] = useState<db.Point[]>(initial?.data?.points ?? []);
  const [selected, setSelected] = useState<db.Point | null>(null);
  const [filter, setFilter] = useState("");
  const [builder, setBuilder] = useState<"form" | "json" | null>(null);
  const knownFields = useRef(new Set((initial?.data?.points ?? []).flatMap((point) => Object.keys(point.payload ?? {}))));
  const [pointInput, setPointInput] = useState("");
  const [lookup, setLookup] = useState<{ /** 已提交的 Point ID。 */ id: string; /** 本次查找使用的 Payload 条件。 */ filter: string } | null>(null);
  const [cursors, setCursors] = useState<unknown[]>([null]);
  const [next, setNext] = useState<unknown>(initial?.data?.next_page_offset ?? null);
  const [error, setError] = useState<db.DatabaseError | null>(initial?.error ?? null);
  const [busy, setBusy] = useState(!initial);
  const viewport = useRef<HTMLDivElement>(null);
  const ticket = useRef(0);
  const browseTop = useRef(0);
  const nextTop = useRef<number | null>(0);
  const reread = useRef<(() => void) | null>(null);
  const [applied, setApplied] = useState({ filter: "", limit: 50 });

  // 恢复查找前的页内位置。普通翻页和新查找从表头开始。
  useLayoutEffect(() => { if (nextTop.current !== null) viewport.current?.scrollTo(0, nextTop.current); }, [points]);

  useEffect(() => {
    if (skipFirstRead.current) { skipFirstRead.current = false; reread.current = () => void load([null], applied, "", null); }
    else void load([null]);
    return () => { ++ticket.current; reread.current = null; };
  }, [profile.id, collection]);

  /** 浏览与精确查找共用结果列表。查找保留原分页游标，同一时间仅接收最后一次读取。 */
  async function load(chain: unknown[], criteria = applied, id = "", top: number | null = 0) {
    const current = ++ticket.current;
    setBusy(true);
    try {
      const exactId = id ? db.lookupId(id) : undefined;
      if (id && exactId === undefined) throw new SyntaxError(t("invalidPointId"));
      const page = await db.scroll(profile.id, collection, chain.at(-1), criteria.filter, criteria.limit, exactId);
      if (current !== ticket.current) return;
      // 同页刷新沿用用户当前的滚动和选中项，翻页或新查找才重置阅读位置。
      reread.current = () => void load(chain, criteria, id, null);
      setLookup(id ? { id, filter: criteria.filter } : null);
      setError(null);
      setApplied(criteria);
      nextTop.current = top;
      for (const point of page.points) for (const field of Object.keys(point.payload ?? {})) knownFields.current.add(field);
      setPoints(page.points);
      setSelected((previous) => top === null
        ? page.points.find((point) => previous && db.pointId(point.id) === db.pointId(previous.id)) ?? null
        : id ? page.points[0] ?? null : null);
      if (!id) {
        setNext(page.next_page_offset ?? null);
        setCursors(chain);
      } else if (criteria.filter !== applied.filter) {
        // 新过滤条件对应自己的游标序列，退出查找后从首屏浏览它。
        setCursors([null]);
        setNext(null);
        browseTop.current = 0;
      }
    } catch (reason) {
      if (current !== ticket.current) return;
      if (id && top !== null) {
        setLookup({ id, filter: criteria.filter });
        setPoints([]);
        setSelected(null);
      }
      setError(db.databaseError(reason));
    }
    finally { if (current === ticket.current) setBusy(false); }
  }

  /** 应用 Payload 草稿；精确查找期间继续使用已提交的 ID。 */
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submitFilter(filter);
  }

  /** 规范化当前草稿并整体应用，清空也会立即恢复当前 ID 或完整集合的结果。 */
  function submitFilter(value: string) {
    try {
      const next = compactFilter(value);
      setFilter(next);
      void load([null], { ...applied, filter: next }, lookup?.id);
    } catch (reason) { setError(db.databaseError(reason)); }
  }

  /** 保存浏览位置，用已应用的过滤条件在整个集合中查找。 */
  function find(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const id = pointInput.trim();
    if (!id) return;
    if (!lookup) browseTop.current = viewport.current?.scrollTop ?? 0;
    void load(cursors, applied, id);
  }

  /** 重新读取原游标页，使查找期间修改或删除的记录也能反映到浏览列表。 */
  function clearLookup() {
    setPointInput("");
    void load(cursors, applied, "", browseTop.current);
  }

  const invalidId = lookup && db.lookupId(lookup.id) === undefined;
  return <section className="panel point-browser">
    <div className="point-tools">
      <form className="action-row filter-row payload-filter-form" onSubmit={apply}>
        <label className="grow" htmlFor="points-filter">{t("filter")}<input id="points-filter" className="mono" value={filter} title={filter}
          onChange={(event) => setFilter(event.target.value)} placeholder='{"must":[]}' /></label>
        <div className="filter-actions">
          <button type="button" disabled={busy} onClick={() => setBuilder("form")}>{t("filterBuilder")}</button>
          <button type="button" disabled={busy} aria-label={t("editFilterJson")} onClick={() => setBuilder("json")}>{t("json")}</button>
          <button type="submit" disabled={busy}>{t("apply")}</button>
          <button type="button" disabled={busy || (!filter.trim() && !applied.filter.trim())} onClick={() => submitFilter("")}>{t("clearFilter")}</button>
        </div>
      </form>
      <form className="action-row filter-row" onSubmit={find}>
        <label className="grow">{t("pointLookup")}<input className="mono" value={pointInput} required onChange={(event) => {
          const value = event.target.value;
          if (lookup && !value.trim()) clearLookup(); else setPointInput(value);
        }} /></label>
        <button type="submit" disabled={busy}>{t("find")}</button>
      </form>
    </div>
    {builder && <FilterBuilder t={t} original={filter} initialView={builder} fields={[...knownFields.current].sort()}
      close={() => setBuilder(null)} apply={(value) => { setBuilder(null); submitFilter(value); }} />}
    {invalidId ? <p className="notice error" role="alert">{t("invalidPointId")}</p> : <ErrorNotice error={error} t={t} />}
    <div className="point-layout">
      <div className="point-results">
        <div ref={viewport} className="table-scroll point-viewport" role="region" aria-label={t("points")} aria-busy={busy} tabIndex={0}>
          {(!lookup || !error || points.length > 0) && <PointTable points={points} vectorSource={{ profileId: profile.id, collection }} selected={selected ? db.pointId(selected.id) : undefined}
            onSelect={setSelected} emptyMessage={busy ? t("loading") : lookup ? t("noMatchingPoint") : undefined} t={t} />}
        </div>
        <nav className="pagination" aria-label={t("pointPagination")}>
          <button className="icon-button" disabled={busy} aria-busy={busy} aria-label={t("refresh")} title={t("refresh")}
            onClick={() => void load(cursors, lookup ? { ...applied, filter: lookup.filter } : applied, lookup?.id, null)}><RefreshCw size={15} /></button>
          {lookup ? <>
            <span className="lookup-count" role="status" title={lookup.id}>{error ? t("lookupFailed") : t("lookupMatches", { id: lookup.id, count: points.length })}</span>
            <span className="spacer" /><button type="button" onClick={clearLookup}>{t("clearLookup")}</button>
          </> : <><span className="page-count">{t("pageRows", { count: points.length })}</span>
          <span className="spacer" />
          <label className="page-size">{t("pageSize")}
            <select value={applied.limit} disabled={busy} onChange={(event) => void load([null], { ...applied, limit: Number(event.target.value) })}>
              {[25, 50, 100, 200].map((value) => <option value={value} key={value}>{value}</option>)}
            </select>
          </label>
          <div className="page-navigation">
            <button disabled={busy || cursors.length < 2} onClick={() => void load(cursors.slice(0, -1))}><ChevronLeft size={15} />{t("previous")}</button>
            <span aria-live="polite">{t("page", { number: cursors.length })}</span>
            <button disabled={busy || next === null} onClick={() => void load([...cursors, next])}>{t("next")}<ChevronRight size={15} /></button>
          </div></>}
        </nav>
      </div>
      {selected && <PointDetails key={db.pointId(selected.id)} profile={profile} collection={collection} t={t} point={selected}
        onFilter={(key, value) => { try { const next = appendFilter(applied.filter, matchCondition(key, value)); setFilter(next); void load([null], { ...applied, filter: next }); } catch (e) { setError(db.databaseError(e)); } }}
        close={() => setSelected(null)} changed={() => reread.current?.()} openGraph={openGraph}/>}
    </div>
  </section>;
}
