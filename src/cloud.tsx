import { preferences } from "./client-storage.ts";
import { HelpTip } from "./help-tip";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Braces, Cloud, Copy, Eye, EyeOff, KeyRound, Trash2 } from "lucide-react";
import { databaseError, pretty, type DatabaseError, type Response } from "./database";
import { ErrorNotice } from "./desktop";
import { ExecuteButton } from "./execute-button";
import type { Message, Translate } from "./i18n";
import { useMutationConfirmation } from "./mutation-confirmation";
import { parse } from "lossless-json";
import { JsonEditor } from "./json-editor";
import type { CloudAuth } from "./cloud-client";
import { cloudList, type CloudCluster } from "./cloud-client";

/** 分类只整理操作入口，后端操作 ID 保持原样。 */
type CloudGroup = "cloudGroupClusters" | "cloudGroupMonitoring" | "cloudGroupBackups" | "cloudGroupSchedules";
/** 云端管理页面中依次显示的功能分类。 */
const groups: readonly CloudGroup[] = ["cloudGroupClusters", "cloudGroupMonitoring", "cloudGroupBackups", "cloudGroupSchedules"];
/** 账户和资源 ID 均使用标准 UUID，空格在提交时移除。 */
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 页面可执行操作对应的输入约束。 */
interface CloudOption {
  /** 后端操作名与界面语言键。 */
  id: Message;
  /** 此操作所属的功能分类。 */ group: CloudGroup;
  /** 需要 UUID 的路径资源。 */
  resource?: "cloudClusterId" | "cloudResource";
  /** 需要另行填写正文中的集群 ID。 */
  cluster?: boolean;
  /** 应用操作前需要明确确认。 */
  mutation?: boolean;
  /** 会放入正文编辑器的可调参数。 */
  sample?: Record<string, unknown>;
}

/** 仅显示 Rust 管理接口已支持的操作。 */
const options: readonly CloudOption[] = [
  { id: "cloudClusters", group: "cloudGroupClusters" },
  { id: "cloudCluster", group: "cloudGroupClusters", resource: "cloudClusterId" },
  { id: "cloudRestart", group: "cloudGroupClusters", resource: "cloudClusterId", mutation: true },
  { id: "cloudSuspend", group: "cloudGroupClusters", resource: "cloudClusterId", mutation: true },
  { id: "cloudResume", group: "cloudGroupClusters", resource: "cloudClusterId", mutation: true },
  { id: "cloudReleases", group: "cloudGroupClusters" },
  { id: "cloudEvents", group: "cloudGroupMonitoring", resource: "cloudClusterId" },
  { id: "cloudMetrics", group: "cloudGroupMonitoring", resource: "cloudClusterId" },
  { id: "cloudLogs", group: "cloudGroupMonitoring", resource: "cloudClusterId" },
  { id: "cloudAlerts", group: "cloudGroupMonitoring", resource: "cloudClusterId" },
  { id: "cloudBackups", group: "cloudGroupBackups" },
  { id: "cloudCreateBackup", group: "cloudGroupBackups", cluster: true, mutation: true, sample: { backup: {} } },
  { id: "cloudRestoreBackup", group: "cloudGroupBackups", resource: "cloudResource", mutation: true },
  { id: "cloudDeleteBackup", group: "cloudGroupBackups", resource: "cloudResource", mutation: true },
  { id: "cloudRestores", group: "cloudGroupBackups" },
  { id: "cloudSchedules", group: "cloudGroupSchedules" },
  { id: "cloudCreateSchedule", group: "cloudGroupSchedules", cluster: true, mutation: true, sample: { backupSchedule: { schedule: "0 2 * * *", retentionPeriod: "604800s" } } },
  { id: "cloudUpdateSchedule", group: "cloudGroupSchedules", cluster: true, resource: "cloudResource", mutation: true, sample: { backupSchedule: { schedule: "0 2 * * *", retentionPeriod: "604800s" } } },
  { id: "cloudDeleteSchedule", group: "cloudGroupSchedules", resource: "cloudResource", mutation: true },
];

