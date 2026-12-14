import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Maximize2, Minimize2, X } from "lucide-react";
import { parse } from "lossless-json";
import * as db from "./database";
import { ErrorNotice, type WorkspaceProps } from "./desktop";
import { PayloadFields } from "./filter-builder";
import { PointIndexDialog, SimilarPoints } from "./point-actions";
import { useMutationConfirmation } from "./mutation-confirmation";
import { formatVector, storedVectors } from "./vector-preview";
import { PointImages } from "./point-images";

/** 详情只展示当前页签；放大和还原使用同一份 DOM 与编辑草稿。 */
export function PointDetails({ profile, collection, t, point, close, changed, openGraph, onFilter }: WorkspaceProps & {
  /** 以当前 Point 打开近邻图。 */ openGraph: (id: string) => void;
  /** 当前选中的真实 Point。 */ point: db.Point;
  /** 关闭侧栏。 */ close: () => void;
  /** 保存或删除后重新读取原列表。 */ changed?: () => void;
  /** 将某个 Payload 字段条件提交给列表。 */ onFilter?: (key: string, value: unknown) => void;
}) {
  const [tab, setTab] = useState<"fields" | "json" | "vectors">("fields");
  const [expanded, setExpanded] = useState(false), [editing, setEditing] = useState(false), [busy, setBusy] = useState(false);
  const [payload, setPayload] = useState(db.pretty(point.payload ?? {}));
  const [vector, setVector] = useState<unknown>(point.vector), [vectorLoading, setVectorLoading] = useState(false);
  const [error, setError] = useState<db.DatabaseError | null>(null);
  const [copied, setCopied] = useState(false), [similar, setSimilar] = useState(false);
  const [indexField, setIndexField] = useState<string | null>(null), [vectorName, setVectorName] = useState("");
  const surface = useRef<HTMLDialogElement>(null), expandButton = useRef<HTMLButtonElement>(null), content = useRef<HTMLDivElement>(null);
  const scroll = useRef({ fields: 0, json: 0, vectors: 0 });
  const restoreScroll = useRef<number | null>(null), restoring = useRef(false);
  const alive = useRef(true);
  const reading = useRef(false);
  const panelId = useId();
  const id = db.pointId(point.id);
  const { confirmation, confirmMutation } = useMutationConfirmation(t, JSON.stringify([profile.id, collection, id]));
  const fields = useMemo(() => storedVectors(vector), [vector]);
  const vectorField = fields.find((field) => field.name === vectorName) ?? fields[0];
  const json = useMemo(() => db.pretty(point.payload ?? {}), [point.payload]);
  const vectorJson = useMemo(() => vectorField ? formatVector(vectorField.value) : "", [vectorField]);
  const tabs = [["fields", "payloadFields"], ["json", "json"], ["vectors", "vector"]] as const;
  useEffect(() => () => { alive.current = false; }, []);
  /** 同一条记录刷新时同步原始数据，尚未保存的 Payload 草稿继续保留。 */
  useEffect(() => {
    if (!editing) setPayload(db.pretty(point.payload ?? {}));
    setVector(point.vector); setVectorName(""); setCopied(false);
  }, [point]);

  /** 原生 dialog 切换模式时可能暂时清零 scrollTop，先快照再恢复，避免覆盖阅读位置。 */
  function toggleExpanded() {
    restoreScroll.current = content.current?.scrollTop ?? scroll.current[tab];
    restoring.current = true;
    setExpanded((value) => !value);
  }
  useLayoutEffect(() => {
    const dialog = surface.current!;
    const top = restoreScroll.current ?? scroll.current[tab];
    restoring.current = true;
    if (dialog.open) dialog.close();
    if (expanded) dialog.showModal(); else dialog.show();
    if (expanded) expandButton.current?.focus({ preventScroll: true });
    content.current?.scrollTo(0, top);
    const frame = requestAnimationFrame(() => {
      content.current?.scrollTo(0, top);
      scroll.current[tab] = content.current?.scrollTop ?? top;
      restoreScroll.current = null; restoring.current = false;
    });
    return () => { cancelAnimationFrame(frame); dialog.close(); };
  }, [expanded]);
  useLayoutEffect(() => { content.current?.scrollTo(0, scroll.current[tab]); }, [tab]);

  /** 进入向量页签才读取，失败时在此页签重试；响应不改变表格页码。 */
  async function loadVector() {
    if (reading.current) return;
    reading.current = true; setVectorLoading(true); setError(null);
    try {
      const response = await db.request(profile.id, "GET", db.collectionPath(collection) + "/points/" + encodeURIComponent(id) + "?with_vector=true&with_payload=false");
      if (alive.current) setVector(db.result<db.Point>(response).vector ?? null);
    } catch (reason) { if (alive.current) setError(db.databaseError(reason)); }
    finally { reading.current = false; if (alive.current) setVectorLoading(false); }
  }
  /** 页签切换不修改草稿，正在编辑时保持 JSON 页签。 */
  function choose(next: typeof tab) {
    if (editing && next !== "json") return;
    scroll.current[tab] = content.current?.scrollTop ?? scroll.current[tab];
    setTab(next); setCopied(false); setError(null);
    if (next === "vectors" && vector === undefined) void loadVector();
  }
  /** 只对当前 Point 写入；危险确认明确标出连接、集合与 ID。 */
  async function mutate(remove: boolean) {
    if (busy || profile.readOnly || !changed) return;
    setBusy(true); setError(null);
    try {
      const draft = remove ? undefined : parse(payload);
      if (!remove && (!draft || typeof draft !== "object" || Array.isArray(draft))) throw new SyntaxError(t("invalidPayloadObject"));
      if (!await confirmMutation({
        action: t(remove ? "deleteSelectedPoint" : "replacePointPayload"),
        details: { name: profile.name, target: collection, pointId: id },
        body: remove ? null : payload,
      })) return;
      if (!alive.current) return;
      const body = remove ? { points: [point.id] } : { points: [point.id], payload: draft };
      await db.request(profile.id, remove ? "POST" : "PUT", db.collectionPath(collection) + "/points/" + (remove ? "delete" : "payload") + "?wait=true", db.pretty(body));
      if (alive.current) { setEditing(false); changed(); }
    } catch (reason) { if (alive.current) setError(db.databaseError(reason)); }
    finally { if (alive.current) setBusy(false); }
  }
  return <aside className="detail-panel">
    <dialog className="point-detail-surface" ref={surface} aria-label={t("details")} aria-modal={expanded || undefined}
      onCancel={(event) => {
        if (event.defaultPrevented || event.target !== event.currentTarget) return;
        event.preventDefault();
        if (busy) return;
        if (expanded) toggleExpanded(); else close();
      }}>
      <header className="point-detail-heading">
        <div><h2>{t("details")}</h2><div className="point-detail-identity"><span>{t("pointId")}</span><code className="detail-id" title={id}>{id}</code></div></div>
        <div className="point-detail-window-actions">
          <button type="button" className="icon-button point-detail-expand" ref={expandButton} disabled={busy}
            aria-label={t(expanded ? "restoreDetails" : "expandDetails")} title={t(expanded ? "restoreDetails" : "expandDetails")}
            aria-pressed={expanded} onClick={toggleExpanded}>
            {expanded ? <Minimize2 size={16} aria-hidden="true" /> : <Maximize2 size={16} aria-hidden="true" />}
          </button>
          <button type="button" className="icon-button point-detail-close" disabled={busy} aria-label={t("close")} title={t("close")} onClick={close}><X size={17} aria-hidden="true" /></button>
        </div>
      </header>
      <div className="point-detail-query-actions">
        <button type="button" disabled={busy} onClick={() => setSimilar(true)}>{t("findSimilar")}</button>
        <button type="button" disabled={busy} onClick={() => openGraph(id)}>{t("findNeighbors")}</button>
      </div>
      <div className="point-detail-toolbar">
        <nav className="tabs" role="tablist" aria-label={t("details")} onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) || editing) return;
          event.preventDefault();
          const current = tabs.findIndex(([key]) => key === tab);
          const index = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (current + (event.key === "ArrowLeft" ? -1 : 1) + tabs.length) % tabs.length;
          const next = tabs[index]![0];
          choose(next); surface.current?.querySelector<HTMLButtonElement>("#" + CSS.escape(panelId + "-" + next))?.focus({ preventScroll: true });
        }}>
          {tabs.map(([key, label]) => <button type="button" role="tab" id={panelId + "-" + key} key={key} aria-selected={tab === key}
            aria-controls={panelId + "-body"} aria-current={tab === key} disabled={editing && key !== "json"} tabIndex={tab === key ? 0 : -1} onClick={() => choose(key)}>{t(label)}</button>)}
        </nav>
        {tab !== "fields" && !editing && (tab === "json" || vectorField) && <button type="button" className="quiet-button point-detail-copy" onClick={async () => {
          try { await navigator.clipboard.writeText(tab === "json" ? json : vectorJson); if (alive.current) setCopied(true); }
          catch (reason) { if (alive.current) setError(db.databaseError(reason)); }
        }}>{t(copied ? "copied" : "copy")}</button>}
      </div>
      <div className="point-detail-body" id={panelId + "-body"} role="tabpanel" aria-labelledby={panelId + "-" + tab} ref={content} tabIndex={0}
        onScroll={(event) => { if (!restoring.current) scroll.current[tab] = event.currentTarget.scrollTop; }}>
        <ErrorNotice error={error} t={t} />
        {tab === "fields" ? Object.keys(point.payload ?? {}).length ?
          <><PointImages key={id} payload={point.payload ?? {}} t={t} /><PayloadFields payload={point.payload ?? {}} t={t} filter={onFilter} index={profile.readOnly ? undefined : setIndexField} /></> :
          <p className="muted">{t("emptyPayload")}</p> :
          tab === "json" ? editing ? <textarea className="point-payload-editor code" aria-label={t("payload")} spellCheck={false} value={payload} onChange={(event) => setPayload(event.target.value)} /> :
            <pre className="point-detail-json">{json}</pre> :
          <section className="point-detail-vectors" aria-busy={vectorLoading}>
            {vectorLoading ? <p className="muted" role="status">{t("loading")}</p> :
              vector === undefined ? <button type="button" onClick={() => void loadVector()}>{t(error ? "retry" : "loadVector")}</button> :
              vectorField ? <>
                {fields.length > 1 && <label>{t("queryVectorField")}<select value={vectorField.name} onChange={(event) => { setVectorName(event.target.value); setCopied(false); }}>
                  {fields.map((field) => <option key={field.name} value={field.name}>{field.name || t("defaultVector")}</option>)}</select></label>}
                <p className="vector-shape">{vectorField.name || t("defaultVector")} · {vectorField.kind === "sparse" ? t("sparseEntryCount", { count: vectorField.count }) :
                  vectorField.kind === "multi" ? t("multiVectorShape", { count: vectorField.count, dimensions: vectorField.dimensions ?? 0 }) :
                  t("vectorColumnDimensions", { count: vectorField.dimensions ?? 0 })}</p>
                <pre className="point-detail-json">{vectorJson}</pre>
              </> : <p className="muted">{t("pointHasNoVector")}</p>}
          </section>}
      </div>
      {changed && !profile.readOnly && <footer className="point-detail-mutation-actions">
        {editing ? <>
          <button type="button" disabled={busy} onClick={() => { setEditing(false); setPayload(json); setError(null); }}>{t("cancel")}</button>
          <button type="button" className="primary" disabled={busy} onClick={() => void mutate(false)}>{t("save")}</button>
        </> : <>
          <button type="button" disabled={busy} onClick={() => { setPayload(json); choose("json"); setEditing(true); setError(null); }}>{t("editPoint")}</button>
          <button type="button" className="danger" disabled={busy} onClick={() => void mutate(true)}>{t("deleteSelectedPoint")}</button>
        </>}
      </footer>}
      {confirmation}
      {similar && <SimilarPoints profile={profile} collection={collection} t={t} point={point} close={() => setSimilar(false)} openGraph={openGraph} />}
      {indexField !== null && <PointIndexDialog profile={profile} collection={collection} t={t} field={indexField} close={() => setIndexField(null)} />}
    </dialog>
  </aside>;
}
