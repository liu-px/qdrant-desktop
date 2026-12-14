import { useEffect, useRef, useState } from "react";
import { Copy, Eye, EyeOff, Plus, X } from "lucide-react";
import { cloudList, cloudRequest, cloudResult, type CloudAuth, type CloudCluster } from "./cloud-client";
import * as db from "./database";
import { ErrorNotice } from "./desktop";
import type { Translate } from "./i18n";
import { useMutationConfirmation } from "./mutation-confirmation";
import { HelpTip } from "./help-tip";

/** Cloud v2 返回的密钥元数据；key 仅创建响应中存在。 */
interface DatabaseKey {
  /** 资源 UUID。 */ id: string;
  /** 用户填写的密钥名称。 */ name: string;
  /** 目标集群。 */ clusterId: string;
  /** 到期 UTC 时间。 */ expiresAt?: string;
  /** 显示用途的末尾字符。 */ postfix?: string;
  /** 仅创建后展示一次的密钥。 */ key?: string;
  /** 全局或集合权限。 */ accessRules?: unknown[];
}
/** 一个集合的细粒度授权。 */
interface KeyCollectionRule {
  /** 集合名称。 */ name: string;
  /** 只读或读写。 */ access: "read" | "write";
}

/** 使用官方 v2 密钥接口，管理密钥和数据库密钥在界面中分开。 */
export function CloudDatabaseKeys({ auth, cluster, t, connect, onBusy }: {
  /** 执行中锁定上级账户、集群和页面切换。 */ onBusy: (busy: boolean) => void;
  /** Cloud 管理凭据。 */ auth: CloudAuth;
  /** 当前选择的集群。 */ cluster?: CloudCluster;
  /** 当前语言。 */ t: Translate;
  /** 将新密钥带入本地连接表单，不写入浏览器存储。 */ connect: (cluster: CloudCluster, key: string, readOnly: boolean) => void;
}) {
  const [rows, setRows] = useState<DatabaseKey[]>([]), [revision, setRevision] = useState(0), [busy, setBusy] = useState(false);
  const [name, setName] = useState("desktop-key"), [scope, setScope] = useState<"read" | "manage" | "collections">("read");
  const [expiry, setExpiry] = useState(() => new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10)), [never, setNever] = useState(false);
  const [rules, setRules] = useState<KeyCollectionRule[]>([{ name: "", access: "read" }]);
  const [created, setCreated] = useState<DatabaseKey | null>(null), [reveal, setReveal] = useState(false), [copied, setCopied] = useState(false);
  const [createdReadOnly, setCreatedReadOnly] = useState(true);
  const [error, setError] = useState<db.DatabaseError | null>(null), [loading, setLoading] = useState(false);
  const ticket = useRef(0), executing = useRef(false);
  const { confirmation, confirmMutation } = useMutationConfirmation(t, auth.account + ":" + cluster?.id);
  useEffect(() => { onBusy(busy); return () => onBusy(false); }, [busy, onBusy]);
  useEffect(() => { setCreated(null); setReveal(false); setCopied(false); setBusy(false); executing.current = false; }, [auth.account, cluster?.id]);
  useEffect(() => {
    let alive = true; setError(null);
    if (cluster) {
      setLoading(true); cloudList<DatabaseKey>(auth, "cloudDatabaseKeys", undefined, { clusterId: cluster.id }).then((value) => { if (alive) setRows(value); })
        .catch((reason) => { if (alive) setError(db.databaseError(reason)); }).finally(() => { if (alive) setLoading(false); });
    }
    return () => { alive = false; ticket.current++; };
  }, [auth.account, cluster?.id, revision]);
  /** 创建后只在内存显示密钥，不加入请求历史或文档。 */
  async function create() {
    if (!cluster || loading || executing.current) return;
    executing.current = true; setBusy(true); setError(null); const turn = ++ticket.current;
    try {
      const accessRules = scope === "collections" ? rules.map((rule) => ({ collectionAccess: { collectionName: rule.name.trim(), accessType: rule.access === "write" ? "COLLECTION_ACCESS_RULE_ACCESS_TYPE_READ_WRITE" : "COLLECTION_ACCESS_RULE_ACCESS_TYPE_READ_ONLY" } })) :
        [{ globalAccess: { accessType: scope === "manage" ? "GLOBAL_ACCESS_RULE_ACCESS_TYPE_MANAGE" : "GLOBAL_ACCESS_RULE_ACCESS_TYPE_READ_ONLY" } }];
      if (scope === "collections" && (!rules.length || rules.some((rule) => !rule.name.trim()) || new Set(rules.map((rule) => rule.name.trim())).size !== rules.length)) throw new SyntaxError(t("cloudKeyRulesInvalid"));
      const expiresAt = never ? undefined : new Date(expiry + "T23:59:59Z").toISOString();
      if (expiresAt && Date.parse(expiresAt) <= Date.now()) throw new SyntaxError(t("cloudKeyExpiryInvalid"));
      const body = { databaseApiKey: { accountId: auth.account, clusterId: cluster.id, name: name.trim(), expiresAt, accessRules } };
      if (!await confirmMutation({ action: t("cloudCreateDatabaseKey"), details: { cloudAccount: auth.account, cloudClusterId: cluster.id, cloudKeyName: name.trim() }, body: db.pretty(body) })) return;
      if (turn !== ticket.current) return;
      const result = cloudResult<{ databaseApiKey: DatabaseKey }>(await cloudRequest(auth, "cloudCreateDatabaseKey", undefined, body));
      if (turn === ticket.current) { setCreated(result.databaseApiKey); setCreatedReadOnly(scope === "read" || scope === "collections" && rules.every((rule) => rule.access === "read")); const { key: _secret, ...metadata } = result.databaseApiKey; setRows((items) => [metadata, ...items]); setReveal(false); setCopied(false); }
    } catch (reason) { if (turn === ticket.current) setError(db.databaseError(reason)); }
    finally { if (turn === ticket.current) { executing.current = false; setBusy(false); } }
  }
  /** 删除按元数据中的集群和密钥 ID 定位，不把整行其他数据写回云端。 */
  async function remove(key: DatabaseKey) {
    if (loading || executing.current || !cluster || key.clusterId !== cluster.id) return; executing.current = true; setBusy(true); setError(null); const turn = ++ticket.current;
    try {
      if (!await confirmMutation({ action: t("cloudDeleteDatabaseKey"), details: { cloudAccount: auth.account, cloudClusterId: key.clusterId, cloudKeyName: key.name } })) return;
      await cloudRequest(auth, "cloudDeleteDatabaseKey", key.id, undefined, { clusterId: key.clusterId });
      if (turn === ticket.current) { setRows((items) => items.filter((item) => item.id !== key.id)); if (created?.id === key.id) setCreated(null); }
    } catch (reason) { if (turn === ticket.current) setError(db.databaseError(reason)); }
    finally { if (turn === ticket.current) { executing.current = false; setBusy(false); } }
  }
  return <section className="cloud-database-keys"><div className="field-actions"><h2 className="field-title">{t("cloudDatabaseKeys")}<HelpTip t={t} title={t("cloudDatabaseKeys")}>{t("cloudDatabaseKeysHelp")}</HelpTip></h2><span className="spacer" /><button disabled={busy || loading || !cluster} onClick={() => setRevision((value) => value + 1)}>{t("refresh")}</button></div>
    <ErrorNotice error={error} t={t} />
    <div className="analysis-table cloud-key-table" aria-busy={loading}><table><thead><tr><th>{t("cloudKeyName")}</th><th>{t("cloudKeyPostfix")}</th><th>{t("cloudKeyExpiry")}</th><th>{t("operation")}</th></tr></thead><tbody>{rows.map((key) => <tr key={key.id}><td>{key.name}</td><td className="mono">{key.postfix ?? "—"}</td><td>{key.expiresAt ? new Date(key.expiresAt).toLocaleString(document.documentElement.lang, { timeZone: "UTC", hour12: false }) : t("cloudKeyNoExpiry")}</td><td><button className="danger" disabled={busy} onClick={() => void remove(key)}>{t("delete")}</button></td></tr>)}{!rows.length && <tr><td colSpan={4} className="table-empty">{t(cluster ? loading ? "loading" : "cloudNoKeys" : "cloudSelectCluster")}</td></tr>}</tbody></table></div>
    <form onSubmit={(event) => { event.preventDefault(); void create(); }}><fieldset disabled={busy || loading || !cluster}><div className="form-grid">
      <label>{t("cloudKeyName")}<input required minLength={4} maxLength={128} pattern="[a-zA-Z0-9_ -]+" value={name} onChange={(event) => setName(event.target.value)} /></label>
      <label>{t("tokenPermissions")}<select value={scope} onChange={(event) => setScope(event.target.value as typeof scope)}><option value="read">{t("globalRead")}</option><option value="manage">{t("globalManage")}</option><option value="collections">{t("scopedCollections")}</option></select></label>
      <label>{t("cloudKeyExpiry")}<input type="date" required={!never} disabled={never} value={expiry} onChange={(event) => setExpiry(event.target.value)} /></label><label className="check"><input type="checkbox" checked={never} onChange={(event) => setNever(event.target.checked)} />{t("cloudKeyNoExpiry")}</label>
    </div>
    {scope === "collections" && <div className="cloud-key-rules">{rules.map((rule, index) => <div className="field-actions" key={index}><label className="grow">{t("collectionName")}<input required maxLength={255} value={rule.name} onChange={(event) => setRules((items) => items.map((item, i) => i === index ? { ...item, name: event.target.value } : item))} /></label><label>{t("tokenPermissions")}<select value={rule.access} onChange={(event) => setRules((items) => items.map((item, i) => i === index ? { ...item, access: event.target.value as "read" | "write" } : item))}><option value="read">{t("grantRead")}</option><option value="write">{t("grantWrite")}</option></select></label><button type="button" className="icon-button" aria-label={t("removeRow")} disabled={rules.length === 1} onClick={() => setRules((items) => items.filter((_, i) => i !== index))}><X size={15} /></button></div>)}<button type="button" disabled={rules.length >= 20} onClick={() => setRules((items) => [...items, { name: "", access: "read" }])}><Plus size={15} />{t("addCondition")}</button></div>}
    <div className="action-row"><span className="spacer" /><button className="primary">{t("create")}</button></div></fieldset></form>
    {created?.key && <section className="cloud-created-key"><div className="field-actions"><label className="grow"><span className="field-title">{t("apiKey")}<HelpTip t={t} title={t("apiKey")}>{t("cloudKeyOnce")}</HelpTip></span><input readOnly className="mono" type={reveal ? "text" : "password"} value={created.key} /></label>
      <button type="button" aria-label={t(reveal ? "cloudHideDatabaseKey" : "cloudShowDatabaseKey")} onClick={() => setReveal(!reveal)}>{reveal ? <EyeOff size={16} /> : <Eye size={16} />}</button><button type="button" onClick={() => void navigator.clipboard.writeText(created.key!).then(() => setCopied(true)).catch((reason) => setError(db.databaseError(reason)))}><Copy size={15} />{t(copied ? "copied" : "cloudCopyKey")}</button>
      <button type="button" onClick={() => cluster && connect(cluster, created.key!, createdReadOnly)}>{t("cloudConnectDatabase")}</button></div></section>}{confirmation}
  </section>;
}