/** 账户与集群操作使用独立工作区，不依赖数据库连接已经打开。 */
export function CloudView({ t, auth, onBusy, clusters = [], selectedCluster = "" }: { /** 当前界面语言。 */ t: Translate; /** 上级 Cloud 工作区提供的账户和临时密钥。 */ auth?: CloudAuth; /** 写入期间锁定上级目标。 */ onBusy?: (busy: boolean) => void; /** 已读取的集群列表。 */ clusters?: CloudCluster[]; /** 上级选择的集群。 */ selectedCluster?: string }) {
  const [account, setAccount] = useState(() => auth?.account ?? preferences.getItem("qdrant.cloudAccount") ?? "");
  const [key, setKey] = useState(auth?.key ?? "");
  const [index, setIndex] = useState(0);
  const [resource, setResource] = useState("");
  const [cluster, setCluster] = useState("");
  const [body, setBody] = useState("");
  const [resources, setResources] = useState<{ id: string; name?: string; clusterId?: string; createdAt?: string }[]>([]), [resourcesLoading, setResourcesLoading] = useState(false), [resourceRevision, setResourceRevision] = useState(0);
  const [pending, setPending] = useState<"request" | "save" | "clear" | null>(null);
  const busy = pending !== null;
  useEffect(() => { onBusy?.(busy); return () => onBusy?.(false); }, [busy, onBusy]);
  const [credentialsOpen, setCredentialsOpen] = useState(true), [revealKey, setRevealKey] = useState(false);
  const [credentialError, setCredentialError] = useState<DatabaseError | null>(null);
  const [copied, setCopied] = useState(false);
  const accountInput = useRef<HTMLInputElement>(null);
  const active = useRef<symbol | null>(null);
  const [error, setError] = useState<DatabaseError | null>(null);
  const [notice, setNotice] = useState<Message | null>(null);
  const [response, setResponse] = useState<Response | null>(null);
  const option = options[index] ?? options[0]!;
  const responseBody = useMemo(() => {
    if (!response || response.body.length > 128_000) return response?.body ?? "";
    try { return pretty(parse(response.body)); } catch { return response.body; }
  }, [response]);
  const { confirmMutation, confirmation } = useMutationConfirmation(t, JSON.stringify([account.trim(), option.id, resource.trim(), cluster.trim()]));
  useEffect(() => () => { active.current = null; }, []);
  useEffect(() => { if (auth) { active.current = null; setPending(null); setAccount(auth.account); setKey(auth.key); setResponse(null); setError(null); } }, [auth?.account, auth?.key]);
  useEffect(() => { setCluster(selectedCluster); if (option.resource === "cloudClusterId") setResource(selectedCluster); }, [selectedCluster, option.id]);
  useEffect(() => {
    let alive = true;
    if (!auth || option.resource !== "cloudResource") { setResources([]); return; }
    setResourcesLoading(true); const operation = option.group === "cloudGroupSchedules" ? "cloudSchedules" : "cloudBackups";
    cloudList<{ id: string; name?: string; clusterId?: string; createdAt?: string }>(auth, operation).then((value) => { if (alive) setResources(value); })
      .catch((reason) => { if (alive) setError(databaseError(reason)); }).finally(() => { if (alive) setResourcesLoading(false); });
    return () => { alive = false; };
  }, [auth?.account, option.id, resourceRevision]);

  /** 账户不合法时展开配置并定位输入框，不把输入错误交给云端。 */
  function validAccount() {
    if (uuid.test(account.trim())) return true;
    setCredentialsOpen(true); setCredentialError({ code: "invalid_input", detail: t("cloudUuidRequired"), outcomeUnknown: false });
    requestAnimationFrame(() => { accountInput.current?.focus({ preventScroll: true }); accountInput.current?.scrollIntoView({ block: "nearest" }); });
    return false;
  }
  /** 切换分类或操作清空结果，避免将上次响应误认为新操作的结果。 */
  function choose(next: number) {
    if (busy || next === index) return;
    setIndex(next); setResource(""); setResources([]); setBody(pretty(options[next]?.sample)); setResponse(null); setError(null); setCopied(false);
  }

  /** 保存或清除当前账户的管理凭据，密钥不会写入浏览器存储。 */
  async function save(value: string) {
    if (active.current || !validAccount()) return;
    const ticket = Symbol(); active.current = ticket;
    setPending(value ? "save" : "clear");
    setCredentialError(null);
    setNotice(null);
    try {
      if (!value && !(await confirmMutation({ action: t("cloudClearKey"), details: { cloudAccount: account.trim() } }))) return;
      await invoke("save_cloud_key", { account: account.trim(), key: value });
      if (active.current !== ticket) return;
      preferences.setItem("qdrant.cloudAccount", account.trim());
      setKey("");
      setNotice(value ? "cloudKeySaved" : "cloudKeyCleared");
    } catch (reason) { if (active.current === ticket) setCredentialError(databaseError(reason)); }
    finally { if (active.current === ticket) { active.current = null; setPending(null); } }
  }

  /** 根据预设合成已确认的目标参数，并发送给 Rust 管理客户端。 */
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current || !validAccount()) return;
    const ticket = Symbol(); active.current = ticket;
    setPending("request");
    setError(null);
    setNotice(null);
    setCopied(false);
    try {
      const accountId = account.trim();
      const resourceId = resource.trim();
      const clusterId = cluster.trim();
      if ((option.resource && !uuid.test(resourceId)) || (option.cluster && !uuid.test(clusterId))) throw new SyntaxError(t("cloudUuidRequired"));
      let requestBody = body.trim() || null;
      if (option.sample) {
        const data = parse(requestBody ?? "{}") as { backup?: Record<string, unknown>; backupSchedule?: Record<string, unknown> };
        const name = option.id === "cloudCreateBackup" ? "backup" : "backupSchedule";
        const fields = data?.[name];
        if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw new SyntaxError(`Expected ${name} object`);
        data[name] = { ...fields, accountId, clusterId, ...(option.resource ? { id: resourceId } : {}) };
        requestBody = pretty(data);
      }
      if (option.mutation && !(await confirmMutation({
        action: t(option.id),
        details: {
          cloudAccount: accountId,
          cloudClusterId: option.cluster ? clusterId : undefined,
          ...(option.resource ? { [option.resource]: resourceId } : {}),
        },
        body: requestBody,
      }))) return;
      const result = await invoke<Response>("cloud_request", {
        request: { account: accountId, operation: option.id, resource: option.resource ? resourceId : null, body: requestBody },
        temporaryKey: key.trim() || null,
      });
      if (active.current !== ticket) return;
      preferences.setItem("qdrant.cloudAccount", accountId);
      setResponse(result);
    } catch (reason) { if (active.current === ticket) { setResponse(null); setError(databaseError(reason)); } }
    finally { if (active.current === ticket) { active.current = null; setPending(null); } }
  }

  /** 复制完整响应，保留服务端 JSON 中的数值原文。 */
  async function copy() {
    if (!response) return;
    try { await navigator.clipboard.writeText(response.body); setCopied(true); }
    catch (reason) { setError(databaseError(reason)); }
  }

  return <section className="panel cloud-workspace">
    {!auth && <details className="cloud-account-panel" open={credentialsOpen} onToggle={(event) => setCredentialsOpen(event.currentTarget.open)}>
      <summary><span className="field-title"><KeyRound size={16} aria-hidden="true" />{t("cloudAccountSettings")}</span>
        <span className="cloud-account-summary mono">{account.trim() || t("cloudAccountNotSet")}</span></summary>
      <div className="cloud-account-body">
        <div className="cloud-credentials">
          <label htmlFor="cloud-account"><span className="field-title">{t("cloudAccount")}<HelpTip t={t} title={t("cloudAccount")}>{t("cloudAccountHelp")}</HelpTip></span>
            <input id="cloud-account" ref={accountInput} disabled={busy} className="mono" placeholder="00000000-0000-0000-0000-000000000000" value={account} onChange={(event) => {
              setAccount(event.target.value); setKey(""); setNotice(null); setCredentialError(null); setResponse(null); setError(null); setCopied(false);
            }} /></label>
          <label htmlFor="cloud-key"><span className="field-title">{t("cloudKey")}<HelpTip t={t} title={t("cloudKey")}>{t("cloudKeyHint")}</HelpTip></span>
            <span className="cloud-secret-input"><input id="cloud-key" type={revealKey ? "text" : "password"} disabled={busy} autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} />
              <button type="button" className="icon-button" aria-label={t(revealKey ? "cloudHideKey" : "cloudShowKey")} title={t(revealKey ? "cloudHideKey" : "cloudShowKey")} aria-pressed={revealKey} onClick={() => setRevealKey((value) => !value)}>{revealKey ? <EyeOff size={16} /> : <Eye size={16} />}</button></span>
          </label>
          <div className="cloud-key-actions"><button type="button" disabled={busy || !account.trim() || !key.trim()} onClick={() => void save(key.trim())}>{t("cloudSaveKeyShort")}</button>
            <button type="button" className="icon-button danger" disabled={busy || !account.trim()} aria-label={t("cloudClearKey")} title={t("cloudClearKey")} onClick={() => void save("")}><Trash2 size={16} aria-hidden="true" /></button></div>
        </div>
        <ErrorNotice error={credentialError} t={t} />
        <p className="cloud-credential-feedback" role="status">{notice ? t(notice) : ""}</p>
      </div>
    </details>}
    <nav className="tabs cloud-groups" aria-label={t("cloudActions")}>
      {groups.map((group) => <button type="button" key={group} disabled={busy} aria-current={option.group === group}
        onClick={() => { if (option.group !== group) choose(options.findIndex((item) => item.group === group)); }}>{t(group)}</button>)}
    </nav>
    <div className="cloud-workbench">
      <article className="operation-card cloud-request-card">
        <header className="operation-card-heading"><Cloud size={17} aria-hidden="true" /><h2>{t("cloudActions")}</h2><ExecuteButton t={t} busy={pending === "request"} disabled={busy} form="cloud-request" /></header>
        <form id="cloud-request" className="cloud-operation-form" onSubmit={(event) => void submit(event)}>
          <label>{t("operation")}<select value={index} disabled={busy} onChange={(event) => choose(Number(event.target.value))}>
            {options.map((item, position) => item.group === option.group && <option key={item.id} value={position}>{t(item.id)}</option>)}
          </select></label>
          <div className="form-grid cloud-resource-fields">
            {option.resource && <label>{t(option.resource)}{auth ? <select name="cloud-resource" disabled={busy || resourcesLoading} required value={resource} onChange={(event) => setResource(event.target.value)}><option value="">{t("cloudChoose")}</option>{option.resource === "cloudClusterId" ? clusters.map((item) => <option key={item.id} value={item.id}>{item.name}</option>) : resources.map((item) => <option key={item.id} value={item.id}>{item.name || item.id}{item.createdAt ? " · " + new Date(item.createdAt).toLocaleString() : ""}</option>)}</select> : <input name="cloud-resource" className="mono" disabled={busy} required placeholder="00000000-0000-0000-0000-000000000000" value={resource} onChange={(event) => setResource(event.target.value)} />}</label>}
            {option.resource === "cloudResource" && auth && <button type="button" disabled={busy || resourcesLoading} onClick={() => setResourceRevision((value) => value + 1)}>{t("refresh")}</button>}
            {option.cluster && <label>{t("cloudClusterId")}{auth ? <select name="cloud-cluster" required disabled={busy} value={cluster} onChange={(event) => setCluster(event.target.value)}><option value="">{t("cloudChoose")}</option>{clusters.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select> : <input name="cloud-cluster" className="mono" disabled={busy} required placeholder="00000000-0000-0000-0000-000000000000" value={cluster} onChange={(event) => setCluster(event.target.value)} />}</label>}
          </div>
          {option.sample && <JsonEditor label={t("jsonBody")} value={body} onChange={setBody} readOnly={busy} t={t}
            actions={<button type="button" disabled={busy} onClick={() => setBody(pretty(option.sample))}>{t("restoreApiExample")}</button>}
            onExecute={() => document.querySelector<HTMLFormElement>("#cloud-request")?.requestSubmit()} />}
        </form>
      </article>
      <article className="operation-card cloud-response-card" aria-busy={pending === "request"}>
        <header className="operation-card-heading"><Braces size={17} aria-hidden="true" /><h2>{t("cloudResult")}</h2><span className="spacer" />
          {response && <button type="button" onClick={() => void copy()}><Copy size={14} aria-hidden="true" />{t(copied ? "copied" : "copy")}</button>}</header>
        <div className="cloud-result-content">
          <ErrorNotice error={error} t={t} />
          {response && <><p className="response-meta" role="status">{t(pending === "request" ? "previousResponseStatus" : "responseStatus", { status: response.status, ms: response.elapsedMs })}</p>
            <pre className="cloud-response-json">{responseBody}</pre></>}
          {!response && !error && <div className="cloud-result-empty" role="status"><Cloud size={28} aria-hidden="true" /><p>{t(pending === "request" ? "responsePending" : "cloudNoResult")}</p></div>}
        </div>
      </article>
    </div>
    {confirmation}
  </section>;
}
