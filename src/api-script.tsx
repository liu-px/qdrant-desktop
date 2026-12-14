import { preferences } from "./client-storage.ts";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import { parse } from "lossless-json";
import { Copy, Play } from "lucide-react";
import * as db from "./database";
import { ErrorNotice, type WorkspaceProps } from "./desktop";
import { documentPath, documentRequests, requestSnippet } from "./http-document";
import { readDocuments, type ApiDocuments } from "./api-documents";
import { useApiHistory } from "./api-history";
import { HttpEditor } from "./http-editor";
import { useMutationConfirmation } from "./mutation-confirmation";
import { HelpTip } from "./help-tip";
import { Dialog } from "./dialog";
import api from "./qdrant-api-1.20.2.json";

/** 一次文档请求的结果，包含失败结果并保留原始响应。 */
interface ScriptResult {
  /** 文档中的序号。 */ index: number;
  /** 执行时的真实端点。 */ endpoint: string;
  /** 成功响应。 */ response?: db.Response;
  /** 失败的本地化错误。 */ error?: db.DatabaseError;
}

/** 多请求工作台；文档和历史按连接保存，发送前固定当前集合。 */
export function ApiScript({ profile, collection, t }: WorkspaceProps) {
  const [library, setLibrary] = useState<ApiDocuments>(() => readDocuments(profile.id, t("apiDefaultDocument")));
  const active = library.documents.find((item) => item.id === library.active) ?? library.documents[0]!;
  const [storageError, setStorageError] = useState(false), [busy, setBusy] = useState(false);
  const [results, setResults] = useState<ScriptResult[]>([]), [issue, setIssue] = useState<db.DatabaseError | null>(null);
  const [selectedResult, setSelectedResult] = useState(0), [selectedRequest, setSelectedRequest] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false), [nameDialog, setNameDialog] = useState<"new" | "rename" | null>(null), [name, setName] = useState("");
  const [split, setSplit] = useState(() => Math.max(25, Math.min(75, Number(preferences.getItem("qdrant.api.split")) || 50)));
  const [stacked, setStacked] = useState(() => preferences.getItem("qdrant.api.stacked") === "true");
  const [snippet, setSnippet] = useState("");
  const ticket = useRef(0), executing = useRef(false), workspace = useRef<HTMLDivElement>(null);
  const { history, setHistory, storageFailed } = useApiHistory(profile.id);
  const { confirmation, confirmMutation } = useMutationConfirmation(t, profile.id + ":" + collection);
  useEffect(() => {
    setBusy(false); setIssue(null); setResults([]);
    return () => { ticket.current++; executing.current = false; };
  }, [profile.id, collection]);
  const snippets = [
    { id: "list", name: t("listCollections"), text: "GET /collections" },
    { id: "info", name: t("collectionDetails"), text: "GET /collections/{collection_name}" },
    { id: "scroll", name: t("browsePoints"), text: 'POST /collections/{collection_name}/points/scroll\n{"limit":20,"with_payload":true,"with_vector":false}' },
    { id: "count", name: t("countPoints"), text: 'POST /collections/{collection_name}/points/count\n{"exact":true}' },
    { id: "matrix", name: t("distribution"), text: 'POST /collections/{collection_name}/points/search/matrix/offsets\n{"sample":1000,"limit":15}' },
  ];
  let requests: ReturnType<typeof documentRequests> = [], parseIssue = "";
  try { requests = documentRequests(active.text); } catch (reason) { parseIssue = String(reason); }
  const currentResult = results[selectedResult] ?? results[0];
  const responseBody = useMemo(() => {
    const body = currentResult?.response?.body;
    if (!body || body.length > 128000) return body ?? "";
    try { return db.pretty(parse(body)); } catch { return body; }
  }, [currentResult?.response?.body]);
  /** 每次编辑立即写入本地；配额不足时保留草稿并显示提示。 */
  function saveLibrary(value: ApiDocuments) {
    setLibrary(value);
    try { preferences.setItem("qdrant.api.documents.v1." + profile.id, JSON.stringify(value)); setStorageError(false); }
    catch { setStorageError(true); }
  }
  function change(text: string) { saveLibrary({ ...library, documents: library.documents.map((item) => item.id === active.id ? { ...item, text } : item) }); }
  function insert(text: string) { change(active.text.trim() + (active.text.trim() ? "\n\n###\n" : "") + text); }
  /** 调整只影响两个面板比例；标题、工具栏和页面外框尺寸保持不变。 */
  function changeSplit(value: number) {
    const next = Math.max(25, Math.min(75, value)); setSplit(next);
    try { preferences.setItem("qdrant.api.split", String(next)); } catch { setStorageError(true); }
  }
  /** 先检查整组请求，再逐条执行；失败或取消后停止提交后续请求。 */
  async function execute(index?: number) {
    if (executing.current) return;
    executing.current = true; setBusy(true); setIssue(null);
    const turn = ++ticket.current;
    try {
      const all = documentRequests(active.text), chosen = index === undefined ? all : all.filter((request) => request.index === index);
      if (!chosen.length) throw new SyntaxError(t("apiEmptyDocument"));
      const prepared = [];
      for (const request of chosen) {
        const path = documentPath(request.path, collection);
        if (request.body) parse(request.body);
        const definition = api.operations.find((operation) => operation.method === request.method && new RegExp("^" + operation.path.split("/").map((segment) => /^\{.+\}$/.test(segment) ? "[^/]+" : segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("/") + "$").test(path.split("?")[0]!));
        if (definition?.multipart) throw new SyntaxError(t("multipartHelp"));
        if (definition) await invoke("validate_api_request", { operation: definition.id, body: request.body || null });
        const mutation = request.method === "POST" ? !await invoke<boolean>("is_read_only_post", { id: profile.id, path }) : !["GET", "HEAD"].includes(request.method);
        if (mutation && profile.readOnly) throw { code: "unauthorized", detail: t("readOnly"), outcomeUnknown: false } satisfies db.DatabaseError;
        prepared.push({ ...request, path, mutation });
      }
      if (turn !== ticket.current) return;
      if (prepared.some((request) => request.mutation) && !await confirmMutation({ action: t("apiExecuteDocument"), details: { name: profile.name, target: collection, endpoint: prepared.map((request) => request.method + " " + request.path).join("\n") }, body: active.text })) return;
      if (turn !== ticket.current) return;
      setResults([]); setSelectedResult(0);
      for (const request of prepared) {
        if (turn !== ticket.current) break;
        const entry = { method: request.method, path: request.path, body: request.body, at: new Date().toISOString() };
        try {
          const response = await db.request(profile.id, request.method, request.path, request.body || null);
          setHistory((items) => [{ ...entry, status: response.status }, ...items]);
          if (turn !== ticket.current) return;
          setResults((items) => [...items, { index: request.index, endpoint: request.method + " " + request.path, response }]);
        } catch (reason) {
          setHistory((items) => [{ ...entry, status: 0 }, ...items]);
          if (turn === ticket.current) setResults((items) => [...items, { index: request.index, endpoint: request.method + " " + request.path, error: db.databaseError(reason) }]);
          break;
        }
      }
    } catch (reason) { if (turn === ticket.current) setIssue(db.databaseError(reason)); }
    finally { if (turn === ticket.current) { executing.current = false; setBusy(false); } }
  }
  return <section className="api-script-workspace">
    <div className="field-actions api-library-controls">
      <label>{t("apiDocument")}<select disabled={busy} value={active.id} onChange={(e) => { saveLibrary({ ...library, active: e.target.value }); setSelectedRequest(0); }}>
        {library.documents.map((document) => <option key={document.id} value={document.id}>{document.name}</option>)}</select></label>
      <button type="button" disabled={busy} onClick={() => { setName(""); setNameDialog("new"); }}>{t("new")}</button>
      <button type="button" disabled={busy} onClick={() => { setName(active.name); setNameDialog("rename"); }}>{t("rename")}</button>
      <button type="button" disabled={busy || library.documents.length === 1} onClick={async () => {
        if (!await confirmMutation({ action: t("apiDeleteDocument"), details: { apiDocumentName: active.name } })) return;
        const documents = library.documents.filter((item) => item.id !== active.id); saveLibrary({ active: documents[0]!.id, documents });
      }}>{t("delete")}</button>
      <span className="spacer" /><button type="button" onClick={() => setHistoryOpen(true)}>{t("requestHistory")}</button>
      <button type="button" aria-pressed={stacked} onClick={() => { setStacked(!stacked); try { preferences.setItem("qdrant.api.stacked", String(!stacked)); } catch { setStorageError(true); } }}>{t(stacked ? "apiSideBySide" : "apiStacked")}</button>
    </div>
    {(storageError || storageFailed) && <p role="alert" className="notice error">{t("apiStorageFailed")}</p>}
    <ErrorNotice error={issue} t={t} />
    <div className="api-script-panes" data-stacked={stacked || undefined} ref={workspace} style={{ "--api-split": split + "%" } as CSSProperties}>
      <article className="operation-card api-script-request"><header className="operation-card-heading"><h2 className="field-title">{t("apiDocument")}<HelpTip t={t} title={t("apiDocument")}>{t("apiDocumentHelp")}</HelpTip></h2><span className="spacer" />
        <button type="button" disabled={busy || !requests.length} onClick={() => void execute()}>{t("apiRunAll")}</button>
      </header>
        <div className="api-request-toolbar"><select aria-label={t("apiRequestSelection")} disabled={busy} value={Math.min(selectedRequest, Math.max(0, requests.length - 1))} onChange={(e) => setSelectedRequest(Number(e.target.value))}>
          {requests.map((request) => <option key={request.index} value={request.index}>{request.index + 1}. {request.method} {request.path}</option>)}</select>
          <button type="button" className="primary" disabled={busy || !requests.length} onClick={() => void execute(Math.min(selectedRequest, requests.length - 1))}><Play size={15} />{t("send")}</button>
          {busy && <button type="button" onClick={() => { ticket.current++; executing.current = false; setBusy(false); }}>{t("cancel")}</button>}
        </div>
        <HttpEditor key={active.id} value={active.text} change={change} execute={(index) => void execute(index)} t={t} />
        <div className="api-request-toolbar"><select aria-label={t("apiSnippets")} disabled={busy} value={snippet} onChange={(e) => setSnippet(e.target.value)}><option value="">{t("apiSnippets")}</option>{snippets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
          <button type="button" disabled={busy || !snippet} onClick={() => insert(snippets.find((item) => item.id === snippet)!.text)}>{t("apiInsertSnippet")}</button></div>
        {parseIssue && <p role="alert" className="notice error">{parseIssue}</p>}
      </article>
      <div className="api-pane-divider" role="separator" aria-label={t("apiResizePanels")} aria-orientation="vertical" tabIndex={0} aria-valuemin={25} aria-valuemax={75} aria-valuenow={split}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={(e) => { if (!e.currentTarget.hasPointerCapture(e.pointerId) || stacked) return; const bounds = workspace.current!.getBoundingClientRect(); changeSplit((e.clientX - bounds.left) / bounds.width * 100); }}
        onKeyDown={(e) => { if (["ArrowLeft", "ArrowRight", "Home"].includes(e.key)) { e.preventDefault(); changeSplit(e.key === "Home" ? 50 : split + (e.key === "ArrowRight" ? 2 : -2)); } }} />
      <article className="operation-card api-script-response" aria-busy={busy}><header className="operation-card-heading"><h2>{t("rawResponse")}</h2><span className="spacer" />
        {currentResult?.response && <button type="button" onClick={() => void navigator.clipboard.writeText(currentResult.response!.body).catch((reason) => setIssue(db.databaseError(reason)))}><Copy size={14} />{t("copy")}</button>}
      </header>
        <div className="api-response-picker"><select aria-label={t("apiResultSelection")} value={selectedResult} onChange={(e) => setSelectedResult(Number(e.target.value))} disabled={!results.length}>
          {!results.length && <option>{t("noResponse")}</option>}{results.map((result, index) => <option key={index} value={index}>{result.index + 1}. {result.endpoint}</option>)}</select></div>
        <div className="response-content"><ErrorNotice error={currentResult?.error ?? null} t={t} />{currentResult?.response ? <>
          <p className="response-meta">HTTP {currentResult.response.status} · {currentResult.response.elapsedMs.toFixed(1)} ms</p><pre className="output">{responseBody}</pre>
        </> : !currentResult?.error && <p className="response-empty" role="status">{t(busy ? "responsePending" : "noResponse")}</p>}</div>
      </article>
    </div>
    {nameDialog && <Dialog title={t(nameDialog === "new" ? "apiNewDocument" : "rename")} close={() => setNameDialog(null)} t={t}>
      <form onSubmit={(e) => { e.preventDefault(); if (!name.trim()) return; if (nameDialog === "new") { const id = crypto.randomUUID(); saveLibrary({ active: id, documents: [...library.documents, { id, name: name.trim(), text: "GET /collections" }] }); } else saveLibrary({ ...library, documents: library.documents.map((item) => item.id === active.id ? { ...item, name: name.trim() } : item) }); setNameDialog(null); }}>
        <label>{t("apiDocumentName")}<input autoFocus required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></label><footer className="action-row"><span className="spacer" /><button type="button" onClick={() => setNameDialog(null)}>{t("cancel")}</button><button className="primary">{t("save")}</button></footer>
      </form>
    </Dialog>}
    {historyOpen && <Dialog title={t("requestHistory")} close={() => setHistoryOpen(false)} t={t}>
      <div className="analysis-table"><table><thead><tr><th>{t("apiHistoryTime")}</th><th>{t("endpoint")}</th><th>HTTP</th><th>{t("operation")}</th></tr></thead><tbody>{history.map((item, index) => <tr key={index}><td>{new Date(item.at).toLocaleString()}</td><td className="mono">{item.method} {item.path}</td><td>{item.status || t("failedLabel")}</td><td><button type="button" disabled={busy} onClick={() => { insert(requestSnippet(item.method, item.path, item.body)); setHistoryOpen(false); }}>{t("apiInsertSnippet")}</button></td></tr>)}</tbody></table></div><footer><button type="button" onClick={() => setHistory([])}>{t("clearHistory")}</button><button type="button" onClick={() => setHistoryOpen(false)}>{t("close")}</button></footer>
    </Dialog>}{confirmation}
  </section>;
}
