import { preferences } from "./client-storage.ts";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { BookMarked, Pencil, Plus, Trash2, X } from "lucide-react";
import type { Translate } from "./i18n";
import { presetBody, queryModes, readRequest, type QueryMode, type Template } from "./query-model";
import { pretty } from "./database";

/** 与旧版共用存储键。模板只包含本机的名称、查询类型和请求正文。 */
const storageKey = "qdrant.queryTemplates";

/** 兼容旧版模板。遇到损坏的数据时保留磁盘原文，阻止后续编辑覆盖它。 */
function readTemplates(): Template[] {
  const items: unknown = JSON.parse(preferences.getItem(storageKey) ?? "[]");
  if (!Array.isArray(items) || !items.every((item) => item && typeof item.name === "string" && Object.hasOwn(queryModes, item.mode) && typeof item.body === "string")) {
    throw new Error("Invalid query template list");
  }
  return items;
}

/** 工作区和管理页共享同一份本地模板列表。 */
export interface TemplateLibrary {
  /** 已保存的模板，按原有顺序显示。 */ items: Template[];
  /** original 是正在编辑的原名，省略时创建新模板。 */ save: (item: Template, original?: string) => void;
  /** 删除指定名称的模板。 */ remove: (name: string) => void;
}

/** 成功写入后再更新界面，其他窗口的修改通过 storage 事件同步。 */
export function useTemplateLibrary(t: Translate): TemplateLibrary {
  const [items, setItems] = useState<Template[]>(() => { try { return readTemplates(); } catch { return []; } });
  useEffect(() => {
    /** 接收其他窗口保存的模板，当前窗口直接使用写入成功后的值。 */
    function sync(event: StorageEvent) {
      if (event.key !== storageKey && event.key !== null) return;
      try { setItems(readTemplates()); } catch { /* 保留最近一次有效的列表。 */ }
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  /** 存储空间不足时由调用方显示错误，列表仍使用上次写入的内容。 */
  function write(next: Template[]) { preferences.setItem(storageKey, JSON.stringify(next)); setItems(next); }
  return { items, save(item, original) {
    const entries = readTemplates();
    if (entries.some((entry) => entry.name === item.name && entry.name !== original)) throw new Error(t("templateDuplicate"));
    const index = entries.findIndex((entry) => entry.name === original);
    if (original !== undefined && index < 0) throw new Error(t("templateMissing"));
    if (index < 0) entries.push(item); else entries[index] = item;
    write(entries);
  }, remove(name) { write(readTemplates().filter((entry) => entry.name !== name)); } };
}

/** 模板编辑器。查询页仅需命名，管理页可以同时修改类型和正文。 */
export function TemplateDialog({ initial, nameOnly = false, existing = [], t, onSave, close }: {
  /** 打开窗口时的模板草稿。 */ initial: Template;
  /** 只编辑名称，用于保存当前查询。 */ nameOnly?: boolean;
  /** 从查询页保存时，据此提示同名模板将被更新。 */ existing?: Template[];
  /** 当前语言。 */ t: Translate;
  /** 校验通过后写入模板；失败时保留草稿。 */ onSave: (item: Template) => void;
  /** 放弃修改并返回。 */ close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(initial);
  const [issue, setIssue] = useState("");
  const [bodyEdited, setBodyEdited] = useState(!!initial.name);
  const replacing = nameOnly && existing.some((item) => item.name === draft.name.trim());
  useEffect(() => { ref.current?.showModal(); }, []);
  /** 验证名称、请求形状并提交，保留用户输入的 JSON 精度和排版。 */
  function submit(event: FormEvent) {
    event.preventDefault();
    try {
      const name = draft.name.trim();
      if (!name) throw new Error(t("templateNameRequired"));
      let request;
      try { request = readRequest(draft.body); } catch { throw new Error(t("templateBodyInvalid")); }
      if (draft.mode === "queryBatch" && !Array.isArray(request.searches)) throw new Error(t("batchArrayRequired"));
      onSave({ ...draft, name });
      close();
    } catch (reason) { setIssue(reason instanceof Error ? reason.message : String(reason)); }
  }
  return <dialog className="connection-dialog template-dialog" ref={ref} aria-labelledby="template-dialog-title"
    onCancel={(e) => { e.preventDefault(); close(); }}>
    <header className="dialog-heading"><h2 id="template-dialog-title">{t(nameOnly ? "saveCurrentTemplate" : initial.name ? "editTemplate" : "newTemplate")}</h2>
      <button className="icon-button" onClick={close} aria-label={t("close")}><X size={16}/></button></header>
    <form onSubmit={submit} className="form-grid">
      <label className="wide">{t("templateName")}<input autoFocus required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })}/></label>
      {!nameOnly && <><label className="wide">{t("queryMode")}<select value={draft.mode} onChange={(e) => {
        const mode = e.target.value as QueryMode;
        setDraft({ ...draft, mode, body: bodyEdited ? draft.body : pretty(presetBody(mode, [], undefined, 1)) });
      }}>{(Object.keys(queryModes) as QueryMode[]).map((mode) => <option key={mode} value={mode}>{t(mode)}</option>)}</select></label>
      <label className="wide">{t("jsonBody")}<textarea className="code" rows={9} required value={draft.body} spellCheck={false}
        onChange={(e) => { setBodyEdited(true); setDraft({ ...draft, body: e.target.value }); }}/></label></>}
      {replacing && <p className="wide muted" role="status">{t("replaceTemplateHint")}</p>}
      {issue && <p role="alert" className="wide notice error">{issue}</p>}
      <div className="wide action-row"><span className="spacer"/><button type="button" onClick={close}>{t("cancel")}</button><button className="primary">{t(replacing ? "updateTemplate" : "save")}</button></div>
    </form>
  </dialog>;
}

/** 从集合的向量查询页打开，维护各连接共享的本地模板。 */
export function TemplateManager({ library, t }: {
  /** 所有连接共享的本地模板。 */ library: TemplateLibrary;
  /** 当前语言。 */ t: Translate;
}) {
  const [editing, setEditing] = useState<Template | null>(null);
  const [deleting, setDeleting] = useState<Template | null>(null);
  const [issue, setIssue] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const confirmation = useRef<HTMLDialogElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => { if (deleting) confirmation.current?.showModal(); }, [deleting]);
  return <section className="template-workspace" aria-labelledby="template-heading">
    <header className="template-heading">
      <div className="action-row"><h1 id="template-heading" ref={heading} tabIndex={-1}>{t("templates")}</h1><span className="spacer"/>
        <button className="primary" onClick={() => setEditing({ name: "", mode: "standardQuery", body: pretty({ query: 1, limit: 10, with_payload: true }) })}>
          <Plus size={16}/>{t("newTemplate")}</button></div></header>
    <div className="template-list">
      {library.items.length === 0 ? <div className="query-placeholder"><BookMarked size={24}/><p>{t("emptyTemplates")}</p></div> :
        <table><thead><tr><th>{t("templateName")}</th><th>{t("queryMode")}</th><th>{t("operation")}</th></tr></thead><tbody>
          {library.items.map((item) => <tr key={item.name}><td>{item.name}</td><td>{t(item.mode)}</td><td><div className="action-row">
            <button className="icon-button" aria-label={t("editTemplate") + " · " + item.name} title={t("edit")} onClick={() => setEditing(item)}><Pencil size={15}/></button>
            <button className="icon-button danger" aria-label={t("deleteTemplate") + " · " + item.name} title={t("deleteTemplate")} onClick={() => { setIssue(""); setDeleting(item); }}><Trash2 size={15}/></button>
          </div></td></tr>)}</tbody></table>}
    </div>
    {editing && <TemplateDialog initial={editing} t={t} close={() => setEditing(null)} onSave={(item) => library.save(item, editing.name || undefined)} />}
    {deleting && <dialog ref={confirmation} className="connection-dialog" aria-labelledby="delete-template-title" onCancel={() => setDeleting(null)}>
      <h2 id="delete-template-title">{t("confirmTemplateDelete", { name: deleting.name })}</h2>
      {issue && <p role="alert" className="notice error">{issue}</p>}
      <div className="action-row"><span className="spacer"/><button autoFocus onClick={() => setDeleting(null)}>{t("cancel")}</button>
        <button className="primary danger" onClick={() => { try { library.remove(deleting.name); setDeleting(null); } catch (e) { setIssue(String(e)); } }}>{t("deleteTemplate")}</button></div>
    </dialog>}
  </section>;
}
