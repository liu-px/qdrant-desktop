import { HelpTip } from "./help-tip";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Braces, Copy, RefreshCw, Terminal } from "lucide-react";
import { parse } from "lossless-json";
import * as db from "./database";
import { ErrorNotice, type WorkspaceProps } from "./desktop";
import type { Message } from "./i18n";
import { useMutationConfirmation } from "./mutation-confirmation";
import { ClusterTables } from "./cluster-tables";
import { Dialog } from "./dialog";
import { CollectionFields } from "./collection-fields";
import { JsonEditor } from "./json-editor";
import { ExecuteButton } from "./execute-button";
import apiCatalog from "./qdrant-api-1.20.2.json";
import { apiExampleTruncation, apiPathExamples, apiRequestExample, formatApiExample, vectorExampleOperations } from "./api-examples";
import { collectionVectors, type VectorField } from "./query-vectors";
import { useApiHistory } from "./api-history";

/** 需要显示在侧栏中的实例级工作区。 */
export type OperationArea = "manage" | "snapshots" | "cluster" | "api" | "tasks";

/** 页面可编辑的操作定义，样例直接映射到 Qdrant 的 JSON 请求。 */
interface Operation {
  /** 操作名称对应的语言键。 */
  label: Message;
  /** 发往 Qdrant 的 HTTP 动词。 */
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** 包含可选 `{collection}` 和 `{argument}` 的请求路径。 */
  path: string;
  /** 供编辑的初始 JSON，缺省表示没有正文。 */
  body?: unknown;
  /** 需要独立输入的路径段名称。 */
  argument?: Message;
  /** 对服务端有写入影响，发送前要求确认。 */
  mutation?: boolean;
}

