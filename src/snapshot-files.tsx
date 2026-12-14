import { invoke } from "@tauri-apps/api/core";
import { useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Archive, Check, Copy, FileArchive, FolderOpen, ListChecks, Plus, RotateCcw } from "lucide-react";
import { parse } from "lossless-json";
import * as db from "./database";
import { ErrorNotice, type WorkspaceProps } from "./desktop";
import type { Translate } from "./i18n";
import { useMutationConfirmation } from "./mutation-confirmation";
import { SnapshotListPanel, type Snapshot } from "./snapshot-list";

/** 快照页使用当前连接的集合清单，各表单独立选择目标。 */
interface SnapshotProps extends WorkspaceProps {
  /** 可以选取的现有集合。 */ collections: string[];
  /** 恢复成功后重新读取集合目录。 */ refresh: () => Promise<void>;
}

/** 创建和恢复的服务端执行结果。 */
interface Outcome {
  /** 本次操作类型。 */ action: "createSnapshot" | "restoreSnapshot";
  /** 实际提交的目标集合。 */ collection: string;
  /** 创建成功后节点报告的文件名。 */ name?: string;
  /** 服务端返回的原始 JSON。 */ response?: db.Response;
  /** 本地文件恢复成功后的上传字节数。 */ bytes?: number;
}

/** 展示并复制原始响应。较大的正文直接显示，避免再次解析。 */
function SnapshotJson({ response, t }: {
  /** 当前操作的 HTTP 响应。 */ response: db.Response;
  /** 当前语言。 */ t: Translate;
}) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<db.DatabaseError | null>(null);
  const formatted = useMemo(() => {
    if (response.body.length > 128_000) return response.body;
    try { return db.pretty(parse(response.body)); } catch { return response.body; }
  }, [response.body]);
  /** 剪贴板保留节点返回的原文和数字精度。 */
  async function copy() {
    try { await navigator.clipboard.writeText(response.body); setCopied(true); setError(null); }
    catch (reason) { setError(db.databaseError(reason)); }
  }
  return <section className="snapshot-json"><header><h3>{t("snapshotRaw")}</h3>
    <button type="button" className="quiet-button" onClick={() => void copy()}><Copy size={14} />{t(copied ? "copied" : "copy")}</button></header>
    <pre className="output">{formatted}</pre><small className="muted">{t("responseStatus", { status: response.status, ms: response.elapsedMs })}</small>
    <ErrorNotice error={error} t={t} /></section>;
}

/** 创建时选择现有集合，恢复时还可以选择新集合。 */
function CollectionField({ id, names, value, onChange, disabled, restore = false, t }: {
  /** 此表单内的选择框标识。 */ id: string;
  /** 当前连接的集合目录。 */ names: string[];
  /** 当前选项值。 */ value: string;
  /** 更新所属表单的选择。 */ onChange: (value: string) => void;
  /** 请求期间锁定目标。 */ disabled: boolean;
  /** 显示新集合选项，并为已有集合值加前缀，避免与选项值重名。 */ restore?: boolean;
  /** 当前语言。 */ t: Translate;
}) {
  const placeholder = t(names.length || restore ? "chooseTargetCollection" : "noCollections");
  const selectedName = restore ? (value === "new" ? t("newRestoreTarget") : value.slice("existing/".length)) : value;
  return <label htmlFor={id}>{t("target")}<select id={id} required value={value}
    disabled={disabled || (!restore && !names.length)} onChange={(event) => onChange(event.target.value)}>
    <button type="button"><span>{selectedName || placeholder}</span></button>
    <option value="" disabled>{placeholder}</option>
    {names.map((name) => <option key={name} value={restore ? "existing/" + name : name}>{name}</option>)}
    {restore && <option value="new">{t("newRestoreTarget")}</option>}
  </select></label>;
}

