import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { pointId, pretty, result, type Point, type Response } from "./database";
import type { Translate } from "./i18n";
import { readRequest, type QueryMode } from "./query-model";

/** 一份独立排名。批量子查询和不同的分组分别计名次。 */
interface RankedList {
  /** 普通结果、批次位置或分组字段和值构成的稳定标识。 */ key: string;
  /** 批量请求中的序号，从 1 开始。 */ batch?: number;
  /** 原始分组字段和值，用于选择对比范围。 */ group?: string;
  /** 按本次响应中的排名排列的命中记录。 */ points: Point[];
  /** 本批或分组实际提交的向量字段。 */ using?: string;
}

/** 成功查询的快照，供结果表和对比表共用。 */
export interface QueryRun {
  /** 可独立比较的排名列表。 */ lists: RankedList[];
  /** 普通结果表按响应顺序展示的所有记录。 */ points: Point[];
  /** 原始响应与客户端耗时。 */ response: Response;
}

/** 从实际执行的请求和响应读取分组身份，切换编辑器草稿不会改变历史快照。 */
export function readRun(mode: QueryMode, body: string, response: Response): QueryRun {
  let lists: RankedList[];
  const request=readRequest(body);
  const using=typeof request.using==="string" ? request.using : undefined;
  if (mode === "queryBatch") {
    const searches=Array.isArray(request.searches) ? request.searches : [];
    lists = result<{ points: Point[] }[]>(response).map(({ points }, i) => ({ key: `batch:${i}`, batch: i + 1, points,
      using: typeof searches[i]?.using==="string" ? searches[i].using : undefined }));
  } else if (mode === "queryGroups") {
    const field = String(request.group_by);
    lists = result<{ groups: { id: unknown; hits: Point[] }[] }>(response).groups.map(({ id, hits }) => ({
      key: pretty([field, id]), group: `${field} = ${pretty(id)}`, points: hits, using,
    }));
  } else {
    lists = [{ key: "points", points: result<{ points: Point[] }>(response).points, using }];
  }
  return { lists, points: lists.length === 1 ? lists[0]!.points : lists.flatMap((list) => list.points), response };
}

/** 展示页大小只控制渲染，不影响完整查询结果的匹配和排名。 */
export const rowsPerPage = 50;

/** 普通结果和两种对比视图共用框外分页。 */
export function QueryPager({ index, count, setIndex, t }: {
  /** 从零开始的当前页。 */ index: number;
  /** 当前视图的总行数。 */ count: number;
  /** 请求显示指定页。 */ setIndex: (page: number) => void;
  /** 当前界面语言。 */ t: Translate;
}) {
  if (count <= rowsPerPage) return null;
  const first = index * rowsPerPage + 1;
  const last = Math.min(first + rowsPerPage - 1, count);
  return <nav className="query-pager" aria-label={t("queryResults")}>
    <span aria-live="polite">{t("resultRange", { first, last, total: count })}</span>
    <button disabled={index === 0} onClick={() => setIndex(index - 1)}><ChevronLeft size={14} />{t("previous")}</button>
    <button disabled={last === count} onClick={() => setIndex(index + 1)}>{t("next")}<ChevronRight size={14} /></button>
  </nav>;
}

/** 当前命中排在前面，移出的 ID 按上次的顺序排在其后。完整 ID 始终以文本作键。 */
function compareIds(previous: Point[], current: Point[]) {
  /** 记录每个 ID 首次命中的名次，同一 ID 在一个结果集中只计一次。 */
  function ranks(points: Point[]) {
    const entries = new Map<string, number>();
    points.forEach((point, i) => {
      const id = pointId(point.id);
      if (!entries.has(id)) entries.set(id, i + 1);
    });
    return entries;
  }
  const before = ranks(previous);
  const after = ranks(current);
  const ids = [...new Set([...after.keys(), ...before.keys()])];
  const shared = before.size + after.size - ids.length;
  return { ids, before, after, shared, added: after.size - shared, removed: before.size - shared };
}