/** 集合管理、Point 操作、快照和集群对应的公开 API。 */
const operations: Record<"manage" | "cluster", Operation[]> = {
  manage: [
    { label: "createCollection", method: "PUT", path: "/collections/{collection}", body: { vectors: { size: 3, distance: "Cosine" } }, mutation: true },
    { label: "vectorCollection", method: "PUT", path: "/collections/{collection}", body: {
      vectors: { dense: { size: 384, distance: "Cosine", datatype: "turbo16" } },
      sparse_vectors: { sparse: { index: { on_disk: true } } },
      hnsw_config: { m: 16, ef_construct: 128 }, shard_number: 1, replication_factor: 1,
    }, mutation: true },
    { label: "multiCollection", method: "PUT", path: "/collections/{collection}", body: {
      vectors: { tokens: { size: 128, distance: "Cosine", multivector_config: { comparator: "max_sim" } } },
    }, mutation: true },
    { label: "updateCollection", method: "PATCH", path: "/collections/{collection}", body: { optimizers_config: { indexing_threshold: 20000 } }, mutation: true },
    { label: "deleteCollection", method: "DELETE", path: "/collections/{collection}", mutation: true },
    { label: "aliases", method: "GET", path: "/aliases" },
    { label: "editAliases", method: "POST", path: "/collections/aliases", body: { actions: [{ create_alias: { collection_name: "", alias_name: "" } }] }, mutation: true },
    { label: "createIndex", method: "PUT", path: "/collections/{collection}/index?wait=true", body: { field_name: "category", field_schema: "keyword" }, mutation: true },
    { label: "bm25Index", method: "PUT", path: "/collections/{collection}/index?wait=true", body: { field_name: "title", field_schema: { type: "text", scoring: { type: "bm25" } } }, mutation: true },
    { label: "nestedIndex", method: "PUT", path: "/collections/{collection}/index?wait=true", body: { field_name: "diet[].food", field_schema: "keyword" }, mutation: true },
    { label: "deleteIndex", method: "DELETE", path: "/collections/{collection}/index/{argument}?wait=true", argument: "indexField", mutation: true },
    { label: "upsertPoints", method: "PUT", path: "/collections/{collection}/points?wait=true", body: { points: [{ id: 1, vector: [0, 1, 0], payload: {} }] }, mutation: true },
    { label: "deletePoints", method: "POST", path: "/collections/{collection}/points/delete?wait=true", body: { points: [] }, mutation: true },
    { label: "setPayload", method: "POST", path: "/collections/{collection}/points/payload?wait=true", body: { payload: {}, points: [] }, mutation: true },
    { label: "overwritePayload", method: "PUT", path: "/collections/{collection}/points/payload?wait=true", body: { payload: {}, points: [] }, mutation: true },
    { label: "deletePayload", method: "POST", path: "/collections/{collection}/points/payload/delete?wait=true", body: { keys: [], points: [] }, mutation: true },
    { label: "clearPayload", method: "POST", path: "/collections/{collection}/points/payload/clear?wait=true", body: { points: [] }, mutation: true },
    { label: "updateVectors", method: "PUT", path: "/collections/{collection}/points/vectors?wait=true", body: { points: [] }, mutation: true },
    { label: "deleteVectors", method: "POST", path: "/collections/{collection}/points/vectors/delete?wait=true", body: { vector: [], points: [] }, mutation: true },
    { label: "countPoints", method: "POST", path: "/collections/{collection}/points/count", body: { exact: true } },
    { label: "facet", method: "POST", path: "/collections/{collection}/facet", body: { key: "category", limit: 10 } },
  ],
  cluster: [
    { label: "clusterStatus", method: "GET", path: "/cluster" },
    { label: "collectionCluster", method: "GET", path: "/collections/{collection}/cluster" },
    { label: "updateCluster", method: "POST", path: "/collections/{collection}/cluster", body: { replicate_shard: { shard_id: 0, from_peer_id: 0, to_peer_id: 0 } }, mutation: true },
    { label: "listShardKeys", method: "GET", path: "/collections/{collection}/shards" },
    { label: "createShardKey", method: "PUT", path: "/collections/{collection}/shards", body: { shard_key: "", shards_number: 1, replication_factor: 1 }, mutation: true },
    { label: "deleteShardKey", method: "POST", path: "/collections/{collection}/shards/delete", body: { shard_key: "" }, mutation: true },
    { label: "telemetry", method: "GET", path: "/telemetry" },
    { label: "metrics", method: "GET", path: "/metrics" },
    { label: "ready", method: "GET", path: "/readyz" },
    { label: "live", method: "GET", path: "/livez" },
    { label: "health", method: "GET", path: "/healthz" },
  ],
};

/** 实例级页面需要能在集合变更后刷新侧栏。 */
interface OperationProps extends WorkspaceProps {
  /** 在数据管理创建标签中选择创建操作。 */ initialCreate?: boolean;
  /** 当前打开的实例级功能。 */
  area: Exclude<OperationArea, "tasks" | "snapshots">;
  /** 当前连接上可选的集合，与侧栏使用同一份清单。 */
  collections: string[];
  /** 集合清单正在加载，刷新期间保留已有选项。 */
  listing: boolean;
  /** 重新读取集合清单，可传入服务端刚刚确认创建的集合名称。 */
  refresh: (created?: string) => Promise<void>;
}

