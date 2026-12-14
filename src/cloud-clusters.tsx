import { useEffect, useRef, useState } from "react";
import type { Translate } from "./i18n";
import { cloudList, cloudRequest, cloudResult, type CloudAuth, type CloudCluster, type CloudCatalogItem } from "./cloud-client";
import * as db from "./database";
import { ErrorNotice } from "./desktop";
import { HelpTip } from "./help-tip";
import { useMutationConfirmation } from "./mutation-confirmation";
import { JsonEditor } from "./json-editor";
import { parse } from "lossless-json";
import { effectiveCloudResources } from "./cloud-resources";

/** 集群列表、资源调整和创建流程使用同一账户与集群选择。 */
export function CloudClusters({ auth, clusters, selected, choose, reload, connect, t, onBusy }: {
  /** 执行中锁定上级账户、集群和页面切换。 */ onBusy: (busy: boolean) => void;
  /** 当前账户凭据。 */ auth: CloudAuth;
  /** 已读取的云集群。 */ clusters: CloudCluster[];
  /** 当前集群 UUID。 */ selected: string;
  /** 更新所有 Cloud 页共用的集群选择。 */ choose: (id: string) => void;
  /** 重新读取集群清单。 */ reload: () => Promise<void>;
  /** 使用数据库密钥创建本地连接。 */ connect: (cluster: CloudCluster) => void;
  /** 当前语言。 */ t: Translate;
}) {
  const selectedCluster = clusters.find((item) => item.id === selected);
  const [mode, setMode] = useState<"list" | "create" | "edit">("list");
  const [providers, setProviders] = useState<CloudCatalogItem[]>([]), [regions, setRegions] = useState<CloudCatalogItem[]>([]), [packages, setPackages] = useState<CloudCatalogItem[]>([]), [releases, setReleases] = useState<string[]>([]);
  const [provider, setProvider] = useState(""), [region, setRegion] = useState(""), [packageId, setPackageId] = useState("");
  const [name, setName] = useState(""), [nodes, setNodes] = useState(1), [version, setVersion] = useState("latest");
  const [error, setError] = useState<db.DatabaseError | null>(null), [busy, setBusy] = useState(false), [catalogBusy, setCatalogBusy] = useState(false);
  const [quote, setQuote] = useState<unknown>(null), [response, setResponse] = useState<db.Response | null>(null);
  const [advancedBody, setAdvancedBody] = useState<string | null>(null), [advancedOpen, setAdvancedOpen] = useState(false);
  const [filter, setFilter] = useState(""), [page, setPage] = useState(0);
  const ticket = useRef(0), submitting = useRef(false), catalogTicket = useRef(0);
  const { confirmMutation, confirmation } = useMutationConfirmation(t, JSON.stringify([auth.account, selected, mode]));
  useEffect(() => { onBusy(busy || mode !== "list"); return () => onBusy(false); }, [busy, mode, onBusy]);
  useEffect(() => () => { ticket.current++; catalogTicket.current++; }, []);
  useEffect(() => { setQuote(null); }, [provider, region, packageId, nodes, version, name]);
  const filtered = clusters.filter((cluster) => cluster.name.toLowerCase().includes(filter.toLowerCase()));
  const pages = Math.max(1, Math.ceil(filtered.length / 10)), current = Math.min(page, pages - 1);
  /** 读取真实套餐和地区，过时的地区响应不能覆盖新平台。 */
  async function catalogs(nextProvider: string, nextRegion: string) {
    const turn = ++catalogTicket.current; setCatalogBusy(true); setError(null);
    try {
      const [cloudProviders, cloudRegions, cloudPackages, cloudReleases] = await Promise.all([
        cloudList<CloudCatalogItem>(auth, "cloudProviders"),
        nextProvider ? cloudList<CloudCatalogItem>(auth, "cloudRegions", undefined, { cloudProviderId: nextProvider }) : Promise.resolve([]),
        nextProvider && nextRegion ? cloudList<CloudCatalogItem>(auth, "cloudPackages", undefined, { cloudProviderId: nextProvider, cloudProviderRegionId: nextRegion }) : Promise.resolve([]),
        cloudList<{ version: string }>(auth, "cloudReleases"),
      ]);
      if (turn !== catalogTicket.current) return;
      setProviders(cloudProviders); setRegions(cloudRegions); setPackages(cloudPackages); setReleases(cloudReleases.map((release) => release.version).filter(Boolean));
    } catch (reason) { if (turn === catalogTicket.current) setError(db.databaseError(reason)); }
    finally { if (turn === catalogTicket.current) setCatalogBusy(false); }
  }
  /** 修改时回填服务端值，只将用户编辑字段纳入 updateMask。 */
  function edit(cluster?: CloudCluster) {
    setMode(cluster ? "edit" : "create"); setError(null); setResponse(null); setAdvancedBody(null);
    setName(cluster?.name ?? ""); setProvider(cluster?.cloudProviderId ?? ""); setRegion(cluster?.cloudProviderRegionId ?? ""); setPackageId(cluster?.configuration.packageId ?? ""); setNodes(Number(cluster?.configuration.numberOfNodes ?? 1)); setVersion(cluster?.configuration.version ?? "latest");
    void catalogs(cluster?.cloudProviderId ?? "", cluster?.cloudProviderRegionId ?? "");
  }
  /** JSON 草稿优先，账户与目标 ID 固定；报价和保存共用同一正文。 */
  function requestBody(): { cluster: Record<string, unknown>; updateMask?: string } {
    const configuration = { numberOfNodes: nodes, packageId, version };
    const cluster = { accountId: auth.account, name: name.trim(), cloudProviderId: provider, cloudProviderRegionId: region, configuration, ...(mode === "edit" ? { id: selected } : {}) };
    const body: { cluster: Record<string, unknown>; updateMask?: string } = advancedBody ? parse(advancedBody) as { cluster: Record<string, unknown>; updateMask?: string } : { cluster, ...(mode === "edit" ? { updateMask: "name,configuration.numberOfNodes,configuration.packageId,configuration.version" } : {}) };
    if (!body?.cluster || typeof body.cluster !== "object" || Array.isArray(body.cluster)) throw new SyntaxError(t("cloudConfigInvalid"));
    body.cluster.accountId = auth.account;
    if (mode === "edit") {
      body.cluster.id = selected;
      if (!body.updateMask || typeof body.updateMask !== "string") throw new SyntaxError(t("cloudUpdateMaskRequired"));
    } else if (body.cluster.id || body.cluster.state || body.cluster.createdAt || body.cluster.deletedAt) throw new SyntaxError(t("cloudConfigReadOnly"));
    return body;
  }
  /** 明确确认后执行生命周期操作；列表只在成功后刷新。 */
  async function action(operation: "cloudRestart" | "cloudSuspend" | "cloudResume" | "cloudDeleteCluster", cluster: CloudCluster) {
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setError(null); const turn = ++ticket.current;
    try {
      if (!await confirmMutation({ action: t(operation), details: { cloudAccount: auth.account, cloudClusterId: cluster.id, cloudClusterName: cluster.name }, consequence: operation === "cloudDeleteCluster" ? "cloudDeleteClusterEffect" : undefined })) return;
      if (turn !== ticket.current) return;
      const result = await cloudRequest(auth, operation, cluster.id);
      if (turn === ticket.current) { setResponse(result); await reload(); }
    } catch (reason) { if (turn === ticket.current) setError(db.databaseError(reason)); }
    finally { if (turn === ticket.current) { submitting.current = false; setBusy(false); } }
  }
  /** 报价不创建资源，可在确认创建前查看真实价格明细。 */
  async function getQuote() {
    if (submitting.current || !provider || !region || !packageId) return;
    submitting.current = true; setBusy(true); setError(null); const turn = ++ticket.current;
    try {
      const result = await cloudRequest(auth, "cloudQuote", undefined, { accountId: auth.account, ...effectiveCloudResources(requestBody(), mode === "edit" ? selectedCluster : undefined) });
      if (turn === ticket.current) setQuote(cloudResult(result));
    } catch (reason) { if (turn === ticket.current) setError(db.databaseError(reason)); }
    finally { if (turn === ticket.current) { submitting.current = false; setBusy(false); } }
  }
  /** 创建与更新均使用官方字段；更新掩码防止覆盖表单未编辑的设置。 */
  async function save() {
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setError(null); const turn = ++ticket.current;
    try {
      const body = requestBody();
      const resources = effectiveCloudResources(body, mode === "edit" ? selectedCluster : undefined);
      let risk: unknown;
      if (mode === "edit" && selectedCluster?.configuration.packageId !== resources.packageId) {
        risk = cloudResult(await cloudRequest(auth, "cloudDownscaleRisk", selected, undefined, { packageId: resources.packageId }));
        setQuote({ quote, downscaleRisk: risk });
      }
      if (!await confirmMutation({ action: t(mode === "edit" ? "cloudUpdateCluster" : "cloudCreateCluster"), details: { cloudAccount: auth.account, cloudClusterName: typeof body.cluster.name === "string" ? body.cluster.name : selectedCluster?.name, cloudClusterId: mode === "edit" ? selected : undefined, ...(risk !== undefined ? { cloudDownscaleAssessment: db.pretty(risk) } : {}) }, consequence: "cloudResourceCostEffect", body: db.pretty(body) })) return;
      if (turn !== ticket.current) return;
      const result = await cloudRequest(auth, mode === "edit" ? "cloudUpdateCluster" : "cloudCreateCluster", mode === "edit" ? selected : undefined, body);
      if (turn === ticket.current) { setResponse(result); await reload(); setMode("list"); }
    } catch (reason) { if (turn === ticket.current) setError(db.databaseError(reason)); }
    finally { if (turn === ticket.current) { submitting.current = false; setBusy(false); } }
  }
  return <section className="cloud-clusters">
    <div className="field-actions"><label className="grow">{t("cloudClusterSearch")}<input disabled={busy} value={filter} onChange={(e) => { setFilter(e.target.value); setPage(0); }} /></label><button type="button" disabled={busy || catalogBusy} onClick={() => edit()}>{t("cloudCreateCluster")}</button></div>
    <ErrorNotice error={error} t={t} />
    {mode === "list" ? <>
      <div className="analysis-table cloud-cluster-table"><table><thead><tr><th>{t("cloudClusterName")}</th><th>{t("cloudRegion")}</th><th>{t("cloudNodes")}</th><th>{t("cloudClusterState")}</th><th>{t("operation")}</th></tr></thead><tbody>
        {filtered.slice(current * 10, (current + 1) * 10).map((cluster) => <tr key={cluster.id} className={cluster.id === selected ? "selected-row" : ""}>
          <td><button className="cell-button" title={cluster.id} onClick={() => choose(cluster.id)}>{cluster.name}</button></td><td>{cluster.cloudProviderId} · {cluster.cloudProviderRegionId}</td><td>{String(cluster.state?.nodesUp ?? 0)} / {String(cluster.configuration.numberOfNodes)}</td><td title={cluster.state?.reason}>{cluster.state?.phase ?? "—"}</td>
          <td><div className="action-row"><button disabled={busy} onClick={() => { choose(cluster.id); edit(cluster); }}>{t("configure")}</button><button disabled={busy || !cluster.state?.endpoint?.url} onClick={() => connect(cluster)}>{t("cloudConnectDatabase")}</button></div></td>
        </tr>)}
        {!filtered.length && <tr><td colSpan={5} className="table-empty">{t("cloudNoClusters")}</td></tr>}
      </tbody></table></div><nav className="pagination"><span>{t("neighborResultRange", { start: filtered.length ? current * 10 + 1 : 0, end: Math.min((current + 1) * 10, filtered.length), total: filtered.length })}</span><span className="spacer" /><button disabled={busy || current === 0} onClick={() => setPage(current - 1)}>{t("previous")}</button><span>{current + 1} / {pages}</span><button disabled={busy || current + 1 >= pages} onClick={() => setPage(current + 1)}>{t("next")}</button></nav>
      {selectedCluster && <><div className="action-row"><code className="cloud-endpoint">{selectedCluster.state?.endpoint?.url}</code><span className="spacer" />{(["cloudRestart", "cloudSuspend", "cloudResume", "cloudDeleteCluster"] as const).map((operation) => <button type="button" disabled={busy} key={operation} className={operation === "cloudDeleteCluster" ? "danger" : ""} onClick={() => void action(operation, selectedCluster)}>{t(operation)}</button>)}</div><details><summary>{t("cloudCluster")}</summary><pre className="output">{db.pretty(selectedCluster)}</pre></details></>}
    </> : <form onSubmit={(event) => { event.preventDefault(); void save(); }}><fieldset disabled={busy || catalogBusy} className="cloud-cluster-form"><div className="form-grid">
      <label>{t("cloudClusterName")}<input required minLength={2} maxLength={64} pattern="[a-zA-Z0-9_-]+" value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label>{t("cloudProvider")}<select required disabled={mode === "edit"} value={provider} onChange={(e) => { setProvider(e.target.value); setRegion(""); setPackageId(""); void catalogs(e.target.value, ""); }}><option value="">{t("cloudChoose")}</option>{providers.map((item) => <option key={item.id} value={item.id} disabled={item.available === false}>{item.name ?? item.id}</option>)}</select></label>
      <label>{t("cloudRegion")}<select required disabled={mode === "edit" || !provider} value={region} onChange={(e) => { setRegion(e.target.value); setPackageId(""); void catalogs(provider, e.target.value); }}><option value="">{t("cloudChoose")}</option>{regions.map((item) => <option key={item.id} value={item.id} disabled={item.available === false}>{item.name ?? item.id} · {item.id}</option>)}</select></label>
      <label>{t("cloudPackage")}<select required disabled={!region} value={packageId} onChange={(e) => setPackageId(e.target.value)}><option value="">{t("cloudChoose")}</option>{packages.map((item) => <option key={item.id} value={item.id}>{item.name ?? item.id}</option>)}</select></label>
      <label>{t("cloudNodes")}<input type="number" required min={1} step={1} value={nodes} onChange={(e) => setNodes(Number(e.target.value))} /></label>
      <label>{t("cloudQdrantVersion")}<select value={version} onChange={(e) => setVersion(e.target.value)}>{[...new Set(["latest", version, ...releases])].map((item) => <option key={item}>{item}</option>)}</select></label>
    </div><div className="action-row"><HelpTip t={t} title={t("cloudPackage")}>{t("cloudClusterConfigHelp")}</HelpTip><span className="spacer" /><button type="button" onClick={() => setMode("list")}>{t("cancel")}</button><button type="button" disabled={!packageId} onClick={() => void getQuote()}>{t("cloudGetQuote")}</button><button className="primary" disabled={!packageId}>{t(mode === "edit" ? "save" : "create")}</button></div></fieldset></form>}
    {mode !== "list" && <details open={advancedOpen} onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}><summary>{t("cloudAdvancedConfiguration")}</summary>{advancedOpen && <JsonEditor t={t} readOnly={busy} value={advancedBody ?? db.pretty({ cluster: { accountId: auth.account, ...(mode === "edit" ? { id: selected } : {}), name, cloudProviderId: provider, cloudProviderRegionId: region, configuration: { ...(mode === "edit" ? selectedCluster?.configuration : {}), numberOfNodes: nodes, packageId, version } }, ...(mode === "edit" ? { updateMask: "name,configuration.numberOfNodes,configuration.packageId,configuration.version" } : {}) })} onChange={(value) => { setAdvancedBody(value); setQuote(null); }} label={t("jsonBody")} help={t("cloudAdvancedConfigHelp")} actions={<button type="button" disabled={busy} onClick={() => { setAdvancedBody(null); setQuote(null); }}>{t("restoreApiExample")}</button>} />}</details>}
    {quote != null && <details open><summary>{t("cloudQuote")}</summary><pre className="output">{db.pretty(quote)}</pre></details>}
    {response && <details><summary>{t("rawResponse")}</summary><pre className="output">{response.body}</pre></details>}{confirmation}
  </section>;
}
