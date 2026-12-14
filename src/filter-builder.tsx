import { HelpTip } from "./help-tip";
import { useId, useMemo, useRef, useState } from "react";
import { isLosslessNumber } from "lossless-json";
import { ListPlus, Plus, Trash2 } from "lucide-react";
import { Dialog } from "./dialog";
import { JsonEditor } from "./json-editor";
import type { Translate } from "./i18n";
import * as db from "./database";
import { buildFilter, compactFilter, decodeFilter, emptyRule, readFilter, type FilterGroup, type FilterOperator, type FilterRule, type FilterValueType } from "./filter-model";
export { appendFilter, matchCondition } from "./filter-model";

/** 可视化编辑已有筛选；复杂条件使用完整 JSON，不隐藏或丢弃已有内容。 */
export function FilterBuilder({ t, original, fields, close, apply, initialView = "form" }: {
  /** 当前语言。 */ t: Translate;
  /** 完整筛选草稿。 */ original: string;
  /** 已读取记录中的字段与历史字段，不依赖当前结果是否为空。 */ fields: string[];
  /** 取消时保留原草稿。 */ close: () => void;
  /** 用完整新筛选替换列表条件，空串表示清空。 */ apply: (value: string) => void;
  /** JSON 按钮直接打开编辑器。 */ initialView?: "form" | "json";
}) {
  const [initial] = useState(() => {
    try { return { form: decodeFilter(original), raw: db.pretty(readFilter(original)) }; }
    catch { return { form: null, raw: original }; }
  });
  const [view, setView] = useState<"form" | "json">(initialView === "json" || !initial.form ? "json" : "form");
  const [group, setGroup] = useState<FilterGroup>(initial.form?.group ?? "must");
  const [rules, setRules] = useState<FilterRule[]>(initial.form?.rules.length ? initial.form.rules : [emptyRule()]);
  const [raw, setRaw] = useState(initial.raw), [conversionError, setConversionError] = useState("");
  const nextId = useRef(Math.max(0, ...rules.map((rule) => rule.id)) + 1);
  const listId = useId();
  const preview = useMemo(() => {
    try {
      const text = view === "json" ? compactFilter(raw) : buildFilter(group, rules);
      return { text, error: "", formatted: db.pretty(readFilter(text)) };
    } catch { return { text: null, error: t(view === "json" ? "invalidFilterJson" : "invalidFilterRule"), formatted: "" }; }
  }, [rules, group, raw, view, t]);
  /** 切换编辑方式前先检查完整转换，不将无法转换的部分藏在旧条件中。 */
  function changeView(next: "form" | "json") {
    if (next === view) return;
    if (next === "json") {
      if (preview.text === null) { setConversionError(preview.error); return; }
      setRaw(preview.formatted); setView(next); setConversionError(""); return;
    }
    try {
      const form = decodeFilter(raw);
      if (!form) { setConversionError(t("complexFilterJson")); return; }
      setGroup(form.group); setRules(form.rules); nextId.current = form.rules.length + 1;
      setView(next); setConversionError("");
    } catch { setConversionError(t("invalidFilterJson")); }
  }
  function update(index: number, patch: Partial<FilterRule>) {
    setRules((current) => current.map((rule, i) => i === index ? { ...rule, ...patch } : rule));
    setConversionError("");
  }
  return <Dialog title={t("filterBuilder")} t={t} close={close}>
    <div className="filter-builder-toolbar">
      <div className="view-switch" role="group" aria-label={t("mode")}>
        <button type="button" aria-pressed={view === "form"} onClick={() => changeView("form")}>{t("form")}</button>
        <button type="button" aria-pressed={view === "json"} onClick={() => changeView("json")}>{t("json")}</button>
      </div><HelpTip t={t} title={t("filterBuilder")}>{t("filterHelp")}</HelpTip>
    </div>
    {view === "json" ? <JsonEditor value={raw} onChange={(value) => { setRaw(value); setConversionError(""); }} t={t} /> : <>
      <datalist id={listId}>{fields.map((field) => <option key={field}>{field}</option>)}</datalist>
      <label>{t("filterLogic")}<select className="filter-group" value={group} onChange={(event) => setGroup(event.target.value as FilterGroup)}>
        <option value="must">{t("allConditions")}</option><option value="should">{t("anyConditions")}</option><option value="must_not">{t("excludeConditions")}</option>
      </select></label>
      <div className="rule-list">{rules.map((rule, index) => <fieldset className="vector-row" key={rule.id}><legend>{index + 1}</legend>
        <div className="form-grid">
          <label>{t("fieldPath")}<input list={listId} value={rule.key} onChange={(event) => update(index, { key: event.target.value })} /></label>
          <label>{t("conditionOperator")}<select value={rule.op} onChange={(event) => {
            const op = event.target.value as FilterOperator;
            update(index, { op, type: ["greaterEqual", "lessEqual", "greaterThan", "lessThan"].includes(op) ? "number" : op === "containsText" ? "text" : rule.type });
          }}>
            {(["equals", "containsText", "greaterEqual", "lessEqual", "greaterThan", "lessThan", "isEmpty", "isNull"] as const).map((value) => <option key={value} value={value}>{t(value)}</option>)}
          </select></label>
          {!["isEmpty", "isNull"].includes(rule.op) && <>
            <label>{t("valueType")}<select value={rule.type} disabled={rule.op !== "equals"} onChange={(event) => {
              const type = event.target.value as FilterValueType; update(index, { type, value: type === "boolean" ? "true" : "" });
            }}><option value="text">{t("textValue")}</option><option value="number">{t("numberValue")}</option><option value="boolean">{t("booleanValue")}</option></select></label>
            <label>{t("conditionValue")}{rule.type === "boolean" ? <select value={rule.value} onChange={(event) => update(index, { value: event.target.value })}><option>true</option><option>false</option></select> :
              <input value={rule.value} onChange={(event) => update(index, { value: event.target.value })} />}</label>
          </>}
        </div><div className="action-row"><span className="spacer" /><button type="button" onClick={() => setRules((current) => current.filter((_, i) => i !== index))}><Trash2 size={14} />{t("removeRow")}</button></div>
      </fieldset>)}</div>
      <div className="action-row"><button type="button" onClick={() => setRules((current) => [...current, emptyRule(nextId.current++)])}><Plus size={14} />{t("addCondition")}</button></div>
    </>}
    <details className="filter-preview"><summary>{t("configPreview")}</summary><pre className="output">{preview.formatted || preview.error}</pre></details>
    {conversionError && <p className="notice error" role="alert">{conversionError}</p>}
    <footer><button type="button" disabled={!original.trim() && !rules.length} onClick={() => apply("")}>{t("clearFilter")}</button><span className="spacer" />
      <button type="button" onClick={close}>{t("cancel")}</button><button type="button" className="primary" disabled={preview.text === null}
        onClick={() => { if (preview.text !== null) apply(preview.text); }}>{t("useFilter")}</button></footer>
  </Dialog>;
}

