import { preferences } from "./client-storage.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Eye, EyeOff, Plus, Trash2 } from "lucide-react";
import * as db from "./database";
import type { Translate } from "./i18n";
import { ErrorNotice } from "./desktop";
import { cloudAccounts, cloudList, type CloudAccountProfile, type CloudCluster } from "./cloud-client";
import { CloudView } from "./cloud";
import { CloudClusters } from "./cloud-clusters";
import { CloudDatabaseKeys } from "./cloud-keys";
import { HelpTip } from "./help-tip";
import { Dialog } from "./dialog";
import { useMutationConfirmation } from "./mutation-confirmation";
import { CloudGovernance } from "./cloud-governance";
import { CloudMonitoring } from "./cloud-monitoring";
import { CloudBilling } from "./cloud-billing";
import { cloudEndpointUrls } from "./cloud-endpoint";

/** 建立数据库连接时独立保存目标和一次性密钥，不跟随其他页面的集群选择。 */
interface CloudConnectionDraft {
  /** 连接所属的云集群。 */ cluster: CloudCluster;
  /** 只保留在内存中的数据库密钥。 */ key: string;
  /** 客户端只读限制。 */ readOnly: boolean;
  /** 按 REST 端口构造的完整地址。 */ restUrl: string;
  /** 按 gRPC 端口构造的完整地址。 */ grpcUrl: string;
}

