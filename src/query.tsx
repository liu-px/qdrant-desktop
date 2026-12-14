import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { BookmarkPlus, Search } from "lucide-react";
import * as db from "./database";
import { ErrorNotice, type WorkspaceProps } from "./desktop";
import { ExecuteButton } from "./execute-button";
import { useCollectionInfo } from "./collection-overview";
import { useSwitchRead } from "./workspace-switch";
import { QueryFields } from "./query-fields";
import { TemplateDialog, type TemplateLibrary } from "./query-templates";
import { editedBody, fieldValue, presetBody, queryModes, readRequest, type FieldEdit, type QueryMode, type Template } from "./query-model";
import { PointDetails, PointTable } from "./points";
import { collectionVectors, dimensionMismatch, type VectorField } from "./query-vectors";
import { QueryComparison, QueryPager, readRun, rowsPerPage, type QueryRun } from "./query-comparison";

/** 每种查询类型各自保留编辑中的正文，切换类型时复用原来的草稿。 */
interface QueryDraft {
  /** 已载入的模板或从 JSON 编辑器转入表单的原文。 */ base?: string;
  /** 正在 JSON 编辑器内输入的文本，可以暂时不完整。 */ raw?: string;
  /** 表单对原文的局部修改。 */ edits?: Record<string, FieldEdit>;
  /** 本次草稿载入或保存的模板名称。 */ template?: string;
  /** 批量查询中正在编辑的子项。 */ index?: number;
}

/** 切换集合时沿用编辑器输入，响应与对比基准留在各自的集合。 */
export interface QuerySession {
  /** 当前查询类型。 */ mode: QueryMode;
  /** 表单或原始请求编辑方式。 */ editor: "form" | "json";
  /** 用户按查询类型编辑的草稿。 */ drafts: Partial<Record<QueryMode, QueryDraft>>;
  /** 最近一次成功查询的类型和原始请求，用于在新集合刷新同一查询。 */
  submitted?: { /** 已执行的查询类型。 */ mode: QueryMode; /** 实际发送的 JSON。 */ body: string };
}