/** 按 ID 查看结果集变化，或按名次并列查看两次检索各自返回的记录。 */
export function QueryComparison({ previous, current, page, setPage, busy, t }: {
  /** 对比基准，与当前结果属于同一连接和集合。 */ previous: QueryRun | null;
  /** 最近一次成功查询。 */ current: QueryRun;
  /** 本次对比的显示页。 */ page: number;
  /** 翻页或切换范围时更新显示页。 */ setPage: (page: number) => void;
  /** 新查询是否仍在执行。 */ busy: boolean;
  /** 当前界面语言。 */ t: Translate;
}) {
  const [by, setBy] = useState<"id" | "rank">("id");
  const [selected, setSelected] = useState("");
  const viewport = useRef<HTMLDivElement>(null);
  const lists = useMemo(() => {
    const scopes = new Map<string, RankedList>();
    for (const list of [...current.lists, ...(previous?.lists ?? [])]) scopes.set(list.key, list);
    return [...scopes.values()];
  }, [current, previous]);
  const scope = lists.find((list) => list.key === selected) ?? lists[0];
  const comparison = useMemo(() => {
    const left = previous?.lists.find((list) => list.key === scope?.key)?.points ?? [];
    const right = current.lists.find((list) => list.key === scope?.key)?.points ?? [];
    return { left, right, ...compareIds(left, right) };
  }, [current, previous, scope]);
  useLayoutEffect(() => { viewport.current?.scrollTo(0, 0); }, [current, scope, page, by]);
  if (!previous) return <div className="query-output query-placeholder" role="status">{t("noComparison")}</div>;
  const { left, right, ids, before, after, shared, added, removed } = comparison;
  const count = by === "id" ? ids.length : Math.max(left.length, right.length);
  const start = page * rowsPerPage;

  /** ID 视图显示该记录的名次，排名视图显示该位置实际返回的 ID。 */
  function entry(points: Point[], rank?: number) {
    const point = rank === undefined ? undefined : points[rank - 1];
    if (!point) return <span className="muted" aria-label={t("notReturned")}>—</span>;
    return <span className="compare-entry"><span>{by === "id" ? `#${rank}` : pointId(point.id)}</span><span className="muted">{String(point.score ?? "—")}</span></span>;
  }
  const bothEmpty = !left.length && !right.length;
  return <><div className="query-output" ref={viewport} role="region" aria-label={t("compareView")} aria-busy={busy} tabIndex={0}>
    <div className="compare-tools">
      <div role="group" aria-label={t("compareView")} className="compare-switch">
        {(["id", "rank"] as const).map((value) => <button key={value} type="button" aria-pressed={by === value}
          onClick={() => { setBy(value); setPage(0); }}>{t(value === "id" ? "byPointId" : "byRank")}</button>)}
      </div>
      {(lists.length > 1 || scope?.batch || scope?.group) && <select aria-label={t("compareScope")} value={scope?.key ?? ""}
        onChange={(event) => { setSelected(event.target.value); setPage(0); }}>
        {lists.map((list) => <option key={list.key} value={list.key}>{list.batch ? t("batchItemNumber", { n: list.batch }) : list.group ?? t("queryResults")}</option>)}
      </select>}
      <span role="status" className="compare-summary">{t("matchSummary", { shared, added, removed })}</span>
    </div>
    {bothEmpty ? <p className="compare-note">{t("bothRunsEmpty")}</p> : <>
      {!shared && !!left.length && !!right.length && <p className="compare-note">{t("noSharedIds")}</p>}
      <table className="comparison-table"><thead><tr>
        <th scope="col">{t(by === "id" ? "pointId" : "rank")}</th>{by === "id" && <th scope="col">{t("matchStatus")}</th>}
        {(["previousRun", "currentRun"] as const).map((key) => <th key={key} scope="col">{t(key)}<small>{t(by === "id" ? "rank" : "pointId")} · {t("score")}</small></th>)}
      </tr></thead><tbody>
        {by === "id" ? ids.slice(start, start + rowsPerPage).map((id) => {
          const oldRank = before.get(id);
          const newRank = after.get(id);
          const status = oldRank === undefined ? "matchAdded" : newRank === undefined ? "matchRemoved" : "matchShared";
          return <tr key={id}><td className="mono">{id}</td><td><span className={`match-status ${status}`}>{t(status)}</span></td>
            <td>{entry(left, oldRank)}</td><td>{entry(right, newRank)}</td></tr>;
        }) : Array.from({ length: Math.min(rowsPerPage, count - start) }, (_, i) => {
          const rank = start + i + 1;
          return <tr key={rank}><td>{rank}</td><td>{entry(left, rank)}</td><td>{entry(right, rank)}</td></tr>;
        })}
      </tbody></table>
    </>}
  </div><QueryPager index={page} count={count} setIndex={setPage} t={t} /></>;
}
