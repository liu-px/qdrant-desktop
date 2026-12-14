import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import * as db from "./database";
import type { Translate } from "./i18n";
import { PointTable } from "./points";
import { PayloadFields } from "./filter-builder";
import { PointImages } from "./point-images";
import { ErrorNotice } from "./desktop";

/** 画布选区与近邻结果共用有界表格，不把万级 ID 直接展开到页面。 */
export function MapPointResults({ ids, profile, collection, using, t, explore, focus }: {
  /** 框选得到的原始 ID，顺序与画布一致。 */ ids: db.Point["id"][];
  /** 绘图连接。 */ profile: string;
  /** 绘图集合。 */ collection: string;
  /** 绘图时的向量名称。 */ using: string;
  /** 当前语言。 */ t: Translate;
  /** 打开独立近邻图。 */ explore: (id: string) => void;
  /** 选中结果同时高亮画布上的同一个点；非样本点忽略。 */ focus: (id: string) => void;
}) {
  const [tab, setTab] = useState<"selected" | "similar">("selected"), [page, setPage] = useState(0);
  const [seed, setSeed] = useState<db.Point["id"] | null>(null), [limit, setLimit] = useState(20);
  const [revision, setRevision] = useState(0), [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<db.Point[]>([]), [detail, setDetail] = useState<db.Point | null>(null);
  const [error, setError] = useState<db.DatabaseError | null>(null);
  const identity = useMemo(() => ids.map(db.pointId).join("|"), [ids]);
  const size = 20, pages = Math.max(1, Math.ceil(ids.length / size)), current = Math.min(page, pages - 1);
  const selectedSeed = seed ?? ids[0];
  useEffect(() => { setPage(0); setSeed(null); setTab("selected"); setDetail(null); }, [identity]);
  useEffect(() => {
    let active = true; setBusy(true); setError(null); setRows([]); setDetail(null);
    const batch = ids.slice(current * size, (current + 1) * size);
    const route = db.collectionPath(collection) + "/points";
    const body = tab === "selected" ? { ids: batch, with_payload: true, with_vector: false } :
      { query: selectedSeed, using: using || undefined, limit, with_payload: true, with_vector: false, filter: { must_not: [{ has_id: [selectedSeed] }] } };
    db.request(profile, "POST", route + (tab === "similar" ? "/query" : ""), db.pretty(body)).then((response) => {
      if (!active) return;
      const result = tab === "selected" ? db.result<db.Point[]>(response) : db.result<{ points: db.Point[] }>(response).points;
      // Retrieve 不承诺顺序，列表须沿用画布选区顺序。
      const points = new Map(result.map((point) => [db.pointId(point.id), point]));
      setRows(tab === "selected" ? batch.flatMap((id) => points.has(db.pointId(id)) ? [points.get(db.pointId(id))!] : []) : result);
      setDetail(result.length === 1 ? result[0]! : null);
    }).catch((reason) => { if (active) { setRows([]); setError(db.databaseError(reason)); } })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [profile, collection, using, identity, current, tab, selectedSeed, limit, revision]);
  return <section className="map-point-results">
    <div className="map-point-toolbar">
      <nav className="tabs" aria-label={t("mapSelectionResults")}>
        <button type="button" aria-current={tab === "selected"} onClick={() => setTab("selected")}>{t("mapSelectedTab", { count: ids.length })}</button>
        <button type="button" aria-current={tab === "similar"} onClick={() => setTab("similar")}>{t("findSimilar")}</button>
      </nav><span className="spacer" />
      {tab === "similar" && <><code className="map-seed-id" title={db.pointId(selectedSeed)}>{db.pointId(selectedSeed)}</code><label>Top K<select value={limit} onChange={(e) => setLimit(Number(e.target.value))}>{[10, 20, 50, 100].map((value) => <option key={value}>{value}</option>)}</select></label></>}
      {detail && <button type="button" onClick={() => { setSeed(detail.id); setTab("similar"); }}>{t("mapSimilarToSelected")}</button>}
    </div>
    <ErrorNotice error={error} t={t} />
    {error && <button type="button" onClick={() => setRevision((value) => value + 1)}>{t("retry")}</button>}
    <div className="analysis-table map-results-table" aria-busy={busy}>
      <PointTable points={rows} vectorSource={{ profileId: profile, collection }} scores={tab === "similar"} selected={detail ? db.pointId(detail.id) : undefined} t={t}
        onSelect={(point) => { setDetail(point); focus(db.pointId(point.id)); }} />
    </div>
    <nav className="pagination" aria-label={t("mapSelectionResults")}>
      <span role="status">{busy ? t("loading") : t("neighborResultRange", { start: rows.length ? tab === "selected" ? current * size + 1 : 1 : 0, end: tab === "selected" ? current * size + rows.length : rows.length, total: tab === "selected" ? ids.length : rows.length })}</span>
      {tab === "selected" && <div className="page-navigation"><button type="button" disabled={busy || current === 0} onClick={() => setPage(current - 1)}><ChevronLeft size={15} />{t("previous")}</button><span>{t("pageOf", { current: current + 1, total: pages })}</span><button type="button" disabled={busy || current === pages - 1} onClick={() => setPage(current + 1)}>{t("next")}<ChevronRight size={15} /></button></div>}
    </nav>
    {detail && <details open className="map-point-detail"><summary>{t("payload")} · {db.pointId(detail.id)}</summary>
      <PointImages key={db.pointId(detail.id)} payload={detail.payload ?? {}} t={t} /><PayloadFields payload={detail.payload ?? {}} t={t} />
      <div className="action-row"><span className="spacer" /><button type="button" onClick={() => explore(db.pointId(detail.id))}>{t("findNeighbors")}</button></div>
    </details>}
  </section>;
}