/** 将常用查询编辑器、原始请求、模板和两次结果对比放在同一个工作区。 */
export function QueryView({ profile, collection, t, serverVersion, library, session, visible, openGraph }: WorkspaceProps & {
  /** 使用命中 Point 和查询所用向量字段打开近邻图。 */ openGraph:(id:string,field?:string)=>void;
  /** 与查询模板管理页同步的本地模板列表。 */ library: TemplateLibrary;
  /** 此查询标签的输入，跨连接或集合切换保留。 */ session: RefObject<QuerySession | null>;
  /** 查询面板可见时才自动重新执行已提交的查询。 */ visible: boolean;
}) {
  const [saving, setSaving] = useState<Template | null>(null);
  const [drafts, setDrafts] = useState(() => session.current?.drafts ?? {});
  const [mode, setMode] = useState<QueryMode>(() => session.current?.mode ?? "standardQuery");
  const [editor, setEditor] = useState<QuerySession["editor"]>(() => session.current?.editor ?? "form");
  const submitted = useRef(session.current?.submitted);
  const pending = useRef(submitted.current);
  const mounted = useRef(false);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useLayoutEffect(() => {
    session.current = { drafts, mode, editor, submitted: submitted.current };
  }, [drafts, mode, editor, session]);
  const [reload, setReload] = useState(0);
  const meta = useCollectionInfo(profile.id, collection, reload);
  const params = meta.info?.config?.params;
  const fields = useMemo(() => params && typeof params === "object" && !Array.isArray(params) ? collectionVectors(params) : [], [params]);
  const configState = meta.loading ? "loading" : meta.error || !params ? "error" : "ready";
  const draft = drafts[mode];
  const base = useMemo(() => draft?.base ?? db.pretty(presetBody(mode, fields, fields[0])), [draft?.base, mode, fields]);
  const request = useMemo(() => readRequest(base), [base]);
  const form = useMemo(() => {
    try { return { body: editedBody(base, draft?.edits ?? {}) }; }
    catch (reason) { return { error: db.databaseError(reason) }; }
  }, [base, draft?.edits]);
  const body = editor === "json" ? draft?.raw ?? form.body ?? base : form.body ?? "";
  const index = draft?.index ?? 0;
  const usingKey = mode === "queryBatch" ? `searches.${index}.using` : "using";
  const using = draft?.edits?.[usingKey]?.text ?? fieldValue(request, usingKey) ?? "";
  const field = fields.find((entry) => entry.name === using);
  const mismatch = useMemo(() => {
    try {
      // 维度检查只看数组长度。实际提交仍使用下方的无损 JSON 解析。
      return dimensionMismatch(JSON.parse(body), fields);
    } catch { return undefined; }
  }, [body, fields]);
  const [major, minor] = serverVersion?.split(".").map(Number) ?? [];
  const hasBm25 = major === undefined || major > 1 || (major === 1 && (minor ?? 0) >= 20);
  const canRepeat = visible && configState === "ready" && !mismatch && (!form.error || editor === "json")
    && mode === submitted.current?.mode && body === submitted.current.body && (hasBm25 || (mode !== "bm25" && mode !== "rerank"));
  /** 首屏重查和手动执行共用相同的读取方式及响应解析。 */
  async function readQuery() {
    const response = editor === "form" && mode === "standardQuery"
      ? await db.interactiveRead(profile.id, collection, "query", body)
      : await db.request(profile.id, "POST", `${db.collectionPath(collection)}/points/${queryModes[mode]}`, body);
    return readRun(mode, body, response);
  }
  const { initial: repeated } = useSwitchRead("submitted-query", readQuery, canRepeat);
  const [run, setRun] = useState<QueryRun | null>(repeated?.data ?? null);
  const [previous, setPrevious] = useState<QueryRun | null>(null);
  const [selected, setSelected] = useState<db.Point | null>(null);
  const [resultView, setResultView] = useState<"points" | "compare" | "rawResponse">("points");
  const [pageIndex, setPageIndex] = useState(0);
  const [error, setError] = useState<db.DatabaseError | null>(repeated?.error ?? null);
  const [busy, setBusy] = useState(false);
  const resultViewport = useRef<HTMLDivElement>(null);
  const lastPointButton = useRef<HTMLElement | null>(null);
  const details = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { resultViewport.current?.scrollTo(0, 0); }, [run, resultView, pageIndex]);
  useEffect(() => { if (selected) details.current?.querySelector("button")?.focus({ preventScroll: true }); }, [selected]);

  /** 更新指定类型的草稿，其他查询类型的输入保持可用。 */
  function update(patch: QueryDraft, target = mode) {
    setDrafts((all) => ({ ...all, [target]: { ...all[target], ...patch } }));
  }

  /** 进入表单前验证 JSON；带有扩展参数的原始正文作为表单底稿保留。 */
  function enterForm(raw: string, target: QueryMode) {
    try { readRequest(raw); }
    catch { setError({ code: "invalid_input", detail: t("templateBodyInvalid"), outcomeUnknown: false }); return false; }
    update({ base: raw, raw: undefined, edits: undefined, index: 0 }, target);
    return true;
  }

  /** 编辑方式独立于请求类型，仅在能无损转换当前输入时切换。 */
  function changeEditor(value: "form" | "json") {
    if (value === "form" && draft?.raw !== undefined && !enterForm(draft.raw, mode)) return;
    if (value === "json" && form.error) { setError(form.error); return; }
    setError(null);
    setEditor(value);
  }

  /** 查询类型只决定参数和接口，编辑方式始终由用户选择。 */
  function changeMode(value: QueryMode) {
    const raw = drafts[value]?.raw;
    if (editor === "form" && raw !== undefined) {
      // 其他类型未写完的 JSON 留给原编辑器；本次仍可打开该类型最后有效的表单。
      try { readRequest(raw); update({ base: raw, raw: undefined, edits: undefined, index: 0 }, value); } catch { /* 保留两个草稿。 */ }
    }
    setMode(value);
    setError(null);
  }

  /** 修改批量查询的条目数，先提交当前子项的字段，再更新数组和选中项。 */
  function resizeBatch(add: boolean) {
    if (!form.body) { setError(form.error ?? null); return; }
    const next = readRequest(form.body);
    const searches = Array.isArray(next.searches) ? [...next.searches] : [];
    if (add) searches.push(presetBody("standardQuery", fields, fields[0]));
    else searches.splice(index, 1);
    update({ base: db.pretty({ ...next, searches }), edits: undefined, index: add ? searches.length - 1 : Math.min(index, searches.length - 1) });
    setError(null);
  }

  /** 提交查询。只有成功时才替换当前结果和对比基准。 */
  async function execute() {
    if (busy || mismatch) return;
    pending.current = undefined;
    setBusy(true);
    setError(null);
    try {
      if (editor === "form" && form.error) throw form.error;
      const requestBody = body;
      const next = await readQuery();
      if (!mounted.current) return;
      submitted.current = { mode, body: requestBody };
      if (session.current) session.current.submitted = submitted.current;
      setPrevious(run);
      setRun(next);
      setSelected(null);
      setPageIndex(0);
    } catch (reason) { setError(db.databaseError(reason)); }
    finally { setBusy(false); }
  }

  /** 查询页保存当前编辑器的请求，名称在对话框中填写。 */
  function saveCurrent() {
    if (editor === "form" && form.error) { setError(form.error); return; }
    try { readRequest(body); }
    catch { setError({ code: "invalid_input", detail: t("templateBodyInvalid"), outcomeUnknown: false }); return; }
    setError(null);
    setSaving({ name: library.items.some((item) => item.name === draft?.template) ? draft?.template ?? "" : "", mode, body });
  }

  /** 选择模板后回填对应的查询类型及字段，由用户点击执行。 */
  function loadTemplate(name: string) {
    const item = library.items.find((entry) => entry.name === name);
    if (!item) { update({ template: undefined }); return; }
    try { readRequest(item.body); }
    catch { setError({ code: "invalid_input", detail: t("templateBodyInvalid"), outcomeUnknown: false }); return; }
    setDrafts((all) => ({ ...all, [item.mode]: { base: item.body, template: item.name } }));
    setMode(item.mode);
    setError(null);
  }

  // 等新集合的字段加载完再重读。未提交的修改和不匹配的向量留在编辑器中。
  useEffect(() => {
    const last = pending.current;
    if (!visible || configState !== "ready" || !last) return;
    pending.current = undefined;
    if (!repeated && canRepeat) {
      void execute();
    }
  }, [visible, configState, mode, body, mismatch, hasBm25]);
  /** 稠密向量显示长度，多向量显示每行长度，稀疏向量说明可变维度。 */
  const dimensionLabel = (entry: VectorField) => entry.size === null ? t("sparseDimensions")
    : t(entry.multi ? "rowDimensions" : "vectorDimensions", { count: entry.size });
  const hint = configState === "loading" ? t("loadingDimensions") : configState === "error" ? t("unknownDimensions")
    : !fields.length ? t("noVectorFields") : editor === "form" && field ? dimensionLabel(field)
    : fields.map((entry) => [entry.name, dimensionLabel(entry)].filter(Boolean).join(" · ")).join(" / ");

  const dimensionNote = <div className="wide dimension-note" id="query-dimensions" role="status">{hint}
    {configState === "error" && <button type="button" className="quiet-button" onClick={() => setReload((n) => n + 1)}>{t("retry")}</button>}
    {mismatch && <p id="query-dimension-error" className="dimension-error">{t("dimensionMismatch", mismatch)}</p>}</div>;

  const start = pageIndex * rowsPerPage;

  return <section className="panel query-panel">
    <section className="query-card" aria-labelledby="query-editor-heading">
      <header className="query-card-header"><h2 id="query-editor-heading">{t("queryEditor")}</h2>
        <ExecuteButton t={t} busy={busy} form="vector-query" disabled={!!mismatch} />
      </header>
      <div className="query-editor-scroll">
        <form id="vector-query" className="query-form" onSubmit={(event) => { event.preventDefault(); void execute(); }}>
          <div className="query-modes">
            <label>{t("mode")}<select value={editor} onChange={(event) => changeEditor(event.target.value as typeof editor)}>
              <option value="form">{t("form")}</option><option value="json">{t("json")}</option>
            </select></label>
            <label>{t("queryMode")}<select value={mode} onChange={(event) => changeMode(event.target.value as QueryMode)}>
              {(Object.keys(queryModes) as QueryMode[]).map((key) => {
                const unavailable = !hasBm25 && (key === "bm25" || key === "rerank");
                return <option value={key} key={key} disabled={unavailable}>{t(key)}{unavailable ? ` · ${t("requires120")}` : ""}</option>;
              })}
            </select></label>
          </div>
          {editor === "form" ? <QueryFields mode={mode} request={request} edits={draft?.edits ?? {}} fields={fields}
            generated={draft?.base === undefined} index={index} selectIndex={(i) => update({ index: i })} resizeBatch={resizeBatch}
            dimensionNote={dimensionNote} invalidDimension={!!mismatch} t={t} change={(changes) => update({ raw: undefined, edits: { ...draft?.edits, ...changes } })} />
            : <div className="query-input"><label htmlFor="query-data">{t("jsonBody")}</label>{dimensionNote}
              <textarea id="query-data" className="code" rows={8} required spellCheck={false} aria-invalid={!!mismatch}
                aria-describedby="query-dimensions" value={body} onChange={(e) => update({ raw: e.target.value })}/></div>}
        </form>
        <ErrorNotice error={error} t={t} />
        <div className="query-template-actions">
          <label>{t("templates")}<select aria-label={t("chooseTemplate")} value={library.items.find((item) => item.name === draft?.template && item.body === body)?.name ?? ""}
            onChange={(e) => loadTemplate(e.target.value)}><option value="">{t("chooseTemplate")}</option>
            {library.items.map((item) => <option key={item.name} title={item.name} value={item.name}>{item.name}</option>)}</select></label>
          <button onClick={saveCurrent}><BookmarkPlus size={15}/>{t("saveCurrentTemplate")}</button>
        </div>
        {saving && <TemplateDialog initial={saving} nameOnly existing={library.items} t={t} close={() => setSaving(null)}
          onSave={(item) => { library.save(item, library.items.find((entry) => entry.name === item.name)?.name); update({ template: item.name }); }}/>}
      </div>
    </section>
    <section className="query-card" aria-labelledby="query-results-heading">
      <header className="query-card-header"><div className="query-result-title"><h2 id="query-results-heading">{t("queryResults")}</h2>
        {run && resultView !== "compare" && <span className="muted" role="status">{t("resultCount", { count: run.points.length })} · {t("duration", { ms: run.response.elapsedMs })}</span>}</div>
        {run && <select value={resultView} aria-label={t("resultView")} onChange={(event) => {
          setResultView(event.target.value as typeof resultView); setSelected(null); setPageIndex(0);
        }}>
          <option value="points">{t("resultTable")}</option><option value="compare">{t("compareView")}</option><option value="rawResponse">{t("rawResponse")}</option>
        </select>}
      </header>
      {resultView === "compare" && run ? <QueryComparison previous={previous} current={run} page={pageIndex} setPage={setPageIndex} busy={busy} t={t} /> :
      <div ref={resultViewport} hidden={!!selected} className="query-output" role="region" aria-label={t("queryResults")} tabIndex={0} aria-busy={busy}>
        {!run ? <div className="query-placeholder"><Search size={23} aria-hidden="true" /><p>{t("runToViewResults")}</p></div>
          : resultView === "rawResponse" ? <pre className="query-response">{run.response.body}</pre>
          : <PointTable vectorSource={{ profileId: profile.id, collection }} points={run.points.slice(start, start + rowsPerPage)} onSelect={(point) => { lastPointButton.current = document.activeElement as HTMLElement; setSelected(point); }} scores t={t} />}
      </div>}
      {selected && <div className="query-detail" ref={details}><PointDetails key={db.pointId(selected.id)} profile={profile} collection={collection}
        t={t} point={selected} openGraph={id=>openGraph(id,run?.lists.find(list=>list.points.includes(selected))?.using)} close={() => { setSelected(null); requestAnimationFrame(() => lastPointButton.current?.focus({ preventScroll: true })); }} /></div>}
      {!selected && run && resultView === "points" && <QueryPager index={pageIndex} count={run.points.length} setIndex={setPageIndex} t={t} />}
    </section>
  </section>;
}
