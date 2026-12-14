import { HelpTip } from "./help-tip";
import { useState } from "react";
import * as db from "./database";
import { ErrorNotice, type WorkspaceProps } from "./desktop";
import { useCollectionInfo } from "./collection-overview";
import { collectionVectors } from "./query-vectors";
import { PointTable } from "./points";
import { Dialog } from "./dialog";
import { PayloadIndexes } from "./payload-indexes";
import { PointImages } from "./point-images";

/** 用 Point ID 查询最近邻，服务端直接读取指定向量字段。 */
export function SimilarPoints({ profile, collection, t, point, close, openGraph }: WorkspaceProps & {
  /** 作为查询种子的点。 */ point: db.Point;
  /** 关闭面板。 */ close: () => void;
  /** 从结果继续探索近邻图。 */ openGraph: (id: string) => void;
}) {
  const meta = useCollectionInfo(profile.id, collection, 0);
  const fields = meta.info?.config?.params ? collectionVectors(meta.info.config.params) : [];
  const [using, setUsing] = useState(""), [limit, setLimit] = useState(10);
  const [rows, setRows] = useState<db.Point[]>([]), [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<db.Point | null>(null), [error, setError] = useState<db.DatabaseError | null>(null);
  const vector = fields.find((v) => v.name === using) ?? fields[0];
  async function run() {
    if (!vector || busy) return;
    setBusy(true); setError(null);
    try {
      const res = await db.interactiveRead(profile.id, collection, "query", db.pretty({ query: point.id, using: vector.name || undefined,
        filter: { must_not: [{ has_id: [point.id] }] }, limit, with_payload: true, with_vector: false }));
      setRows(db.result<{ points: db.Point[] }>(res).points); setSelected(null);
    } catch (e) { setError(db.databaseError(e)); } finally { setBusy(false); }
  }
  return <Dialog title={t("findSimilar") + " · " + db.pointId(point.id)} close={close} busy={busy} t={t}>
    <form className="field-actions" onSubmit={(e) => { e.preventDefault(); void run(); }}>
      <label><span className="field-title">{t("queryVectorField")}<HelpTip t={t} title={t("findSimilar")}>{t("similarHelp")}</HelpTip></span><select value={vector?.name ?? ""} onChange={(e) => setUsing(e.target.value)}>{fields.map((v) => <option key={v.name} value={v.name}>{v.name || t("defaultVector")}</option>)}</select></label>
      <label>Top K<input type="number" min={1} max={100} value={limit} onChange={(e) => setLimit(Number(e.target.value))} /></label>
      <button className="primary" disabled={busy || !vector}>{t("find")}</button>
    </form><ErrorNotice error={error ?? meta.error} t={t} />
    <div className="analysis-table" aria-busy={busy}><PointTable vectorSource={{ profileId: profile.id, collection }} points={rows} scores onSelect={setSelected} selected={selected ? db.pointId(selected.id) : undefined} t={t} /></div>
    {selected && <><PointImages key={db.pointId(selected.id)} payload={selected.payload ?? {}} t={t} /><pre className="output">{db.pretty(selected.payload)}</pre><div className="action-row"><span className="spacer" /><button onClick={() => { close(); openGraph(db.pointId(selected.id)); }}>{t("findNeighbors")}</button></div></>}
  </Dialog>;
}
/** 从字段打开索引维护时，先读取目标集合已有索引。 */
export function PointIndexDialog(props: WorkspaceProps & { /** 已选择的字段路径。 */ field: string; /** 关闭窗口。 */ close: () => void }) {
  const [revision, setRevision] = useState(0);
  const meta = useCollectionInfo(props.profile.id, props.collection, revision);
  if (!meta.info) return <Dialog title={props.t("indexManager")} t={props.t} close={props.close}><ErrorNotice error={meta.error} t={props.t} /><p role="status">{props.t(meta.loading ? "loading" : "notReported")}</p></Dialog>;
  return <PayloadIndexes {...props} initialField={props.field} schema={meta.info?.payload_schema ?? {}}
    refresh={() => setRevision((n) => n + 1)} />;
}
