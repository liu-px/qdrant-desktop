import { stringify } from "lossless-json";
import type { ReactNode } from "react";
import type { Message, Translate } from "./i18n";
import { fieldValue, type FieldEdit, type QueryMode } from "./query-model";
import { sampleVector, type VectorField } from "./query-vectors";

/** 按当前查询类型展示其参数。表单和 JSON 编辑器使用同一份请求。 */
interface QueryFieldsProps {
  /** 决定要呈现的参数与请求形状。 */ mode: QueryMode;
  /** 从预设、模板或 JSON 编辑器读取的原始对象。 */ request: Record<string, unknown>;
  /** 正在编辑的局部字段，包括尚未完成的 JSON。 */ edits: Record<string, FieldEdit>;
  /** 写入一次表单编辑；选向量名称时可同时替换自动示例。 */ change: (changes: Record<string, FieldEdit>) => void;
  /** 当前集合的向量字段。 */ fields: VectorField[];
  /** 使用集合配置生成的初始示例可跟随向量字段切换。 */ generated: boolean;
  /** 当前批量查询的子项下标。 */ index: number;
  /** 切换所编辑的子查询。 */ selectIndex: (index: number) => void;
  /** 新增或删除当前子查询。 */ resizeBatch: (add: boolean) => void;
  /** 与向量输入关联的维度提示及校验消息。 */ dimensionNote: ReactNode;
  /** 当前请求中的显式向量是否与配置维度不符。 */ invalidDimension: boolean;
  /** 当前语言。 */ t: Translate;
}

/** 向量、Point ID、分组、推荐及多阶段查询的参数输入。 */
export function QueryFields({ mode, request, edits, change, fields, generated, index, selectIndex, resizeBatch, dimensionNote, invalidDimension, t }: QueryFieldsProps) {
  const batch = mode === "queryBatch";
  const searches = Array.isArray(request.searches) ? request.searches : [];
  const prefix = batch ? `searches.${index}.` : "";
  const path = (key: string) => prefix + key;
  /** 仅将当前字段投影为可编辑文本，未编辑的参数仍来自请求原文。 */
  function value(key: string, format: FieldEdit["format"]) {
    const edited = edits[path(key)];
    if (edited) return edited.text;
    const raw = fieldValue(request, path(key));
    if (raw === undefined || raw === null) return "";
    return format === "text" ? String(raw) : stringify(raw) ?? "";
  }
  /** 创建单个具名输入框，复合参数使用无损 JSON，名称和全文检索词使用普通文本。 */
  function control(key: string, label: Message, kind: "json" | "text" | "number" = "json", required = false) {
    const format = kind === "text" ? "text" : "json";
    const props = { name: path(key), required, value: value(key, format),
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => change({ [path(key)]: { text: event.target.value, format } }) };
    const wide = kind !== "number" && !(key === "filter" && !showUsing);
    return <label className={wide ? "wide" : undefined}>{t(label)}
      {kind === "json" && key !== "filter" ? <textarea {...props} id={key === "query" ? "query-data" : undefined}
        aria-invalid={key === "query" ? invalidDimension : undefined} aria-describedby={key === "query" ? "query-dimensions" : undefined}
        spellCheck={false} rows={key === "query" ? 3 : 2} className="code" />
        : <input {...props} className={kind === "json" ? "mono" : undefined} type={kind === "number" ? "number" : "text"}
          min={kind === "number" ? 1 : undefined} max={mode === "standardQuery" && key === "limit" && generated ? 1000 : undefined}
          placeholder={key === "filter" ? '{"must": []}' : undefined} />}</label>;
  }
  const using = value("using", "text");
  /** 只替换程序生成的向量；手写向量、模板和从 JSON 导入的值保持不变。 */
  function changeUsing(name: string) {
    const changes: Record<string, FieldEdit> = { [path("using")]: { text: name, format: "text" } };
    const queryKey = path("query");
    if ((mode === "standardQuery" || mode === "queryGroups" || batch) && ((generated && !edits[queryKey]) || edits[queryKey]?.example)) {
      changes[queryKey] = { text: stringify(sampleVector(fields.find((f) => f.name === name))) ?? "", format: "json", example: true };
    }
    change(changes);
  }
  const showUsing = fields.length !== 1 || fields[0]?.name !== "" || !!using || mode === "bm25";
  return <div className="form-grid query-fields">
    {batch && <div className="wide batch-tools"><label>{t("batchItem")}<select value={searches.length ? index : ""} onChange={(e) => selectIndex(Number(e.target.value))}>
      {!searches.length && <option value="">—</option>}{searches.map((_, i) => <option key={i} value={i}>{t("batchItemNumber", { n: i + 1 })}</option>)}</select></label>
      <button type="button" onClick={() => resizeBatch(true)}>{t("addBatchItem")}</button>
      <button type="button" disabled={searches.length < 2} onClick={() => resizeBatch(false)}>{t("removeBatchItem")}</button></div>}
    {(!batch || searches.length > 0) && <>
      {dimensionNote}
      {(mode === "standardQuery" || batch || mode === "queryGroups" || mode === "rerank") && control("query", "queryInput", "json", generated)}
      {mode === "queryGroups" && <>{control("group_by", "groupField", "text", true)}{control("group_size", "groupSize", "number")}</>}
      {mode === "recommended" && <>{control("query.recommend.positive", "positiveExamples")}{control("query.recommend.negative", "negativeExamples")}</>}
      {mode === "discover" && <>{control("query.discover.target", "discoveryTarget")}{control("query.discover.context", "discoveryContext")}</>}
      {mode === "bm25" && control("query.text", "searchText", "text", true)}
      {(mode === "rerank" || mode === "hybrid" || mode === "formula") && control("prefetch", "prefetchSteps")}
      {mode === "formula" && control("query.formula", "scoreFormula")}
      {mode === "hybrid" && (typeof fieldValue(request, "query.fusion") === "string" ?
        <label>{t("fusionMethod")}<select name="query.fusion" value={value("query.fusion", "text")}
          onChange={(e) => change({ "query.fusion": { text: e.target.value, format: "text" } })}>
          {[...new Set(["rrf", "dbsf", value("query.fusion","text")])].map((item) => <option key={item} value={item}>{item.toUpperCase()}</option>)}</select></label>
        : control("query", "fusionMethod"))}
      {showUsing && <label>{t("queryVectorField")}{fields.length && (fields.some((f) => f.name === using) || !using) && mode !== "bm25"
        ? <select name={path("using")} value={using} onChange={(e) => changeUsing(e.target.value)}>
          {!fields.some((f) => !f.name) && !using && <option value="">—</option>}
          {fields.map((f) => <option key={f.name} value={f.name}>{f.name || t("defaultVector")}</option>)}</select>
        : <input name={path("using")} value={using} onChange={(e) => changeUsing(e.target.value)} />}</label>}
      {control("limit", "topK", "number")}{control("filter", "filter")}
    </>}
  </div>;
}
