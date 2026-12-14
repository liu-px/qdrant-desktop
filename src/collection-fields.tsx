import { HelpTip } from "./help-tip";
import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { parse } from "lossless-json";
import * as db from "./database";
import type { Translate } from "./i18n";
import apiCatalog from "./qdrant-api-1.20.2.json";
import { JsonEditor } from "./json-editor";

/** 表单编辑一行向量，额外参数继续由原始配置保留。 */
interface VectorDraft {
  /** React 行标识，与服务端名称无关。 */ id: number;
  /** 稠密、稀疏或多向量。 */ kind: "dense" | "sparse" | "multi";
  /** 空名代表默认稠密向量。 */ name: string;
  /** 单个向量的维度。 */ size: number;
  /** 距离度量。 */ distance: string;
  /** 磁盘存储。 */ disk: boolean;
  /** 分量数据类型。 */ datatype: string;
}
/** 从已有 JSON 初始化表单，并保留未知字段。 */
function drafts(body: Record<string, unknown>): VectorDraft[] {
  const vectors = body.vectors as Record<string, unknown> | undefined;
  const dense = vectors ? ("size" in vectors ? [["", vectors]] : Object.entries(vectors)) : [];
  const sparse = Object.entries((body.sparse_vectors as Record<string, unknown>) ?? {});
  return [...dense.map(([name, raw], i) => {
    const v = raw as Record<string, unknown>;
    return { id: i, kind: v.multivector_config ? "multi" : "dense", name: String(name), size: Number(v.size), distance: String(v.distance ?? "Cosine"),
      disk: v.on_disk === true, datatype: String(v.datatype ?? "float32") } as VectorDraft;
  }), ...sparse.map(([name], i) => ({ id: dense.length + i, kind: "sparse", name, size: 0, distance: "Cosine", disk: false, datatype: "float32" } as VectorDraft))];
}

