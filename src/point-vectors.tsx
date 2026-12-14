import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Layers } from "lucide-react";
import * as db from "./database";
import type { Translate } from "./i18n";
import { Dialog } from "./dialog";
import { ErrorNotice } from "./desktop";
import { HelpTip } from "./help-tip";
import { formatVector, storedVectors, type VectorPreview } from "./vector-preview";

/** 向量列的读取目标，与当前表格的连接和集合完全一致。 */
export interface PointVectorSource {
  /** 已保存的连接 ID。 */ profileId: string;
  /** 读取向量的集合名称。 */ collection: string;
}
/** 一行向量的请求状态。Map 使用 Point 对象身份区分页和同页刷新。 */
interface VectorRead {
  /** 正在读取此 Point。 */ loading: boolean;
  /** 服务端完整返回的向量，null 表示没有向量。 */ value?: unknown;
  /** 该 Point 的读取错误，失败时可单独重试。 */ error?: db.DatabaseError;
}
/** 页内向量缓存只属于当前 Point 对象，切换或刷新后旧请求不能回填新表格。 */
export function usePointVectors(points: db.Point[], source?: PointVectorSource) {
  const [reads, setReads] = useState(new Map<db.Point, VectorRead>());
  const cache = useRef(reads);
  const current = useRef({ points, key: JSON.stringify(source), generation: 0 });
  const alive = useRef(true);
  useLayoutEffect(() => {
    alive.current = true;
    return () => { alive.current = false; current.current.generation++; };
  }, []);
  useLayoutEffect(() => {
    const previous = current.current;
    const key = JSON.stringify(source);
    if (previous.key === key && previous.points.length === points.length && previous.points.every((point, i) => point === points[i])) return;
    current.current = { points, key, generation: previous.generation + 1 };
    cache.current = new Map();
    setReads(cache.current);
  });
  /** 服务器已经随结果返回的向量直接复用；未返回时才读取。 */
  function state(point: db.Point): VectorRead | undefined {
    return point.vector !== undefined ? { loading: false, value: point.vector } : reads.get(point);
  }
  /** 显式加载本页时每批最多 16 个 ID，串行领取后续批次，离页后停止。 */
  async function load(rows: db.Point[]) {
    if (!source) return;
    const generation = current.current.generation;
    const pending = rows.filter((point) => point.vector === undefined && !cache.current.get(point)?.loading && cache.current.get(point)?.value === undefined);
    if (!pending.length) return;
    const fresh = () => alive.current && current.current.generation === generation;
    function update(items: [db.Point, VectorRead][]) {
      if (!fresh()) return;
      const next = new Map(cache.current);
      for (const [point, value] of items) next.set(point, value);
      cache.current = next; setReads(next);
    }
    update(pending.map((point) => [point, { loading: true }]));
    for (let offset = 0; offset < pending.length && fresh(); offset += 16) {
      const batch = pending.slice(offset, offset + 16);
      try {
        const response = await db.request(source.profileId, "POST", db.collectionPath(source.collection) + "/points",
          db.pretty({ ids: batch.map((point) => point.id), with_payload: false, with_vector: true }));
        if (!fresh()) return;
        const rows = new Map(db.result<db.Point[]>(response).map((point) => [db.pointId(point.id), point]));
        update(batch.map((point) => {
          const found = rows.get(db.pointId(point.id));
          return [point, found ? { loading: false, value: found.vector ?? null } : { loading: false, error: {
            code: "not_found", detail: "Point " + db.pointId(point.id) + " no longer exists. Refresh the list.", outcomeUnknown: false,
          } }];
        }));
      } catch (reason) {
        update(batch.map((point) => [point, { loading: false, error: db.databaseError(reason) }]));
      }
    }
  }
  return { state, load, loadAll: () => load(points), canLoad: !!source,
    loading: points.some((point) => state(point)?.loading),
    unread: points.some((point) => state(point)?.value === undefined && !state(point)?.loading),
  };
}
/** 根据实际数据结构生成标签，不把稀疏项数错误显示成向量维度。 */
function structure(field: VectorPreview, t: Translate) {
  return field.kind === "sparse" ? t("sparseEntryCount", { count: field.count })
    : field.kind === "multi" ? t("multiVectorShape", { count: field.count, dimensions: field.dimensions ?? 0 })
    : field.dimensions !== null ? t("vectorColumnDimensions", { count: field.dimensions }) : t("notReported");
}
/** 预览文本只包含名称、结构和有限分量，完整向量点击查看。 */
function summary(fields: VectorPreview[], t: Translate) {
  if (!fields.length) return t("pointHasNoVector");
  const first = fields[0]!;
  return (first.name ? first.name + " · " : "") + structure(first, t) + " · " + first.preview
    + (fields.length > 1 ? " · +" + (fields.length - 1) : "");
}
/** 真实读取值单独放在弹窗，长向量在弹窗内部滚动。 */
function VectorInspector({ point, read, source, t, close, load }: {
  /** 当前查看的原始 Point。 */ point: db.Point;
  /** 服务器返回值及读取状态。 */ read?: VectorRead;
  /** 读取目标，仅用于无连接上下文时禁用重试。 */ source?: PointVectorSource;
  /** 当前语言。 */ t: Translate;
  /** 关闭并恢复表格焦点。 */ close: () => void;
  /** 读取或重试当前点。 */ load: () => void;
}) {
  const [name, setName] = useState("");
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<db.DatabaseError | null>(null);
  const fields = useMemo(() => storedVectors(read?.value), [read?.value]);
  const selected = fields.find((field) => field.name === name) ?? fields[0];
  const formatted = useMemo(() => selected ? formatVector(selected.value) : "", [selected]);
  // 单点读取在打开时由调用方发起，弹窗只跟随状态，不自动发出第二次请求。
  return <Dialog title={t("pointVectorTitle", { id: db.pointId(point.id) })} t={t} close={close}>
    <div className="vector-inspector">
      <div className="vector-inspector-tools">
        {fields.length > 1 && <label>{t("queryVectorField")}<select value={selected?.name ?? ""} onChange={(event) => { setName(event.target.value); setCopied(false); setCopyError(null); }}>
          {fields.map((field) => <option key={field.name} value={field.name}>{field.name || t("defaultVector")}</option>)}</select></label>}
        {selected && <span className="vector-shape">{selected.name || t("defaultVector")} · {structure(selected, t)}</span>}
        <span className="spacer" />
        {selected && <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(formatted); setCopied(true); setCopyError(null); } catch (reason) { setCopied(false); setCopyError(db.databaseError(reason)); } }}>{t(copied ? "copied" : "copy")}</button>}
      </div>
      <div className="vector-inspector-body" aria-busy={read?.loading ?? false} tabIndex={0}>
        {read?.error ? <><ErrorNotice error={read.error} t={t} /><button type="button" disabled={!source} onClick={load}>{t("retry")}</button></> :
          read?.loading || read?.value === undefined ? <p role="status" className="muted">{t("loading")}</p> :
          selected ? <pre className="vector-json">{formatted}</pre> : <p className="muted">{t("pointHasNoVector")}</p>}
      </div>
      <ErrorNotice error={copyError} t={t} />
    </div>
  </Dialog>;
}
/** 表头提供按需读取本页入口，不影响原有 gRPC 的首屏与分页。 */
export function VectorColumnHeading({ t, vectors }: {
  /** 当前语言。 */ t: Translate;
  /** 当前页的读取入口。 */ vectors: ReturnType<typeof usePointVectors>;
}) {
  return <span className="vector-column-heading"><span className="field-title">{t("vector")}
    <HelpTip t={t} title={t("vector")}>{t("vectorColumnHelp")}</HelpTip></span>
    <button type="button" className="icon-button" title={t("loadPageVectors")} aria-label={t("loadPageVectors")}
      disabled={!vectors.canLoad || vectors.loading || !vectors.unread} onClick={() => void vectors.loadAll()}><Layers size={14} aria-hidden="true" /></button>
  </span>;
}
/** 单元格读取和展示沿用同一按钮尺寸，回包不改变行高。 */
export function VectorCell({ point, read, open, t }: {
  /** 此行 Point。 */ point: db.Point;
  /** 懒加载的值，未加载时为空。 */ read?: VectorRead;
  /** 打开详情并读取此行。 */ open: (point: db.Point) => void;
  /** 当前语言。 */ t: Translate;
}) {
  const fields = useMemo(() => storedVectors(read?.value), [read?.value]);
  const text = read?.loading ? t("loading") : read?.error ? t("retryVector") : read?.value === undefined ? t("viewVector") : summary(fields, t);
  return <button type="button" className="vector-cell-button" title={t("pointVectorTitle", { id: db.pointId(point.id) }) + " · " + text}
    aria-label={t("pointVectorTitle", { id: db.pointId(point.id) })} aria-busy={read?.loading ?? false} onClick={() => open(point)}>
    <span>{text}</span>
  </button>;
}
export { VectorInspector };