/** 识别自定义路径中的已有集合，保留路径尾部及查询参数的原文。 */
function collectionSuffix(route: string, collections: string[]): string | null {
  const match = /^\/collections\/([^/?#]+)([/?#].*)?$/.exec(route);
  if (!match?.[1] || route.split(/[?#]/, 1)[0] === "/collections/aliases") return null;
  try { return collections.includes(decodeURIComponent(match[1])) ? match[2] ?? "" : null; }
  catch { return null; }
}

/** 显示预设操作和 REST 控制台，切换资源时保留当前操作与请求草稿。 */
export function OperationView({ area, profile, collection, collections, listing, t, refresh, serverVersion, initialCreate }: OperationProps) {
  const choices = area === "api" ? [] : operations[area];
  const [selected, setSelected] = useState(() => profile.readOnly ? Math.max(0, choices.findIndex((item) => !item.mutation)) : initialCreate === false ? Math.max(0, choices.findIndex((v) => v.label === "aliases")) : 0);
  const operation = choices[selected];
  const [target, setTarget] = useState<string | null>(collection || null);
  const [newName, setNewName] = useState("");
  const createPreset = operation?.method === "PUT" && operation.path === "/collections/{collection}";
  const pickTarget = area === "manage" && !createPreset && operation?.path.includes("{collection}");
  const collectionName = createPreset ? newName.trim() : target ?? collection;
  const missingTarget = pickTarget && !collections.includes(collectionName);
  const [argument, setArgument] = useState("");
  const [method, setMethod] = useState("GET");
  const scope = `${profile.id}:${collection}`;
  const [customPath, setCustomPath] = useState<{
    /** 编辑时的连接和侧栏集合。 */ scope: string;
    /** 用户填写的完整相对路径。 */ route: string;
    /** 已有集合名称后的路径和参数，全局路径为 null。 */ suffix: string | null;
  }>({ scope, route: "/collections", suffix: null });
  const { suffix } = customPath;
  const customCollection = suffix !== null && !(method === "PUT" && !suffix.startsWith("/"));
  const path = !customCollection || customPath.scope === scope ? customPath.route
    : `/collections/${encodeURIComponent(collection) || "{collection_name}"}${suffix}`;
  const [body, setBody] = useState(db.pretty(operation?.body));
  const [bodyMissing, setBodyMissing] = useState(false);
  const [response, setResponse] = useState<db.Response | null>(null);
  const [error, setError] = useState<db.DatabaseError | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef<symbol | null>(null);
  const [copied, setCopied] = useState(false);
  const [apiId, setApiId] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const { history, setHistory, storageFailed } = useApiHistory(profile.id);
  const [parameters, setParameters] = useState<Record<string, string>>({});
  const api = apiCatalog.operations.find((item) => item.id === apiId);
  // API 目标集合只来自侧栏；请求表单中的参数不能覆盖该资源。
  const fixedApiCollection = !!api?.path.includes("{collection_name}");
  const missingApiCollection = fixedApiCollection && !collection;
  const generatedExample = useRef<string | null>(null);
  const [exampleConfig, setExampleConfig] = useState<{ /** 配置所属资源。 */ scope: string; /** 实际向量字段。 */ fields: VectorField[]; /** 配置读取错误。 */ error: db.DatabaseError | null } | null>(null);
  const [exampleRevision, setExampleRevision] = useState(0);
  const exampleContext = useMemo(() => ({ collection, fields: exampleConfig?.scope === scope ? exampleConfig.fields : undefined }), [collection, scope, exampleConfig]);
  const waitingExample = area === "api" && !!collection && exampleConfig?.scope !== scope;
  const exampleError = exampleConfig?.scope === scope ? exampleConfig.error : null;
  const blockedExample = generatedExample.current === apiId && vectorExampleOperations.has(apiId) && (waitingExample || !!exampleError);
  const usesCollection = operation ? !createPreset && operation.path.includes("{collection}")
    : api ? fixedApiCollection : customCollection;
  const requestScope = usesCollection ? scope : profile.id;
  const { confirmMutation, confirmation } = useMutationConfirmation(t, requestScope);
  const has120 = serverVersion === undefined || Number(serverVersion.split(".")[0]) > 1 || Number(serverVersion.split(".")[1]) >= 20;
  // 集合参数固定引用侧栏；其他参数和手动编辑过的正文属于用户草稿。
  useLayoutEffect(() => {
    setTarget(collection || null);
    if (customCollection && customPath.scope !== scope && collection) setCustomPath({ scope, route: path, suffix });
  }, [scope]);
  useEffect(() => {
    if (area !== "api" || !collection) return;
    let alive = true;
    setExampleConfig(null);
    db.request(profile.id, "GET", db.collectionPath(collection)).then((response) => {
      const info = db.result<{ config?: { params?: unknown } }>(response);
      const fields = collectionVectors(info.config?.params);
      if (alive) setExampleConfig({ scope, fields, error: null });
    }).catch((reason) => { if (alive) setExampleConfig({ scope, fields: [], error: db.databaseError(reason) }); });
    return () => { alive = false; };
  }, [area, scope, exampleRevision]);
  // 仅重建尚未编辑的示例，维度读取完成和切换资源都不能覆盖用户输入。
  useEffect(() => {
    if (apiId && generatedExample.current === apiId) setBody(formatApiExample(apiRequestExample(apiId, exampleContext)));
  }, [apiId, exampleContext]);
  useLayoutEffect(() => {
    setResponse(null); setError(null); setBusy(false); setCopied(false); setBodyMissing(false);
    return () => { submitting.current = null; };
  }, [requestScope]);
  useEffect(() => {
    if (area === "manage") setTarget((current) => current && !collections.includes(current) ? "" : current);
  }, [area, collections]);
  useEffect(() => {
    if ((profile.readOnly && operation?.mutation) || (!has120 && (operation?.label === "bm25Index" || operation?.label === "vectorCollection"))) {
      choose(choices.findIndex((item) => !item.mutation));
    }
  }, [profile.readOnly, has120, operation]);
  const responseBody = useMemo(() => {
    if (!response || response.body.length > 128_000) return response?.body ?? "";
    try { return db.pretty(parse(response.body)); }
    catch { return response.body; }
  }, [response]);

  /** 切换操作时重置参数及响应，保留当前目标集合。 */
  function choose(index: number) {
    setSelected(index);
    setArgument("");
    setBody(db.pretty(choices[index]?.body));
    setBodyMissing(false);
    setResponse(null);
    setError(null);
    setCopied(false);
  }

  /** 将可编辑字段放回已知路径。所有路径段都在发送前编码。 */
  function operationPath(value: Operation): string {
    if (missingTarget) throw new SyntaxError(t("chooseTargetCollection"));
    const prefix = value.path.includes("{collection}") ? db.collectionPath(pickTarget ? collectionName : collectionName.trim()) : "";
    if (value.argument && (!argument.trim() || argument === "." || argument === "..")) throw new SyntaxError("Invalid path argument");
    return value.path.replace("/collections/{collection}", () => prefix)
      .replace("{argument}", () => encodeURIComponent(argument.trim()));
  }

  /** 将路径与查询参数编码成可直接提交的 Qdrant 请求路径。 */
  function catalogPath(value: NonNullable<typeof api>): string {
    if (missingApiCollection) throw new SyntaxError(t("chooseTargetCollection"));
    const query = new URLSearchParams();
    const route = value.path.replace(/\{([^}]+)\}/g, (_, param: string) => {
      const field = param === "collection_name" ? collection : parameters[param]?.trim();
      if (!field || field === "." || field === "..") throw new SyntaxError(`Invalid path parameter: ${param}`);
      return encodeURIComponent(field);
    });
    for (const parameter of value.parameters) {
      const input = parameters[parameter.name]?.trim();
      if (parameter.location === "query" && input) query.set(parameter.name, input);
      else if (parameter.location === "query" && parameter.required) throw new SyntaxError(`Missing query parameter: ${parameter.name}`);
    }
    return query.size ? `${route}?${query}` : route;
  }

  /** 参数填写完成时预览实际路径，填写期间显示占位符。 */
  function endpointPreview() {
    try { return operation ? operationPath(operation) : api ? catalogPath(api) : path; }
    catch { return operation?.path ?? api?.path ?? path; }
  }

  /** 确认变更目标后发送请求，并保留对应的状态和正文。 */
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const ticket = Symbol();
    submitting.current = ticket;
    setBusy(true);
    let attempt: { method: string; path: string; body: string } | undefined;
    try {
      if (createPreset && (await db.collections(profile.id)).includes(collectionName)) throw new Error(t("collectionExists"));
      const verb = operation?.method ?? api?.method ?? method;
      const route = operation ? operationPath(operation) : api ? catalogPath(api) : path;
      if (blockedExample) throw new SyntaxError(t("apiExampleConfigPending"));
      // 缩短的示例只说明请求结构，原样执行前明确提示实际所需维度。
      const incomplete = generatedExample.current === apiId ? apiExampleTruncation(apiId, exampleContext) : undefined;
      if (incomplete) throw new SyntaxError(t("dimensionMismatch", incomplete));
      const requestBody = body.trim() || null;
      // 在请求分类、危险确认和网络提交前拦截空正文；Ctrl+Enter 也经过同一入口。
      if (!requestBody && (api?.required || operation?.body !== undefined)) {
        setBodyMissing(true); setResponse(null); setError(null);
        document.querySelector<HTMLTextAreaElement>("#operation-request .json-editor-host textarea")?.focus({ preventScroll: true });
        return;
      }
      const isMutation = operation ? operation.mutation : verb === "POST"
        ? !(await invoke<boolean>("is_read_only_post", { id: profile.id, path: route }))
        : verb !== "GET" && verb !== "HEAD";
      if (api) await invoke("validate_api_request", { operation: api.id, body: requestBody });
      if (submitting.current !== ticket) return;
      if (isMutation && !(await confirmMutation({
        action: operation ? t(operation.label) : api?.id ?? t("customRequest"),
        details: {
          name: profile.name,
          target: operation?.path.includes("{collection}") ? collectionName
            : api?.path.includes("{collection_name}") ? collection : undefined,
          endpoint: `${verb} ${route}`,
        },
        consequence: operation?.label === "deleteCollection" || api?.id === "delete_collection" ? "deleteCollectionEffect"
          : api?.id === "recover_from_snapshot" ? "snapshotRestoreEffect" : undefined,
        body: requestBody,
      }))) return;
      setError(null);
      setCopied(false);
      attempt = { method: verb, path: route, body: requestBody ?? "" };
      const result = await db.request(profile.id, verb, route, requestBody);
      if (createPreset) void refresh(collectionName);
      else if (operation && ["deleteCollection", "editAliases"].includes(operation.label)) void refresh();
      if (submitting.current !== ticket) return;
      setResponse(result);
      if (area === "api") setHistory((items) => [{ method: verb, path: route, body: requestBody ?? "", at: new Date().toISOString(), status: result.status }, ...items].slice(0, 30));
      if (createPreset) setTarget(collectionName);
    } catch (reason) { if (submitting.current === ticket) {
      setResponse(null); setError(db.databaseError(reason));
      if (area === "api" && attempt) {
        const failed = attempt;
        setHistory((items) => [{ ...failed, at: new Date().toISOString(), status: 0 }, ...items].slice(0, 30));
      }
    } }
    finally { if (submitting.current === ticket) { submitting.current = null; setBusy(false); } }
  }

  /** 将完整响应复制到系统剪贴板，失败时保留排障信息。 */
  async function copy() {
    if (!response) return;
    try { await navigator.clipboard.writeText(response.body); setCopied(true); }
    catch (reason) { setError(db.databaseError(reason)); }
  }

  const verb = operation?.method ?? api?.method ?? method;
  return <><section className="panel operation-workbench">
    <article className="operation-card request-card">
      <header className="operation-card-heading"><Terminal size={17} aria-hidden="true" /><h2>{t("requestLabel")}</h2>
        <ExecuteButton t={t} busy={busy} form="operation-request" disabled={(createPreset && !body.trim()) || missingTarget || missingApiCollection || blockedExample || (!operation && !api && customCollection && !collection) || api?.multipart || (profile.readOnly && operation?.mutation)} />
      </header>
      <form id="operation-request" className="operations-form" onSubmit={(event) => void submit(event)}>
        <div className="form-grid operation-fields">
          {operation ? <>
            <label className="wide">{t("operation")}<select disabled={busy} value={selected} onChange={(event) => choose(Number(event.target.value))}>
              {choices.map((item, index) => {
                const unavailable = !has120 && (item.label === "bm25Index" || item.label === "vectorCollection");
                return <option key={item.label} value={index} disabled={unavailable || (item.mutation && profile.readOnly)}>{t(item.label)}{unavailable ? ` · ${t("requires120")}` : ""}</option>;
              })}
            </select></label>
            {pickTarget ? <div className="wide collection-target">
              <label htmlFor="operation-target">{t("target")}</label>
              <div className="collection-target-controls" aria-busy={listing}>
                <select id="operation-target" required disabled={busy || !collections.length} value={missingTarget ? "" : collectionName}
                  onChange={(event) => { setTarget(event.target.value); setResponse(null); setError(null); setCopied(false); }}>
                  <option value="" disabled>{t(listing ? "loading" : collections.length ? "chooseTargetCollection" : "noCollections")}</option>
                  {collections.map((name) => <option key={name} value={name} title={name}>{name}</option>)}
                </select>
                <button type="button" disabled={listing || busy} aria-label={t("refreshCollections")} title={t("refreshCollections")} onClick={() => void refresh()}>
                  <RefreshCw size={15} aria-hidden="true" />
                </button>
              </div>
            </div> : operation.path.includes("{collection}") && <label className={operation.argument ? undefined : "wide"}>{t(createPreset ? "collectionName" : "target")}
              <input required disabled={busy} value={createPreset ? newName : collectionName} onChange={(event) => createPreset ? setNewName(event.target.value) : setTarget(event.target.value)} />
            </label>}
            {operation.argument && <label>{t(operation.argument)}<input required value={argument} onChange={(event) => setArgument(event.target.value)} /></label>}
          </> : <>
            <label className="wide"><span className="field-title">{t("apiCatalog")}{api?.multipart && <HelpTip t={t} title={t("operation")}>{t("multipartHelp")}</HelpTip>}</span><select disabled={busy} value={apiId} onChange={(event) => {
              setApiId(event.target.value);
              generatedExample.current = event.target.value || null;
              setParameters(apiPathExamples(collection));
              setBody(formatApiExample(apiRequestExample(event.target.value, exampleContext)));
              setBodyMissing(false); setResponse(null); setError(null);
            }}>
              <option value="">{t("customRequest")}</option>
              {apiCatalog.operations.map((item) => <option key={item.id} value={item.id}>{item.method} {item.path}</option>)}
            </select></label>
            {api ? <>
              {api.parameters.map((parameter) => <label key={`${parameter.location}:${parameter.name}`}>
                  {parameter.name}<input className="mono" name={parameter.name} readOnly={parameter.name === "collection_name"} disabled={busy && parameter.name !== "collection_name"}
                    title={parameter.name === "collection_name" ? t("apiCurrentCollection") : undefined}
                    required={parameter.required || parameter.location === "path"} value={parameter.name === "collection_name" ? collection : parameters[parameter.name] ?? ""}
                    onChange={(event) => setParameters((current) => ({ ...current, [parameter.name]: event.target.value }))} />
                </label>)}
            </> : <><label>{t("method")}<select value={method} onChange={(event) => setMethod(event.target.value)}>
              {["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].map((verb) => <option key={verb}>{verb}</option>)}
            </select></label>
            <label>{t("path")}<input className="mono" required value={path} onChange={(event) => {
              setCustomPath({ scope, route: event.target.value, suffix: collectionSuffix(event.target.value, collections) });
            }} /></label></>}
          </>}
        </div>
        {(operation || api) && <div className="request-endpoint" aria-label={t("endpoint")}>
          <span className={`http-method${verb === "DELETE" ? " http-delete" : ""}`}>{verb}</span><code>{endpointPreview()}</code>
        </div>}
        {(operation ? operation.body !== undefined : !api || api.schema) && (createPreset ? <CollectionFields key={selected + ":" + profile.id} body={body} change={setBody} t={t} /> :
          <div className="request-json" data-invalid={bodyMissing || undefined}>
            <JsonEditor label={t("jsonBody")} value={body} onChange={(value) => { generatedExample.current = null; setBody(value); setBodyMissing(false); }} operation={apiId} t={t}
              help={<><span>{api ? t("apiRequestExampleHelp") : t("editorHint")}</span>{api && <span>{t("apiShortVectorHelp")}</span>}{api && <span>{t("editorHint")}</span>}{apiId === "batch_update" && <span>{t("batchUpdateHelp")}</span>}</>}
              actions={api?.schema && <button type="button" disabled={busy} onClick={() => {
                generatedExample.current = apiId;
                setBody(formatApiExample(apiRequestExample(apiId, exampleContext))); setBodyMissing(false);
              }}>{t("restoreApiExample")}</button>}
              onExecute={() => document.querySelector<HTMLFormElement>("#operation-request")?.requestSubmit()} />
            {waitingExample && vectorExampleOperations.has(apiId) && <p className="muted" role="status">{t("apiExampleConfigPending")}</p>}
            {exampleError && vectorExampleOperations.has(apiId) && <><ErrorNotice error={exampleError} t={t} /><button type="button" onClick={() => setExampleRevision((value) => value + 1)}>{t("retry")}</button></>}
            {bodyMissing && <p className="request-body-error" role="alert">{t("requestBodyRequired")}</p>}
          </div>)}
      </form>
    </article>
    <article className="operation-card response-card" aria-busy={busy}>
      <header className="operation-card-heading"><Braces size={17} aria-hidden="true" /><h2>{t("rawResponse")}</h2>
        <span className="spacer" />
        {area === "api" && <button type="button" onClick={() => setHistoryOpen(true)}>{t("requestHistory")}</button>}
        {response && <button type="button" className="quiet-button" onClick={() => void copy()}><Copy size={14} aria-hidden="true" />{t(copied ? "copied" : "copy")}</button>}
      </header>
      <div className="response-content">
        {storageFailed && <p role="alert" className="notice error">{t("apiStorageFailed")}</p>}
        <ErrorNotice error={error} t={t} />
        {response && <>
          <p className="response-meta" role="status"><span className="dot online" />{t(busy ? "previousResponseStatus" : "responseStatus", { status: response.status, ms: response.elapsedMs })}</p>
          {(operation?.label === "clusterStatus" || operation?.label === "collectionCluster") && <ClusterTables response={response} t={t} />}
          <pre className="output">{responseBody}</pre>
        </>}
        {!response && !error && <div className="response-empty" role="status"><Braces size={22} aria-hidden="true" />
          <p>{t(busy ? "responsePending" : "noResponse")}</p>
        </div>}
      </div>
    </article>
  </section>
    {historyOpen && <Dialog title={t("requestHistory")} t={t} close={() => setHistoryOpen(false)} help={<HelpTip t={t} title={t("requestHistory")}>{t("historyHelp")}</HelpTip>}>
      <div className="analysis-table"><table><tbody>
        {history.map((item, i) => <tr key={i}><td>{item.at}</td><td className="mono">{item.method} {item.path}</td><td>{item.status ? "HTTP " + item.status : t("failedLabel")}</td>
          <td><button disabled={busy} onClick={() => { generatedExample.current = null; setApiId(""); setMethod(item.method); setCustomPath({ scope, route: item.path, suffix: collectionSuffix(item.path, collections) }); setBody(item.body); setBodyMissing(false); setHistoryOpen(false); }}>{t("loadRequest")}</button></td></tr>)}
        {!history.length && <tr><td>{t("historyEmpty")}</td></tr>}
      </tbody></table></div><footer><button onClick={() => setHistory([])} disabled={!history.length}>{t("clearHistory")}</button><button onClick={() => setHistoryOpen(false)}>{t("close")}</button></footer>
    </Dialog>}{confirmation}</>;
}