/** 对单个 Point 展示可直接使用的标量字段，按需展开对象和数组。 */
export function PayloadFields({ payload, filter, index, t }: {
  /** 服务端原始 Payload。 */ payload: unknown;
  /** 点击值后追加精确条件。 */ filter?: (key: string, value: unknown) => void;
  /** 创建字段索引入口。 */ index?: (key: string) => void;
  /** 当前语言。 */ t: Translate;
}) {
  const [visible, setVisible] = useState(new Map<string, number>());
  /** 显示路径使用真实下标，筛选和建索引路径继续使用 Qdrant 的 [] 通配语义。 */
  function walk(value: unknown, path: string, displayPath: string, label: string, depth: number): React.ReactNode {
    if (value && typeof value === "object" && !isLosslessNumber(value)) {
      const array = Array.isArray(value);
      const entries = Object.entries(value);
      const limit = visible.get(displayPath) ?? 80;
      return <details className="payload-node" open={depth < 1}>
        <summary title={displayPath || undefined}><strong className="payload-key">{label}</strong>
          {array && <span className="payload-array-type">{t("payloadArrayCount", { count: value.length })}</span>}</summary>
        <div className="payload-tree">{entries.slice(0, limit).map(([key, val]) => {
          const field = /^[A-Za-z_][\w-]*$/.test(key) ? key : JSON.stringify(key);
          const next = array ? path + "[]" : (path ? path + "." : "") + field;
          const display = array ? displayPath + "[" + key + "]" : (displayPath ? displayPath + "." : "") + field;
          return <div key={key}>{walk(val, next, display, array ? "[" + key + "]" : key, depth + 1)}</div>;
        })}
          {entries.length > limit && <button type="button" className="payload-show-more" onClick={() => setVisible((counts) => new Map(counts).set(displayPath, limit + 80))}>
            {t("payloadShowMore", { count: Math.min(80, entries.length - limit) })}</button>}
        </div>
      </details>;
    }
    return <div className="payload-field"><code title={displayPath}>{label}</code><button type="button" title={filter ? t("filterField") + " · " + displayPath : undefined} disabled={!filter} onClick={() => filter?.(path, value)}>
      {db.pretty(value)}</button>{index && <button type="button" className="icon-button payload-index-action" aria-label={t("createIndex") + " · " + path} title={t("createIndex") + " · " + path} onClick={() => index(path)}><ListPlus size={14} aria-hidden="true" /></button>}</div>;
  }
  return <div className="payload-tree-root">{walk(payload, "", "", t("payload"), 0)}</div>;
}