/** 创建集合配置；JSON 中不由表单管理的字段原样保留。 */
export function CollectionFields({ body, change, t }: {
  /** 准备提交的完整创建请求。 */ body: string;
  /** 更新请求正文。 */ change: (body: string) => void;
  /** 界面语言。 */ t: Translate;
}) {
  const [view, setView] = useState("form");
  const [base, setBase] = useState<Record<string, unknown>>(() => parse(body) as Record<string, unknown>);
  const [rows, setRows] = useState(() => drafts(base));
  const [issue, setIssue] = useState("");
  /** 重建已修改的向量字段，保留原配置中其他参数。 */
  function emit(nextRows: VectorDraft[], nextBase = base) {
    setRows(nextRows); setBase(nextBase);
    const names = nextRows.map((r) => r.name.trim());
    if (!nextRows.length || new Set(names).size !== names.length ||
      nextRows.some((r) => !r.name.trim() && (r.kind === "sparse" || nextRows.filter((v) => v.kind !== "sparse").length > 1))) {
      setIssue(t("duplicateVector")); change(""); return;
    }
    const dense: Record<string, unknown> = {}, sparse: Record<string, unknown> = {};
    for (const row of nextRows) {
      const name = row.name.trim();
      if (row.kind === "sparse") {
        const old = (nextBase.sparse_vectors as Record<string, object> | undefined)?.[name] ?? {};
        sparse[name] = { ...old, index: { ...(old as { index?: object }).index, on_disk: row.disk } };
      } else {
        if (!Number.isSafeInteger(row.size) || row.size < 1 || row.size > 65536) { setIssue(t("schemaInvalid")); change(""); return; }
        const old = nextBase.vectors as Record<string, unknown> | undefined;
        const prev = old && ("size" in old ? name === "" ? old : {} : old[name] as object ?? {});
        const value: Record<string, unknown> = { ...prev, size: row.size, distance: row.distance, on_disk: row.disk, datatype: row.datatype };
        if (row.kind === "multi") value.multivector_config = { comparator: "max_sim" }; else delete value.multivector_config;
        dense[name] = value;
      }
    }
    setIssue("");
    const result = { ...nextBase, vectors: "" in dense ? dense[""] : dense, sparse_vectors: Object.keys(sparse).length ? sparse : undefined };
    change(db.pretty(result));
  }
  /** 切回表单前校验结构；JSON 高级参数留在 base 中。 */
  function switchForm() {
    try {
      const next = parse(body);
      if (!next || typeof next !== "object" || Array.isArray(next)) throw new Error();
      const nextRows = drafts(next as Record<string, unknown>);
      if (!nextRows.length) throw new Error();
      setBase(next as Record<string, unknown>); setRows(nextRows); setIssue(""); setView("form");
    } catch { setIssue(t("schemaInvalid")); }
  }
  const update = (index: number, patch: Partial<VectorDraft>) => emit(rows.map((row, i) => i === index ? { ...row, ...patch } : row));
  /** 改写指定配置分组中的一个字段，未填写时使用服务端默认值。 */
  function config(key: string, value: unknown, group?: string) {
    const next = group ? { ...base, [group]: { ...(base[group] as object), [key]: value } } : { ...base, [key]: value };
    emit(rows, next);
  }
  return <div className="collection-fields">
    <div className="action-row"><span className="spacer" /><div className="view-switch">
      <button type="button" aria-pressed={view === "form"} onClick={switchForm}>{t("form")}</button>
      <button type="button" aria-pressed={view === "json"} onClick={() => setView("json")}>{t("json")}</button>
    </div></div>
    {view === "json" ? <JsonEditor value={body} onChange={change} operation="create_collection" t={t} /> : <>
      {rows.map((row, index) => <fieldset className="vector-row" key={row.id}>
        <legend>{t("vector")} {index + 1}</legend>
        <div className="form-grid">
          <label>{t("vectorKind")}<select value={row.kind} onChange={(e) => update(index, { kind: e.target.value as VectorDraft["kind"] })}>
            <option value="dense">{t("denseVector")}</option><option value="sparse">{t("sparseVector")}</option><option value="multi">{t("multiVector")}</option>
          </select></label>
          <label>{t("vectorName")}<input value={row.name} placeholder={t("unnamedHint")} onChange={(e) => update(index, { name: e.target.value })} /></label>
          {row.kind !== "sparse" && <>
            <label><span className="field-title">{t("dimensions")}<HelpTip t={t} title={t("dimensions")}>{t("createHelp")}</HelpTip></span><input type="number" required min={1} max={65536} value={row.size || ""} onChange={(e) => update(index, { size: Number(e.target.value) })} /></label>
            <label>{t("distanceMetric")}<select value={row.distance} onChange={(e) => update(index, { distance: e.target.value })}>
              {["Cosine", "Dot", "Euclid", "Manhattan"].map((v) => <option key={v}>{v}</option>)}</select></label>
            <label>{t("dataType")}<select value={row.datatype} onChange={(e) => update(index, { datatype: e.target.value })}>
              {apiCatalog.schemas.Datatype.enum.map((v) => <option key={v}>{v}</option>)}</select></label>
          </>}
          <label className="check"><input type="checkbox" checked={row.disk} onChange={(e) => update(index, { disk: e.target.checked })} />{t(row.kind === "sparse" ? "indexDisk" : "diskStorage")}</label>
        </div>
        <div className="action-row"><span className="spacer" /><button type="button" disabled={rows.length === 1} onClick={() => emit(rows.filter((_, i) => i !== index))}>
          <Trash2 size={14} />{t("removeRow")}</button></div>
      </fieldset>)}
      <div className="action-row"><span className="spacer" /><button type="button" onClick={() => emit([...rows, { id: Date.now(), name: "vector_" + rows.length, kind: "dense", size: 768, distance: "Cosine", disk: false, datatype: "float32" }])}><Plus size={14} />{t("addVector")}</button></div>
      <details><summary>{t("advancedConfig")}</summary><div className="form-grid advanced-fields">
        {([["shard_number", "shardNumber"], ["replication_factor", "replicasCount"], ["write_consistency_factor", "writeConsistency"]] as const).map(([key, label]) =>
          <label key={key}>{t(label)}<input type="number" min={1} value={Number(base[key] ?? 1)} onChange={(e) => config(key, Number(e.target.value))} /></label>)}
        <label>{t("hnswM")}<input type="number" min={0} value={Number((base.hnsw_config as Record<string, unknown>)?.m ?? 16)} onChange={(e) => config("m", Number(e.target.value), "hnsw_config")} /></label>
        <label>{t("hnswEf")}<input type="number" min={1} value={Number((base.hnsw_config as Record<string, unknown>)?.ef_construct ?? 100)} onChange={(e) => config("ef_construct", Number(e.target.value), "hnsw_config")} /></label>
        <label>{t("quantization")}<select value={base.quantization_config && typeof base.quantization_config === "object" ? Object.keys(base.quantization_config)[0] : "none"}
          onChange={(e) => config("quantization_config", e.target.value === "none" ? undefined : e.target.value === "scalar" ? { scalar: { type: "int8", quantile: 0.99, always_ram: true } } : e.target.value === "product" ? { product: { compression: "x16", always_ram: true } } : e.target.value === "turbo" ? { turbo: { bits: "bits4", always_ram: true } } : { binary: { always_ram: true } })}>
          <option value="none">{t("noQuantization")}</option><option value="scalar">{t("scalarQuantization")}</option><option value="binary">{t("binaryQuantization")}</option><option value="product">{t("productQuantization")}</option><option value="turbo">TurboQuant</option>
        </select></label>
        <label className="check"><input type="checkbox" checked={base.on_disk_payload !== false} onChange={(e) => config("on_disk_payload", e.target.checked)} />{t("diskPayload")}</label>
      </div></details>
      <details><summary>{t("configPreview")}</summary><pre className="output">{body}</pre></details>
    </>}
    {issue && <p className="notice error" role="alert">{issue}</p>}
  </div>;
}
