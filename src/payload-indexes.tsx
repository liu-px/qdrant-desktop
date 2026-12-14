import { HelpTip } from "./help-tip";
import { parse } from "lossless-json";
import { useId, useRef, useEffect, useState } from "react";
import * as db from "./database";
import type { WorkspaceProps } from "./desktop";
import { ErrorNotice } from "./desktop";
import { Dialog } from "./dialog";
import { JsonEditor } from "./json-editor";
import { useMutationConfirmation } from "./mutation-confirmation";
import { indexConfig, payloadSamples, suggestIndex, validIndex, type IndexConfig } from "./index-config";
import api from "./qdrant-api-1.20.2.json";

/** 从集合元数据读取索引类型；未知类型仍按原值展示。 */
function fieldType(value: unknown) { return value && typeof value === "object" ? String((value as { data_type?: string }).data_type ?? "") : ""; }
/** 集合详情内维护 Payload 索引，所有变更先确认目标。 */
export function PayloadIndexes({ profile, collection, t, schema, refresh, initialField, close }: WorkspaceProps & {
  /** 本次元数据返回的完整索引映射。 */ schema: Record<string, unknown>;
  /** 成功变更后重新读取集合信息。 */ refresh: () => void;
  /** 从 Point 详情创建索引时预填的字段。 */ initialField?: string;
  /** 作为模态窗口使用时关闭。 */ close?: () => void;
}) {
  const [field, setField] = useState(initialField ?? "");
  const [config, setConfig] = useState<IndexConfig>(() => indexConfig(schema[initialField ?? ""]));
  const [stopLanguages, setStopLanguages] = useState(() => typeof config.stopwords === "object" ? (config.stopwords.languages ?? []).join(", ") : "");
  const [customStopwords, setCustomStopwords] = useState(() => typeof config.stopwords === "object" ? (config.stopwords.custom ?? []).join(", ") : "");
  const type = config.type;
  const [samples, setSamples] = useState(new Map<string, unknown>()), [sampling, setSampling] = useState(false);
  const sampleTicket = useRef(0), fieldsId = useId();
  useEffect(() => () => { sampleTicket.current++; }, []);
  const [busy, setBusy] = useState(false), [error, setError] = useState<db.DatabaseError | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [json, setJson] = useState<string | null>(null), [saved, setSaved] = useState(false);
  const latestForm = useRef({ field, config, json }); latestForm.current = { field, config, json };
  const { confirmMutation, confirmation } = useMutationConfirmation(t, profile.id + ":" + collection);
  const body = json ?? db.pretty({ field_name: field, field_schema: config });
  /** 表单修改只替换指定参数，保留已有索引中的其他配置。 */
  function patch(key: string, value: unknown) { setConfig((previous) => ({ ...previous, [key]: value })); setJson(null); setSaved(false); }
  /** 切换字段时优先回填已有配置，否则按真实样本建议类型。 */
  function choose(name: string) {
    setField(name); setJson(null); setSaved(false);
    const next = schema[name] ? indexConfig(schema[name]) : indexConfig({ data_type: suggestIndex(samples.get(name)) });
    setConfig(next); setStopLanguages(typeof next.stopwords === "object" ? (next.stopwords.languages ?? []).join(", ") : ""); setCustomStopwords(typeof next.stopwords === "object" ? (next.stopwords.custom ?? []).join(", ") : "");
  }
  /** 合法 JSON 同步到表单，后续勾选保留 JSON 中设置的额外参数；非法草稿继续留在编辑器。 */
  function changeJson(value: string) {
    setJson(value); setSaved(false);
    try {
      const request = parse(value) as { field_name?: unknown; field_schema?: unknown };
      if (typeof request?.field_name !== "string") return;
      const schema = request.field_schema;
      const type = typeof schema === "string" ? schema : schema && typeof schema === "object" && !Array.isArray(schema) ? (schema as { type?: unknown }).type : undefined;
      if (typeof type !== "string") return;
      const next = indexConfig({ data_type: type, params: typeof schema === "object" ? schema : undefined });
      setField(request.field_name); setConfig(next);
      setStopLanguages(typeof next.stopwords === "object" ? (next.stopwords.languages ?? []).join(", ") : ""); setCustomStopwords(typeof next.stopwords === "object" ? (next.stopwords.custom ?? []).join(", ") : "");
    } catch { /* 不完整输入不会覆盖最后一份可用表单配置。 */ }
  }
  /** 只读取少量 Payload，用于建议字段路径；不读取向量或写入数据。 */
  async function loadSamples() {
    const turn = ++sampleTicket.current; setSampling(true); setError(null);
    const form = latestForm.current;
    try {
      const response = await db.request(profile.id, "POST", db.collectionPath(collection) + "/points/scroll", db.pretty({ limit: 8, with_payload: true, with_vector: false }));
      if (turn !== sampleTicket.current) return;
      const fields = payloadSamples(db.result<{ points: db.Point[] }>(response).points.map((p) => p.payload ?? {}));
      setSamples(fields);
      if (!schema[field] && fields.has(field) && !json && latestForm.current.field === form.field && latestForm.current.config === form.config && latestForm.current.json === form.json) setConfig(indexConfig({ data_type: suggestIndex(fields.get(field)) }));
    } catch (reason) { if (turn === sampleTicket.current) setError(db.databaseError(reason)); }
    finally { if (turn === sampleTicket.current) setSampling(false); }
  }
  /** 复选框共享本地化名称，避免高级设置使用不同控件样式。 */
  function checkbox(key: string, label: Parameters<typeof t>[0], fallback = false) {
    return <label className="check"><input type="checkbox" checked={typeof config[key] === "boolean" ? config[key] as boolean : fallback} onChange={(e) => patch(key, e.target.checked)} />{t(label)}</label>;
  }
  /** 删除和新建分别确认，避免悄悄移除现有索引。 */
  async function mutate(name?: string) {
    if (profile.readOnly || busy) return;
    setBusy(true); setSaved(false); setError(null);
    try {
      if (!name) {
        const request = parse(body) as { field_name?: unknown };
        if (request.field_name !== field || !field.trim()) throw new Error(t("schemaInvalid"));
      }
      if (!await confirmMutation({ action: t(name ? "deleteIndex" : schema[field] ? "rebuildIndex" : "createIndex"), consequence: !name && schema[field] ? "rebuildIndexEffect" : undefined, details: { name: profile.name, target: collection, indexField: name ?? field }, body: name ? null : body })) return;
      if (!name && schema[field]) await db.request(profile.id, "DELETE", db.collectionPath(collection) + "/index/" + encodeURIComponent(field) + "?wait=true");
      await db.request(profile.id, name ? "DELETE" : "PUT", db.collectionPath(collection) + "/index" + (name ? "/" + encodeURIComponent(name) : "") + "?wait=true", name ? null : body);
      setSaved(true); refresh();
    } catch (reason) { setError(db.databaseError(reason)); } finally { setBusy(false); }
  }
  const contents = <div className="index-manager">
    <div className="analysis-table"><table><thead><tr><th><span className="field-title">{t("fieldPath")}<HelpTip t={t} title={t("indexManager")}>{t("indexHelp")}</HelpTip></span></th><th>{t("indexType")}</th><th>{t("indexedPoints")}</th><th>{t("operation")}</th></tr></thead>
      <tbody>{Object.entries(schema).map(([key, value]) => <tr key={key}><td className="mono">{key}</td><td>{fieldType(value)}</td>
        <td>{db.pointId((value as { points?: unknown }).points) || "—"}</td><td><div className="action-row">
          <button disabled={busy || profile.readOnly} onClick={() => choose(key)}>{t("configure")}</button>
          <button className="danger" disabled={busy || profile.readOnly} onClick={() => void mutate(key)}>{t("deleteIndex")}</button>
        </div></td></tr>)}
        {!Object.keys(schema).length && <tr><td colSpan={4}>{t("indexNoFields")}</td></tr>}
      </tbody></table></div>
    {!profile.readOnly && <form onSubmit={(e) => { e.preventDefault(); void mutate(); }}>
      <fieldset disabled={busy}><div className="field-actions index-field-actions">
        <label>{t("fieldPath")}<input required list={fieldsId} value={field} onChange={(e) => choose(e.target.value)} placeholder="category" />
          <datalist id={fieldsId}>{[...new Set([...Object.keys(schema), ...samples.keys()])].map((name) => <option key={name} value={name} />)}</datalist></label>
        <label>{t("indexType")}<select value={type} onChange={(e) => { setConfig(indexConfig({ data_type: e.target.value })); setJson(null); }}>
          {["keyword", "integer", "float", "bool", "geo", "text", "datetime", "uuid"].map((v) => <option key={v}>{v}</option>)}</select></label>
        <button type="button" disabled={sampling} onClick={() => void loadSamples()}>{t(sampling ? "loading" : "indexSuggestFields")}</button>
      </div><div className="index-options">
        {checkbox("on_disk", "indexDisk")}
        {["keyword", "uuid"].includes(type) && checkbox("is_tenant", "indexTenant")}
        {["integer", "float", "datetime"].includes(type) && checkbox("is_principal", "indexPrincipal")}
        {type === "keyword" && checkbox("prefix", "indexPrefix")}
        {type === "integer" && <>{checkbox("lookup", "indexLookup", true)}{checkbox("range", "indexRange", true)}</>}
        {type === "text" && <>
          {checkbox("lowercase", "indexLowercase", true)}{checkbox("phrase_matching", "indexPhrase")}{checkbox("ascii_folding", "indexAscii")}
        </>}
      </div>
      {type === "text" && <div className="form-grid index-text-options">
        <label>{t("indexTokenizer")}<select value={config.tokenizer ?? "word"} onChange={(e) => patch("tokenizer", e.target.value)}>{["word", "whitespace", "prefix", "multilingual"].map((v) => <option key={v}>{v}</option>)}</select></label>
        <label>{t("indexStemmer")}<select value={config.stemmer?.type === "snowball" ? config.stemmer.language : ""} onChange={(e) => patch("stemmer", e.target.value ? { type: "snowball", language: e.target.value } : undefined)}>
          <option value="">{t("none")}</option>{api.schemas.SnowballLanguage.enum.map((language) => <option key={language}>{language}</option>)}</select></label>
        <label>{t("indexStopwords")}<select value={typeof config.stopwords === "string" ? config.stopwords : config.stopwords ? "custom" : ""} onChange={(e) => { patch("stopwords", e.target.value === "custom" ? { languages: [], custom: [] } : e.target.value || undefined); setStopLanguages(""); setCustomStopwords(""); }}>
          <option value="">{t("none")}</option><option value="custom">{t("indexCustomStopwords")}</option>{api.schemas.Language.enum.map((language) => <option key={language}>{language}</option>)}</select></label>
        {["min_token_len", "max_token_len"].map((key) => <label key={key}>{t(key === "min_token_len" ? "indexMinToken" : "indexMaxToken")}<input type="number" min={0} step={1} value={String(config[key] ?? "")} onChange={(e) => patch(key, e.target.value === "" ? undefined : Number(e.target.value))} /></label>)}
        {config.stopwords && typeof config.stopwords === "object" && <>
          <label>{t("indexStopLanguages")}<input value={stopLanguages} placeholder="english, chinese" onChange={(e) => { setStopLanguages(e.target.value); patch("stopwords", { ...config.stopwords as object, languages: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) }); }} /></label>
          <label>{t("indexCustomStopwords")}<input value={customStopwords} placeholder="example, sample" onChange={(e) => { setCustomStopwords(e.target.value); patch("stopwords", { ...config.stopwords as object, custom: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) }); }} /></label>
        </>}
      </div>}
      <details onToggle={(e) => setAdvanced(e.currentTarget.open)}><summary>{t("indexRequestPreview")}</summary>{advanced && <JsonEditor value={body} onChange={changeJson} operation="create_field_index" t={t} />}</details>
      {!json && !validIndex(config) && <p className="error" role="alert">{t("indexInvalidOptions")}</p>}
      <div className="action-row"><span className="spacer" /><span className="field-title"><HelpTip t={t} title={t("indexManager")}>{t(schema[field] ? "indexExisting" : "indexAdvancedHelp")}</HelpTip><button className="primary" disabled={busy || !field.trim() || !json && !validIndex(config)}>{t(schema[field] ? "rebuildIndex" : "create")}</button></span></div>
      </fieldset>
    </form>}
    <ErrorNotice error={error} t={t} /><p className="operation-feedback" role="status">{saved ? t("indexSaved") : ""}</p>{confirmation}
  </div>;
  return close ? <Dialog title={t("indexManager")} close={close} busy={busy} t={t}>{contents}</Dialog> : contents;
}