/** 各分组保留自己的输入，文件操作使用点击时的连接、集合和快照名称。 */
export function SnapshotWorkspace({ profile, collection, collections, refresh, t }: SnapshotProps) {
  const [selectedTab, setGroup] = useState<"snapshotCreateTab" | "restoreSnapshot" | "snapshotList">("snapshotCreateTab");
  const group = profile.readOnly ? "snapshotList" : selectedTab;
  const [createChoice, setCreateChoice] = useState(collection);
  const [restoreChoice, setRestoreChoice] = useState(collection ? "existing/" + collection : "");
  const [newName, setNewName] = useState("");
  const [source, setSource] = useState<"file" | "url">("file");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState("");
  const [priority, setPriority] = useState("snapshot");
  const [checksum, setChecksum] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [error, setError] = useState<db.DatabaseError | null>(null);
  const [busy, setBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const running = useRef(false);
  const scope = `${profile.id}:${collection}`;
  const revision = useRef(0);
  const { confirmation, confirmMutation } = useMutationConfirmation(t, scope);
  // 切换资源保留快照标签与恢复来源，清除上一个目标的执行结果。
  useLayoutEffect(() => {
    setCreateChoice(collection);
    setRestoreChoice(collection ? "existing/" + collection : "");
    setOutcome(null); setError(null); setSubmitting(false);
    running.current = false; setBusy(false);
    return () => { ++revision.current; };
  }, [scope]);
  useLayoutEffect(() => { setApiKey(""); }, [profile.id]);
  const createTarget = collections.includes(createChoice) ? createChoice : "";
  const restoreValue = restoreChoice === "new" || collections.includes(restoreChoice.slice("existing/".length)) ? restoreChoice : "";
  const restoreTarget = restoreValue === "new" ? newName.trim() : restoreValue.slice("existing/".length);
  const existingName = restoreValue === "new" && collections.includes(restoreTarget);
  const creating = group === "snapshotCreateTab";

  /** 从打开确认框或文件选择器起锁定表单，防止重复执行。 */
  async function run(task: () => Promise<void>, onError: (issue: db.DatabaseError) => void) {
    if (running.current) return;
    const ticket = revision.current;
    running.current = true; setBusy(true);
    try { await task(); } catch (reason) { if (ticket === revision.current) onError(db.databaseError(reason)); }
    finally { if (ticket === revision.current) { running.current = false; setBusy(false); } }
  }

  /** 创建与恢复分别校验、确认自己的目标，结果区显示本次请求的响应。 */
  function submit(event: FormEvent) {
    event.preventDefault();
    const action = creating ? "createSnapshot" : "restoreSnapshot";
    const target = creating ? createTarget : restoreTarget;
    const ticket = revision.current;
    if (!target || profile.readOnly || (!creating && (existingName || !(source === "file" ? file : url.trim())))) return;
    void run(async () => {
      if (!await confirmMutation({ action: t(action), details: { name: profile.name, target,
        snapshotFile: !creating && source === "file" ? file : undefined, snapshotUrl: !creating && source === "url" ? url.trim() : undefined,
        snapshotPriority: !creating ? priority : undefined }, consequence: creating ? undefined : "snapshotRestoreEffect" })) return;
      setError(null); setSubmitting(true);
      try {
        const route = db.collectionPath(target) + "/snapshots";
        if (creating) {
          const response = await db.request(profile.id, "POST", route + "?wait=true");
          const name = db.result<Snapshot | null>(response)?.name;
          if (ticket === revision.current) setOutcome({ action, collection: target, name, response });
        } else {
          if (source === "file") {
            const { bytes } = await invoke<{ /** 已上传字节数。 */ bytes: number }>("upload_snapshot", {
              id: profile.id, collection: target, path: file, priority, checksum: checksum.trim() || null });
            if (ticket === revision.current) setOutcome({ action, collection: target, bytes });
          } else {
            const body = { location: url.trim(), priority, checksum: checksum.trim() || undefined, api_key: apiKey || undefined };
            const response = await db.request(profile.id, "PUT", route + "/recover?wait=true", JSON.stringify(body));
            if (ticket === revision.current) setOutcome({ action, collection: target, response });
          }
          await refresh();
          if (ticket === revision.current && restoreValue === "new") { setRestoreChoice("existing/" + target); setNewName(""); }
        }
      } catch (reason) {
        if (ticket === revision.current) setOutcome(null);
        throw reason;
      } finally { if (ticket === revision.current) setSubmitting(false); }
    }, setError);
  }

  return <section className="panel snapshot-workspace">
    <div className="snapshot-toolbar"><nav className="tabs" aria-label={t("operation")}>
      {(["snapshotCreateTab", "restoreSnapshot", "snapshotList"] as const).map((tab) =>
        <button key={tab} type="button" aria-current={group === tab} disabled={busy || (profile.readOnly && tab !== "snapshotList")}
          onClick={() => { if (group !== tab) { setGroup(tab); setOutcome(null); setError(null); } }}>{t(tab)}</button>)}
    </nav></div>
    {group === "snapshotList" ? <SnapshotListPanel key={profile.id} profile={profile} collection={collection} busy={busy} run={run} t={t} /> :
      <div className="snapshot-columns">
        {creating ?
          <article className="operation-card"><header className="operation-card-heading"><Archive size={17} /><h2>{t("createSnapshot")}</h2></header>
            <form className="snapshot-body snapshot-create" onSubmit={submit}>
              <div className="field-actions">
                <CollectionField id="snapshot-create-target" names={collections} value={createTarget} t={t} disabled={busy || profile.readOnly}
                  onChange={(value) => { setCreateChoice(value); setOutcome(null); setError(null); }} />
                <button className="primary" type="submit" aria-label={t("createSnapshot")} disabled={busy || !createTarget || profile.readOnly}>
                  <Plus size={15} aria-hidden="true" />{t("create")}
                </button>
              </div>
            </form></article>
        : <article className="operation-card"><header className="operation-card-heading"><RotateCcw size={17} /><h2>{t("restoreSnapshot")}</h2></header>
          <form className="snapshot-body snapshot-form" onSubmit={submit}>
            <CollectionField id="snapshot-restore-target" names={collections} value={restoreValue} restore disabled={busy} t={t}
              onChange={(value) => { setRestoreChoice(value); setOutcome(null); setError(null); }} />
            {restoreValue === "new" && <label>{t("collectionName")}<input required value={newName} disabled={busy} aria-invalid={existingName}
              onChange={(event) => setNewName(event.target.value)} />{existingName && <span role="alert">{t("snapshotNameInUse")}</span>}</label>}
            <label>{t("snapshotSource")}<select id="snapshot-source" value={source} disabled={busy} onChange={(event) => setSource(event.target.value as "file" | "url")}>
              <option value="file">{t("snapshotFile")}</option><option value="url">{t("snapshotUrl")}</option></select></label>
            {source === "file" ? <div className="snapshot-file-input"><button type="button" disabled={busy} onClick={() => void run(async () => {
              setError(null);
              const ticket = revision.current;
              const path = await invoke<string | null>("pick_snapshot_file", { save: false });
              if (path && ticket === revision.current) setFile(path);
            }, setError)}><FolderOpen size={15} />{t("selectFile")}</button>{file && <span title={file}>{file}</span>}</div>
              : <label>{t("snapshotUrl")}<input required value={url} placeholder="https://example.com/backup.snapshot" disabled={busy} onChange={(event) => setUrl(event.target.value)} /></label>}
            <div className="field-actions snapshot-restore-actions">
              <details className="snapshot-options"><summary>{t("restoreOptions")}</summary>
                <label>{t("snapshotPriority")}<select value={priority} disabled={busy} onChange={(event) => setPriority(event.target.value)}>
                  {["snapshot", "replica", "no_sync"].map((value) => <option key={value}>{value}</option>)}</select></label>
                <label>{t("snapshotChecksum")}<input pattern="[a-fA-F0-9]{64}" value={checksum} disabled={busy} onChange={(event) => setChecksum(event.target.value)} /></label>
                {source === "url" && <label>{t("snapshotSourceKey")}<input type="password" autoComplete="off" value={apiKey} disabled={busy} onChange={(event) => setApiKey(event.target.value)} /></label>}
              </details>
              <button type="submit" className="primary" aria-label={t("restoreSnapshot")}
                disabled={busy || !restoreTarget || existingName || profile.readOnly || !(source === "file" ? file : url.trim())}>
                <RotateCcw size={15} aria-hidden="true" />{t("restore")}
              </button>
            </div>
          </form></article>}
      <article className="operation-card snapshot-result" aria-busy={submitting}><header className="operation-card-heading"><ListChecks size={17} /><h2>{t("snapshotResult")}</h2></header>
        <div className="snapshot-body"><ErrorNotice error={error} t={t} />
          {outcome ? <><p className="snapshot-completed" role="status"><Check size={16} />{submitting ? t("responsePending") : t("snapshotFinished", { action: t(outcome.action) })}</p>
            <dl className="snapshot-result-fields"><dt>{t("target")}</dt><dd>{outcome.collection}</dd>
              {outcome.name && <><dt>{t("snapshotName")}</dt><dd className="snapshot-filename">{outcome.name}</dd></>}</dl>
            {outcome.bytes != null && <p>{t("snapshotBytes", { bytes: outcome.bytes })}</p>}
            {outcome.response && <SnapshotJson response={outcome.response} t={t} />}</> :
            !error && <div className="response-empty" role="status"><FileArchive size={24} /><p>{t(submitting ? "responsePending" : "noResponse")}</p></div>}
        </div></article>
    </div>}
    {confirmation}
  </section>;
}