/** 账户、集群与数据库凭据分层管理，Cloud 不依赖已连接的数据库。 */
export function CloudWorkspace({ t, connectionCreated }: {
  /** 当前语言。 */ t: Translate;
  /** 新建连接后刷新侧栏并打开数据库。 */ connectionCreated: (profile: db.Profile) => Promise<void>;
}) {
  const [accounts, setAccounts] = useState<CloudAccountProfile[]>(cloudAccounts);
  const [account, setAccount] = useState(() => preferences.getItem("qdrant.cloudAccount") ?? ""), [name, setName] = useState(() => cloudAccounts().find((item) => item.id === preferences.getItem("qdrant.cloudAccount"))?.name ?? "");
  const [key, setKey] = useState(""), [reveal, setReveal] = useState(false), [credentialsOpen, setCredentialsOpen] = useState(true);
  const [tab, setTab] = useState("clusters"), [clusters, setClusters] = useState<CloudCluster[]>([]), [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false), [childBusy, setChildBusy] = useState(false), [loading, setLoading] = useState(false);
  const [error, setError] = useState<db.DatabaseError | null>(null), [notice, setNotice] = useState("");
  const [connection, setConnection] = useState<CloudConnectionDraft | null>(null), [connectionName, setConnectionName] = useState("");
  const ticket = useRef(0), loadingTicket = useRef(0), running = useRef(false);
  const auth = useMemo(() => ({ account: account.trim(), key: key.trim() }), [account, key]);
  const valid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(auth.account);
  const locked = busy || childBusy;
  const { confirmation, confirmMutation } = useMutationConfirmation(t, auth.account);
  useEffect(() => () => { ticket.current++; loadingTicket.current++; }, []);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(""), 3000); return () => clearTimeout(timer); }, [notice]);
  /** 只有账户信息发生变化才清理旧资源，读取期间不展示其他账户的集群。 */
  function chooseAccount(id: string) {
    loadingTicket.current++; setAccount(id); setName(accounts.find((item) => item.id === id)?.name ?? ""); setKey(""); setReveal(false); setClusters([]); setSelected(""); setError(null); setNotice(""); setLoading(false);
    try { preferences.setItem("qdrant.cloudAccount", id); } catch (reason) { setError(db.databaseError(reason)); }
  }
  /** 直接编辑 UUID 同样作废旧目录请求，避免过时请求结束后留下永久加载状态。 */
  function editAccount(id: string) {
    loadingTicket.current++; setAccount(id); setClusters([]); setSelected(""); setKey(""); setReveal(false); setLoading(false); setError(null); setNotice("");
  }
  /** 读取所有集群，保留服务端默认返回的完整清单。 */
  async function reload() {
    if (!valid) return;
    const turn = ++loadingTicket.current; setLoading(true); setError(null);
    try {
      const value = await cloudList<CloudCluster>(auth, "cloudClusters");
      if (turn === loadingTicket.current) { setClusters(value); setSelected((id) => value.some((cluster) => cluster.id === id) ? id : value[0]?.id ?? ""); }
    } catch (reason) { if (turn === loadingTicket.current) setError(db.databaseError(reason)); }
    finally { if (turn === loadingTicket.current) setLoading(false); }
  }
  /** 账户别名保存在本地，管理密钥按真实账户 UUID 保存到 Windows。 */
  async function saveAccount() {
    if (!valid || !name.trim() || running.current) return;
    running.current = true; setBusy(true); setError(null); setNotice(""); const turn = ++ticket.current;
    try {
      if (auth.key) await invoke("save_cloud_key", { account: auth.account, key: auth.key });
      if (turn !== ticket.current) return;
      const value = [...accounts.filter((item) => item.id !== auth.account), { id: auth.account, name: name.trim() }];
      preferences.setItem("qdrant.cloud.accounts.v1", JSON.stringify(value)); preferences.setItem("qdrant.cloudAccount", auth.account); setAccounts(value); setKey(""); setNotice(t("cloudAccountSaved")); setCredentialsOpen(false);
    } catch (reason) { if (turn === ticket.current) setError(db.databaseError(reason)); }
    finally { if (turn === ticket.current) { running.current = false; setBusy(false); } }
  }
  /** 移除配置和对应的管理密钥前明确确认，不删除任何云端账户。 */
  async function removeAccount() {
    if (!valid || running.current) return;
    running.current = true; setBusy(true); setError(null);
    try {
      if (!await confirmMutation({ action: t("cloudRemoveAccountProfile"), details: { cloudAccount: auth.account, cloudAccountAlias: name }, consequence: "cloudRemoveAccountProfileEffect" })) return;
      await invoke("save_cloud_key", { account: auth.account, key: "" });
      const value = accounts.filter((item) => item.id !== auth.account); preferences.setItem("qdrant.cloud.accounts.v1", JSON.stringify(value)); setAccounts(value); chooseAccount(value[0]?.id ?? "");
    } catch (reason) { setError(db.databaseError(reason)); }
    finally { running.current = false; setBusy(false); }
  }
  /** 将一次性数据库密钥留在内存，连接保存通过 Rust 进入系统凭据。 */
  function openConnection(cluster: CloudCluster, key = "", readOnly = false) {
    try { setConnection({ cluster, key, readOnly, ...cloudEndpointUrls(cluster.state?.endpoint) }); setConnectionName(cluster.name); setError(null); }
    catch { setError({ code: "invalid_input", detail: t("cloudEndpointInvalid"), outcomeUnknown: false }); }
  }
  async function createConnection() {
    if (!connection || running.current || !connection.key.trim()) return;
    running.current = true; setBusy(true); setError(null);
    try {
      const profile: db.Profile = { ...db.newProfile(), name: connectionName.trim(), restUrl: connection.restUrl, grpcUrl: connection.grpcUrl, timeoutMs: 30000, readOnly: connection.readOnly };
      await db.testProfile(profile, connection.key.trim());
      const saved = await db.saveProfile(profile, connection.key.trim()); setConnection(null); await connectionCreated(saved);
    } catch (reason) { setError(db.databaseError(reason)); }
    finally { running.current = false; setBusy(false); }
  }
  const cluster = clusters.find((item) => item.id === selected);
  return <section className="panel cloud-hub">
    <div className="field-actions"><label className="grow">{t("cloudAccountProfile")}<select disabled={locked} value={accounts.some((item) => item.id === account) ? account : ""} onChange={(event) => chooseAccount(event.target.value)}><option value="">{t("cloudNewAccountProfile")}</option>{accounts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <button type="button" disabled={locked} onClick={() => { chooseAccount(""); setCredentialsOpen(true); }}><Plus size={15} />{t("new")}</button><button type="button" className="icon-button danger" aria-label={t("cloudRemoveAccountProfile")} disabled={locked || !valid} onClick={() => void removeAccount()}><Trash2 size={15} /></button></div>
    <details className="cloud-account-panel" open={credentialsOpen} onToggle={(event) => setCredentialsOpen(event.currentTarget.open)}><summary>{t("cloudAccountSettings")} · {name || auth.account || t("cloudAccountNotSet")}</summary>
      <fieldset disabled={locked} className="cloud-account-fields"><div className="form-grid"><label>{t("cloudAccountAlias")}<input required value={name} maxLength={100} onChange={(event) => setName(event.target.value)} /></label><label>{t("cloudAccount")}<input className="mono" required value={account} onChange={(event) => editAccount(event.target.value)} /></label></div>
        <div className="field-actions"><label className="grow"><span className="field-title">{t("cloudKey")}<HelpTip t={t} title={t("cloudKey")}>{t("cloudAccountHelp")}</HelpTip></span><input autoComplete="off" type={reveal ? "text" : "password"} value={key} placeholder={t("cloudKeyHint")} onChange={(event) => setKey(event.target.value)} /></label><button type="button" aria-label={t(reveal ? "cloudHideKey" : "cloudShowKey")} onClick={() => setReveal(!reveal)}>{reveal ? <EyeOff size={16} /> : <Eye size={16} />}</button><button type="button" className="primary" disabled={!valid || !name.trim()} onClick={() => void saveAccount()}>{t("save")}</button></div>
      </fieldset>
    </details><div className="cloud-hub-feedback" role="status">{notice}</div><ErrorNotice error={error} t={t} />
    <div className="field-actions"><label className="grow">{t("cloudClusterId")}<select disabled={locked || !clusters.length} value={selected} onChange={(event) => setSelected(event.target.value)}><option value="">{t("cloudSelectCluster")}</option>{clusters.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><button type="button" disabled={locked || loading || !valid} onClick={() => void reload()}>{t(loading ? "loading" : "cloudRefreshClusters")}</button></div>
    <nav className="tabs cloud-hub-tabs" aria-label={t("cloud")}>{([['clusters', 'cloudGroupClusters'], ['monitoring', 'cloudGroupMonitoring'], ['keys', 'cloudDatabaseKeys'], ['governance', 'cloudMembersAndRoles'], ['billing', 'cloudBilling'], ['advanced', 'advancedOperations']] as const).map(([id, label]) => <button type="button" key={id} disabled={locked} aria-current={tab === id} onClick={() => setTab(id)}>{t(label)}</button>)}</nav>
    {valid ? <div key={auth.account}>{tab === "clusters" ? <CloudClusters auth={auth} clusters={clusters} selected={selected} choose={setSelected} reload={reload} connect={openConnection} t={t} onBusy={setChildBusy} /> : tab === "monitoring" ? <CloudMonitoring auth={auth} cluster={cluster} t={t} /> : tab === "billing" ? <CloudBilling auth={auth} t={t} /> : tab === "governance" ? <CloudGovernance auth={auth} t={t} onBusy={setChildBusy} /> : tab === "keys" ? <CloudDatabaseKeys key={cluster?.id ?? ""} auth={auth} cluster={cluster} t={t} connect={openConnection} onBusy={setChildBusy} /> : <CloudView auth={auth} clusters={clusters} selectedCluster={selected} t={t} onBusy={setChildBusy} />}</div> : <p className="cloud-empty">{t("cloudConfigureAccount")}</p>}
    {connection && <Dialog title={t("cloudConnectDatabase")} t={t} busy={busy} close={() => setConnection(null)}><form onSubmit={(event) => { event.preventDefault(); void createConnection(); }}><div className="form-grid"><label>{t("name")}<input required disabled={busy} value={connectionName} onChange={(event) => setConnectionName(event.target.value)} /></label><label>{t("restUrl")}<input readOnly value={connection.restUrl} /></label><label>{t("grpcUrl")}<input readOnly value={connection.grpcUrl} /></label><label className="wide">{t("apiKey")}<input type="password" required autoComplete="off" disabled={busy} value={connection.key} onChange={(event) => setConnection({ ...connection, key: event.target.value })} /></label><label className="check"><input type="checkbox" disabled={busy} checked={connection.readOnly} onChange={(event) => setConnection({ ...connection, readOnly: event.target.checked })} />{t("readOnly")}</label></div><ErrorNotice error={error} t={t} /><footer className="action-row"><span className="spacer" /><button type="button" disabled={busy} onClick={() => setConnection(null)}>{t("cancel")}</button><button className="primary" disabled={busy}>{t("cloudSaveAndOpen")}</button></footer></form></Dialog>}{confirmation}
  </section>;
}
