import { useEffect, useRef, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { cloudList, cloudRequest, cloudResult, type CloudAuth } from "./cloud-client";
import * as db from "./database";
import type { Translate } from "./i18n";
import { ErrorNotice } from "./desktop";
import { HelpTip } from "./help-tip";
import { useMutationConfirmation } from "./mutation-confirmation";

/** 账户角色与可授权的权限值，系统角色只能查看。 */
interface Role {
  /** 角色 UUID。 */ id: string;
  /** 显示名称。 */ name: string;
  /** 人类可读说明。 */ description?: string;
  /** 系统或自定义类型。 */ roleType: string;
  /** 角色权限。 */ permissions: Permission[];
}
/** 管理 API 权限目录中的一项。 */
interface Permission {
  /** 提交给 Cloud 的权限标识。 */ value: string;
  /** 服务端权限分类。 */ category?: string;
}
/** 账户中已接受邀请的用户。 */
interface Member {
  /** 当前成员的身份资料。 */ accountMember: { /** 用户 UUID。 */ id: string; /** 邮件地址。 */ email: string; /** 显示名称。 */ name?: string };
  /** 账户所有者，禁止从此页移除。 */ isOwner: boolean;
}
/** 账户邀请元数据。 */
interface Invite {
  /** 邀请 UUID。 */ id: string;
  /** 被邀请人的地址。 */ userEmail: string;
  /** 邀请状态。 */ status: string;
  /** 分配的角色。 */ userRoleIds?: string[];
}
/** 管理密钥元数据，不把一次性密钥写入本地存储。 */
interface ManagementKey {
  /** 密钥 UUID。 */ id: string;
  /** 显示用前缀。 */ prefix: string;
  /** 创建者邮件。 */ createdByEmail?: string;
  /** 创建 UTC 时间。 */ createdAt?: string;
  /** 仅创建时返回。 */ key?: string;
}

/** 成员、邀请、自定义角色和管理密钥在专门界面维护。 */
export function CloudGovernance({ auth, t, onBusy }: {
  /** 当前账户的管理凭据。 */ auth: CloudAuth;
  /** 当前语言。 */ t: Translate;
  /** 写操作期间锁定账户和页面。 */ onBusy: (busy: boolean) => void;
}) {
  const [tab, setTab] = useState<"members" | "roles" | "keys">("members");
  const [members, setMembers] = useState<Member[]>([]), [roles, setRoles] = useState<Role[]>([]), [permissions, setPermissions] = useState<Permission[]>([]), [invites, setInvites] = useState<Invite[]>([]), [keys, setKeys] = useState<ManagementKey[]>([]);
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(false), [revision, setRevision] = useState(0);
  const [error, setError] = useState<db.DatabaseError | null>(null), [response, setResponse] = useState<db.Response | null>(null);
  const [email, setEmail] = useState(""), [inviteRoles, setInviteRoles] = useState<string[]>([]);
  const [member, setMember] = useState(""), [assigned, setAssigned] = useState<string[]>([]), [originalRoles, setOriginalRoles] = useState<string[]>([]);
  const [roleId, setRoleId] = useState(""), [roleName, setRoleName] = useState(""), [description, setDescription] = useState(""), [selectedPermissions, setSelectedPermissions] = useState<string[]>([]), [filter, setFilter] = useState("");
  const [createdKey, setCreatedKey] = useState(""), [reveal, setReveal] = useState(false);
  const [page, setPage] = useState(0);
  const ticket = useRef(0), running = useRef(false), memberTicket = useRef(0);
  const { confirmation, confirmMutation } = useMutationConfirmation(t, auth.account + ":" + tab);
  useEffect(() => { onBusy(busy); return () => onBusy(false); }, [busy, onBusy]);
  useEffect(() => () => { ticket.current++; memberTicket.current++; }, []);
  useEffect(() => {
    let alive = true; setLoading(true); setError(null); setPage(0); setMember(""); setAssigned([]); setOriginalRoles([]);
    const requests = tab === "keys" ? [cloudList<ManagementKey>(auth, "cloudManagementKeys").then((value) => { if (alive) setKeys(value); })] :
      [cloudList<Role>(auth, "cloudRoles").then((value) => { if (alive) setRoles(value); }),
        ...(tab === "members" ? [cloudList<Member>(auth, "cloudMembers").then((value) => { if (alive) setMembers(value); }), cloudList<Invite>(auth, "cloudInvites").then((value) => { if (alive) setInvites(value); })] :
          [cloudList<Permission>(auth, "cloudPermissions").then((value) => { if (alive) setPermissions(value); })])];
    Promise.allSettled(requests).then((results) => { if (!alive) return; const failure = results.find((value) => value.status === "rejected"); if (failure?.status === "rejected") setError(db.databaseError(failure.reason)); setLoading(false); });
    return () => { alive = false; };
  }, [auth.account, tab, revision]);
  /** 所有权限修改展示真实正文并确认；失败保持原草稿。 */
  async function mutate(operation: string, label: Parameters<typeof t>[0], resource?: string, body?: unknown) {
    if (running.current) return false;
    running.current = true; setBusy(true); setError(null); const turn = ++ticket.current;
    try {
      if (!await confirmMutation({ action: t(label), details: { cloudAccount: auth.account, cloudResource: resource }, body: body === undefined ? undefined : db.pretty(body) })) return false;
      if (turn !== ticket.current) return false;
      const result = await cloudRequest(auth, operation, resource, body);
      if (turn !== ticket.current) return false;
      if (operation === "cloudCreateManagementKey") { setCreatedKey(cloudResult<{ managementKey: ManagementKey }>(result).managementKey.key ?? ""); setReveal(false); }
      else setResponse(result);
      setRevision((value) => value + 1); return true;
    } catch (reason) { if (turn === ticket.current) setError(db.databaseError(reason)); return false; }
    finally { if (turn === ticket.current) { running.current = false; setBusy(false); } }
  }
  /** 按真实成员读取角色，忽略先前成员的过时响应。 */
  async function chooseMember(id: string) {
    const turn = ++memberTicket.current; setMember(id); setAssigned([]); setOriginalRoles([]); setError(null);
    if (!id) return;
    setLoading(true);
    try {
      const value = await cloudList<Role>(auth, "cloudUserRoles", id);
      if (turn === memberTicket.current) { setAssigned(value.map((role) => role.id)); setOriginalRoles(value.map((role) => role.id)); }
    } catch (reason) { if (turn === memberTicket.current) setError(db.databaseError(reason)); }
    finally { if (turn === memberTicket.current) setLoading(false); }
  }
  /** 选择角色时只回填可编辑参数；系统角色不能提交更新。 */
  function chooseRole(id: string) {
    const role = roles.find((item) => item.id === id); setRoleId(id); setRoleName(role?.name ?? ""); setDescription(role?.description ?? ""); setSelectedPermissions(role?.permissions.map((permission) => permission.value) ?? []);
  }
  const editingRole = roles.find((role) => role.id === roleId), systemRole = editingRole?.roleType === "ROLE_TYPE_SYSTEM";
  const filtered = permissions.filter((permission) => (permission.value + " " + permission.category).toLowerCase().includes(filter.toLowerCase()));
  const pages = Math.max(1, Math.ceil(filtered.length / 15)), current = Math.min(page, pages - 1);
  const rolesList = (values: string[], change: (ids: string[]) => void) => <div className="cloud-check-list">{roles.map((role) => <label className="check" key={role.id}><input type="checkbox" checked={values.includes(role.id)} disabled={busy} onChange={(event) => change(event.target.checked ? [...values, role.id] : values.filter((id) => id !== role.id))} />{role.name}</label>)}</div>;
  return <section className="cloud-governance"><div className="field-actions"><nav className="tabs"><button disabled={busy} aria-current={tab === "members"} onClick={() => setTab("members")}>{t("cloudMembers")}</button><button disabled={busy} aria-current={tab === "roles"} onClick={() => setTab("roles")}>{t("cloudRoles")}</button><button disabled={busy} aria-current={tab === "keys"} onClick={() => setTab("keys")}>{t("cloudManagementKeys")}</button></nav><span className="spacer" /><button disabled={busy || loading} onClick={() => setRevision((value) => value + 1)}>{t("refresh")}</button></div>
    <ErrorNotice error={error} t={t} />
    {tab === "members" ? <>
      <div className="analysis-table cloud-members-table" aria-busy={loading}><table><thead><tr><th>{t("cloudUserEmail")}</th><th>{t("cloudRoles")}</th><th>{t("operation")}</th></tr></thead><tbody>{members.map((item) => <tr key={item.accountMember.id}><td>{item.accountMember.email}</td><td>{item.isOwner ? t("cloudOwner") : "—"}</td><td><div className="action-row"><button disabled={busy || loading} onClick={() => void chooseMember(item.accountMember.id)}>{t("cloudAssignRoles")}</button><button className="danger" disabled={busy || item.isOwner} onClick={() => void mutate("cloudDeleteMember", "cloudDeleteMember", item.accountMember.id)}>{t("delete")}</button></div></td></tr>)}{!members.length && <tr><td colSpan={3} className="table-empty">{t(loading ? "loading" : "cloudNoItems")}</td></tr>}</tbody></table></div>
      {member && <form onSubmit={(event) => { event.preventDefault(); void mutate("cloudAssignRoles", "cloudAssignRoles", member, { accountId: auth.account, userId: member, roleIdsToAdd: assigned.filter((id) => !originalRoles.includes(id)), roleIdsToDelete: originalRoles.filter((id) => !assigned.includes(id)) }); }}><h3>{t("cloudAssignRoles")}</h3>{rolesList(assigned, setAssigned)}<div className="action-row"><span className="spacer" /><button className="primary" disabled={busy || loading || [...assigned].sort().join() === [...originalRoles].sort().join()}>{t("save")}</button></div></form>}
      <details><summary>{t("cloudInvites")}</summary><div className="analysis-table"><table><thead><tr><th>{t("cloudUserEmail")}</th><th>{t("cloudItemState")}</th><th>{t("operation")}</th></tr></thead><tbody>{invites.map((invite) => <tr key={invite.id}><td>{invite.userEmail}</td><td>{invite.status}</td><td><button className="danger" disabled={busy} onClick={() => void mutate("cloudDeleteInvite", "cloudDeleteInvite", invite.id)}>{t("delete")}</button></td></tr>)}</tbody></table></div></details>
      <form onSubmit={(event) => { event.preventDefault(); void mutate("cloudCreateInvite", "cloudCreateInvite", undefined, { accountInvite: { accountId: auth.account, userEmail: email.trim(), userRoleIds: inviteRoles } }); }}><div className="field-actions"><label className="grow">{t("cloudUserEmail")}<input type="email" required disabled={busy} value={email} onChange={(event) => setEmail(event.target.value)} /></label><button className="primary" disabled={busy}>{t("cloudCreateInvite")}</button></div>{rolesList(inviteRoles, setInviteRoles)}</form>
    </> : tab === "roles" ? <>
      <div className="field-actions"><label className="grow">{t("cloudRoles")}<select disabled={busy} value={roleId} onChange={(event) => chooseRole(event.target.value)}><option value="">{t("cloudCreateRole")}</option>{roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}</select></label><button className="danger" disabled={busy || !roleId || systemRole} onClick={() => void mutate("cloudDeleteRole", "cloudDeleteRole", roleId).then((done) => { if (done) chooseRole(""); })}>{t("delete")}</button></div>
      <form onSubmit={(event) => { event.preventDefault(); void mutate(roleId ? "cloudUpdateRole" : "cloudCreateRole", roleId ? "cloudUpdateRole" : "cloudCreateRole", roleId || undefined, { role: { ...(roleId ? { id: roleId } : {}), accountId: auth.account, name: roleName.trim(), description, roleType: "ROLE_TYPE_CUSTOM", permissions: selectedPermissions.map((value) => ({ value })) } }); }}><fieldset disabled={busy || systemRole}><div className="form-grid"><label>{t("cloudRoleName")}<input required minLength={4} maxLength={64} value={roleName} onChange={(event) => setRoleName(event.target.value)} /></label><label>{t("cloudRoleDescription")}<input maxLength={256} value={description} onChange={(event) => setDescription(event.target.value)} /></label></div>
        <label>{t("cloudPermissionSearch")}<input value={filter} onChange={(event) => { setFilter(event.target.value); setPage(0); }} /></label><div className="cloud-permissions-list">{filtered.slice(current * 15, (current + 1) * 15).map((permission) => <label className="check" key={permission.value}><input type="checkbox" checked={selectedPermissions.includes(permission.value)} onChange={(event) => setSelectedPermissions((items) => event.target.checked ? [...items, permission.value] : items.filter((value) => value !== permission.value))} /><code>{permission.value}</code><small>{permission.category}</small></label>)}</div>
        <nav className="pagination"><span>{t("selectedCount", { count: selectedPermissions.length })}</span><span className="spacer" /><button type="button" disabled={!current} onClick={() => setPage(current - 1)}>{t("previous")}</button><span>{current + 1} / {pages}</span><button type="button" disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}>{t("next")}</button><button className="primary" disabled={!selectedPermissions.length}>{t("save")}</button></nav></fieldset></form>
    </> : <>
      <div className="analysis-table cloud-key-table" aria-busy={loading}><table><thead><tr><th>{t("cloudKeyPostfix")}</th><th>{t("cloudUserEmail")}</th><th>{t("apiHistoryTime")}</th><th>{t("operation")}</th></tr></thead><tbody>{keys.map((item) => <tr key={item.id}><td className="mono">{item.prefix}</td><td>{item.createdByEmail}</td><td>{item.createdAt ? new Date(item.createdAt).toLocaleString() : "—"}</td><td><button className="danger" disabled={busy} onClick={() => void mutate("cloudDeleteManagementKey", "cloudDeleteManagementKey", item.id)}>{t("delete")}</button></td></tr>)}</tbody></table></div>
      <div className="action-row"><HelpTip t={t} title={t("cloudManagementKeys")}>{t("cloudManagementKeyHelp")}</HelpTip><span className="spacer" /><button className="primary" disabled={busy} onClick={() => void mutate("cloudCreateManagementKey", "cloudCreateManagementKey", undefined, { managementKey: { accountId: auth.account } })}>{t("create")}</button></div>
      {createdKey && <div className="field-actions"><label className="grow">{t("cloudKey")}<input type={reveal ? "text" : "password"} readOnly value={createdKey} /></label><button aria-label={t(reveal ? "cloudHideKey" : "cloudShowKey")} onClick={() => setReveal(!reveal)}>{reveal ? <EyeOff size={15} /> : <Eye size={15} />}</button><button onClick={() => void navigator.clipboard.writeText(createdKey).catch((reason) => setError(db.databaseError(reason)))}>{t("cloudCopyKey")}</button></div>}
    </>}
    {response && <details><summary>{t("rawResponse")}</summary><pre className="output">{response.body}</pre></details>}{confirmation}
  </section>;
}
