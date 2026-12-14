import { HelpTip } from "./help-tip";
import { RefreshCw } from "lucide-react";
import { collections as readCollections } from "./database";
import { compactFilter } from "./filter-model";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { databaseError, type DatabaseError, type Profile } from "./database";
import { ErrorNotice, type WorkspaceProps } from "./desktop";
import { useMutationConfirmation } from "./mutation-confirmation";

/** Rust 任务命令支持的传输方向。 */
type Kind = "import" | "export" | "copy";

/** 导入和导出的文件编码。 */
type Format = "jsonl" | "csv" | "parquet";

/** Rust 后台的任务状态。 */
type Status = "running" | "cancelling" | "completed" | "cancelled" | "partial" | "failed";

/** 导入行或写入批次数组中的错误位置信息。 */
interface Issue {
  /** 从 1 开始的首行位置。 */
  first: number;
  /** 从 1 开始的结束位置。 */
  last: number;
  /** 写入可能已生效，需查看目标状态。 */
  outcomeUnknown: boolean;
  /** 技术错误原文。 */
  detail: string;
}

/** 后台任务的当前计数。 */
interface Progress {
  /** 已读取记录数。 */
  read: number;
  /** 已确认写入的记录数。 */
  written: number;
  /** 无效或被拒绝的记录数。 */
  failed: number;
  /** 待读取服务端状态确认的记录数。 */
  uncertain: number;
  /** 前 100 条可检查的错误。 */
  issues: Issue[];
}

/** 在任务面板呈现的一条后台任务。 */
interface Job {
  /** 程序为任务分配的 UUID。 */
  id: string;
  /** 任务方向。 */
  kind: Kind;
  /** 任务发起的连接 UUID。 */
  connectionId: string;
  /** 任务发起时填写的集合。 */
  collection: string;
  /** 后台当前状态。 */
  status: Status;
  /** 可持续更新的记录数。 */
  progress: Progress;
  /** 提前终止时的错误详情。 */
  error: string | null;
}

/** 任务页使用同一份连接清单，让迁移源与目标可分别选择。 */
interface TransferProps extends WorkspaceProps {
  /** 当前连接的集合目录。 */ collections: string[];
  /** 当前连接目录是否正在刷新。 */ listing: boolean;
  /** 刷新当前连接目录。 */ refresh: () => Promise<void>;
  /** 所有已保存的连接。 */
  profiles: Profile[];
}

/** 任务方向对应进度列表和表单的语言键。 */
const labels = { import: "import", export: "export", copy: "copyPoints" } as const;

/** 每条示例条件占一行，便于对照源集合的 Payload 修改字段名和值。 */
const categoryCondition = '{"key": "category", "match": {"value": "books"}}';
const priceCondition = '{"key": "price", "range": {"gte": 10, "lte": 50}}';
const filterExamples = [
  { label: "filterExampleMatch", json: `{\n  "must": [${categoryCondition}]\n}` },
  { label: "filterExampleRange", json: `{\n  "must": [${priceCondition}]\n}` },
  { label: "filterExampleBoth", json: `{\n  "must": [\n    ${categoryCondition},\n    ${priceCondition}\n  ]\n}` },
] as const;

/** 启动、查看和取消后台任务。界面卸载时只停止轮询，任务在 Rust 中继续。 */
export function TransferView({ profile, collection, profiles, collections, listing, refresh, t }: TransferProps) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [kind, setKind] = useState<Kind>(profile.readOnly ? "export" : "import");
  const [sourceCollection, setSourceCollection] = useState(collection);
  const [targetId, setTargetId] = useState("");
  const [targetCollection, setTargetCollection] = useState("");
  const [createTarget, setCreateTarget] = useState(false);
  const [newTargetCollection, setNewTargetCollection] = useState("");
  const [targetRevision, setTargetRevision] = useState(0);
  const [targetCatalog, setTargetCatalog] = useState<{
    /** 目录所属的目标连接，切换时立即隔离旧列表。 */ id: string;
    /** 该目标连接返回的集合名称。 */ names: string[];
    /** 仅属于此目标的目录错误。 */ error: DatabaseError | null;
  } | null>(null);
  const [targetLoading, setTargetLoading] = useState(false);
  // 新建复制目标由后台任务完成；只在任务结束后重读对应目标目录。
  const targetRefreshJobs = useRef(new Map<string, string>());
  const currentTarget = useRef(targetId);
  currentTarget.current = targetId;
  /** 更新任务记录，已结束的新建复制任务同步刷新对应目标目录。 */
  function receiveJobs(entries: Job[]) {
    setJobs(entries);
    let reloadTarget = false;
    for (const job of entries) {
      if (job.status === "running" || job.status === "cancelling") continue;
      const target = targetRefreshJobs.current.get(job.id);
      if (!target) continue;
      targetRefreshJobs.current.delete(job.id);
      if (target === currentTarget.current) reloadTarget = true;
    }
    if (reloadTarget) setTargetRevision((value) => value + 1);
  }
  const destination = profiles.find((item) => item.id === targetId && !item.readOnly);
  const targetNames = targetCatalog?.id === targetId ? targetCatalog.names : [];
  const targetError = targetCatalog?.id === targetId ? targetCatalog.error : null;
  const loadingTarget = !!destination && (targetLoading || targetCatalog?.id !== targetId);
  const selectedSource = collections.includes(sourceCollection) ? sourceCollection : "";
  const selectedTarget = targetNames.includes(targetCollection) ? targetCollection : "";
  const targetName = createTarget ? newTargetCollection.trim() : selectedTarget;
  const duplicateTarget = createTarget && targetNames.includes(targetName);
  const sameTarget = kind === "copy" && targetId === profile.id && targetName === selectedSource;
  const missingTarget = !destination || loadingTarget || !!targetError || !targetName || duplicateTarget || sameTarget;
  const [file, setFile] = useState("");
  const [format, setFormat] = useState<Format>("jsonl");
  const [mapping, setMapping] = useState({ id: "id", vector: "vector", payload: "payload" });
  const [sample, setSample] = useState("");
  const [filter, setFilter] = useState("");
  const filterInput = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState<DatabaseError | null>(null);
  const [busy, setBusy] = useState(false);
  const scope = `${profile.id}:${collection}`;
  const revision = useRef(0);
  const { confirmMutation, confirmation } = useMutationConfirmation(t, scope);
  // 导入目标、导出或复制的源跟随侧栏。复制目的地属于独立连接。
  useLayoutEffect(() => {
    setSourceCollection(collection);
    setError(null); setBusy(false);
    return () => { ++revision.current; };
  }, [scope]);
  useLayoutEffect(() => {
    if (profile.readOnly && kind === "import") {
      setKind("export"); setFile(""); setSample("");
    }
  }, [profile.readOnly, kind]);
  // 目标连接可快速切换，过时目录回包不能填进新连接的选项。
  useEffect(() => {
    if (kind !== "copy" || !destination) return;
    let alive = true;
    setTargetLoading(true);
    readCollections(destination.id).then((names) => {
      if (alive) setTargetCatalog({ id: destination.id, names: names.sort((a, b) => a.localeCompare(b)), error: null });
    }).catch((reason) => {
      if (alive) setTargetCatalog({ id: destination.id, names: [], error: databaseError(reason) });
    }).finally(() => { if (alive) setTargetLoading(false); });
    return () => { alive = false; };
  }, [kind, destination?.id, targetRevision]);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    /** 轮询只在上一次 IPC 完成后再安排，避免小窗口或 CPU 繁忙时请求堆积。 */
    async function poll() {
      try {
        const entries = await invoke<Job[]>("list_transfers");
        if (alive) receiveJobs(entries);
      } catch (reason) { if (alive) setError(databaseError(reason)); }
      if (alive) timer = setTimeout(() => void poll(), 700);
    }
    void poll();
    return () => { alive = false; clearTimeout(timer); };
  }, []);

  /** 打开系统选择框，取消时保留原来的文件路径。 */
  async function pickFile() {
    const ticket = revision.current;
    setError(null);
    try {
      const selection = await invoke<string | null>("pick_transfer_file", { save: kind === "export", format });
      if (selection && ticket === revision.current) { setFile(selection); setSample(""); }
    } catch (reason) { if (ticket === revision.current) setError(databaseError(reason)); }
  }

  /** 读取转换后的前五条记录，让用户在写入数据库前确认字段映射。 */
  async function preview() {
    const ticket = revision.current;
    setBusy(true);
    setError(null);
    setSample("");
    try {
      const rows = await invoke<string>("preview_transfer_file", { file, format, mapping });
      if (ticket === revision.current) setSample(rows);
    } catch (reason) { if (ticket === revision.current) setError(databaseError(reason)); }
    finally { if (ticket === revision.current) setBusy(false); }
  }

  /** 请求后台启动任务。确认框显示实际写入的目标。 */
  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !selectedSource || (kind === "copy" ? missingTarget : !file)) return;
    const ticket = revision.current;
    setError(null); setBusy(true);
    try {
      const condition = kind === "import" ? null : compactFilter(filter) || null;
      if (kind !== "export" && !(await confirmMutation({
        action: t(labels[kind]),
        details: {
          source: profile.name,
          sourceCollection: selectedSource,
          destination: kind === "copy" ? destination?.name : profile.name,
          destinationCollection: kind === "copy" ? targetName : selectedSource,
          transferFile: kind === "import" ? file : undefined,
        },
      }))) return;
      if (ticket !== revision.current) return;
      const jobId = await invoke<string>("start_transfer", { request: {
        kind, connectionId: profile.id, collection: selectedSource,
        file: kind === "copy" ? null : file,
        format, mapping,
        targetId: kind === "copy" ? targetId : null,
        targetCollection: kind === "copy" ? targetName : null,
        createTarget: kind === "copy" && createTarget,
        filter: condition,
      } });
      if (kind === "copy" && createTarget) targetRefreshJobs.current.set(jobId, targetId);
      if (ticket === revision.current) receiveJobs(await invoke<Job[]>("list_transfers"));
    } catch (reason) { if (ticket === revision.current) setError(databaseError(reason)); }
    finally { if (ticket === revision.current) setBusy(false); }
  }

  /** 后台收到取消请求后会停止提交新批次。 */
  async function cancel(id: string) {
    try {
      await invoke("cancel_transfer", { id });
      setJobs(await invoke<Job[]>("list_transfers"));
    } catch (reason) { setError(databaseError(reason)); }
  }

  return <section className="panel transfer-page">
    <form className="form-grid" onSubmit={(event) => void start(event)}>
      <div className="wide field-actions">
        <label>{t("operation")}<select disabled={busy} value={kind} onChange={(event) => { setKind(event.target.value as Kind); setFile(""); setSample(""); }}>
          <option value="import" disabled={profile.readOnly}>{t("import")}</option><option value="export">{t("export")}</option><option value="copy">{t("copyPoints")}</option>
        </select></label>
        <label htmlFor="transfer-source">{t(kind === "import" ? "destinationCollection" : "source")}
          <span className="collection-target-controls" aria-busy={listing}>
            <select id="transfer-source" required disabled={busy || !collections.length} value={selectedSource}
              onChange={(event) => { setSourceCollection(event.target.value); setSample(""); setError(null); }}>
              <option value="" disabled>{t(listing ? "loading" : collections.length ? "selectCollection" : "noCollections")}</option>
              {collections.map((name) => <option key={name} value={name} title={name}>{name}</option>)}
            </select>
            <button type="button" disabled={busy || listing} aria-label={t("refreshSourceCollections")} title={t("refreshSourceCollections")} onClick={() => void refresh()}><RefreshCw size={15} /></button>
          </span>
        </label>
        <button className="primary" type="submit" disabled={busy || !selectedSource || (kind === "copy" ? missingTarget : !file)}>{t("startTask")}</button>
      </div>
      {kind === "copy" ? <>
        <label>{t("destination")}<select id="transfer-destination-connection" required disabled={busy} value={destination ? targetId : ""} onChange={(event) => { setTargetId(event.target.value); setTargetCollection(""); setNewTargetCollection(""); setError(null); }}>
          <option value="">—</option>
          {profiles.filter((item) => !item.readOnly).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label htmlFor="transfer-target">{t("destinationCollection")}
          <span className="collection-target-controls" aria-busy={loadingTarget}>
            {createTarget ? <input id="transfer-target" required disabled={busy || !destination} value={newTargetCollection} aria-invalid={duplicateTarget || sameTarget}
              placeholder={t("newCollectionName")} onChange={(event) => setNewTargetCollection(event.target.value)} /> :
              <select id="transfer-target" required disabled={busy || !destination || loadingTarget || !!targetError || !targetNames.length} value={selectedTarget}
                onChange={(event) => { setTargetCollection(event.target.value); setError(null); }}>
                <option value="" disabled>{t(!destination ? "selectConnection" : loadingTarget ? "loading" : targetError ? "listUnavailable" : targetNames.length ? "chooseTargetCollection" : "noCollections")}</option>
                {targetNames.map((name) => <option key={name} value={name} title={name}>{name}</option>)}
              </select>}
            <button type="button" disabled={busy || !destination || loadingTarget} aria-label={t("refreshTargetCollections")} title={t("refreshTargetCollections")}
              onClick={() => setTargetRevision((value) => value + 1)}><RefreshCw size={15} /></button>
          </span>
        </label>
        <label className="check wide"><input type="checkbox" disabled={busy} checked={createTarget} onChange={(event) => setCreateTarget(event.target.checked)} />{t("cloneTarget")}<HelpTip t={t} title={t("cloneTarget")}>{t("cloneTargetHelp")}</HelpTip></label>
        {duplicateTarget && <p className="notice error wide" role="alert">{t("collectionExists")}</p>}
        {sameTarget && <p className="notice error wide" role="alert">{t("sameTransferCollection")}</p>}
        <div className="wide"><ErrorNotice error={targetError} t={t} /></div>
      </> : <>
        <label><span className="field-title">{t("fileFormat")}<HelpTip t={t} title={t("fileFormat")}>{t(kind === "export" ? "exportHelp" : format === "jsonl" ? "importHelp" : "columnHelp")}</HelpTip></span><select disabled={busy} value={format} onChange={(event) => { setFormat(event.target.value as Format); setFile(""); setSample(""); }}>
          <option value="jsonl">JSONL</option><option value="csv">CSV</option><option value="parquet">Parquet</option>
        </select></label>
        <div className="wide action-row filter-row">
        <label className="grow">{t("transferFile")}<input readOnly value={file} /></label>
        <button type="button" disabled={busy} onClick={() => void pickFile()}>{t("selectFile")}</button>
        {kind === "import" && <button type="button" disabled={busy || !file} onClick={() => void preview()}>{t("samplePreview")}</button>}
        </div>
        {kind === "import" && format !== "jsonl" && ([
          ["id", "idColumn"], ["vector", "vectorColumn"], ["payload", "payloadColumn"],
        ] as const).map(([field, label]) =>
          <label key={field}>{t(label)}<input required={field !== "payload"} value={mapping[field]} onChange={(event) => {
            setMapping((current) => ({ ...current, [field]: event.target.value })); setSample("");
          }} /></label>
        )}
        {sample && <div className="wide"><h3>{t("sampleResult")}</h3><pre className="output">{sample}</pre></div>}
      </>}
      {kind !== "import" && <div className="wide transfer-filter">
        <div className="transfer-filter-heading">
          <span className="field-title"><label htmlFor="transfer-filter">{t("filter")}</label><HelpTip t={t} title={t("filter")}><span>{t(kind === "export" ? "emptyExportFilter" : "emptyCopyFilter")}</span><span>{t("transferFilterFields")}</span></HelpTip></span>
          <select value="" aria-label={t(filter.trim() ? "replaceFilterExample" : "insertFilterExample")} onChange={(event) => {
            const example = filterExamples.find((item) => item.label === event.target.value);
            if (example) { setFilter(example.json); filterInput.current?.focus(); }
          }}>
            <option value="" disabled>{t(filter.trim() ? "replaceFilterExample" : "insertFilterExample")}</option>
            {filterExamples.map(({ label }) => <option key={label} value={label}>{t(label)}</option>)}
          </select>
        </div>
        <textarea id="transfer-filter" ref={filterInput} className="code" rows={3} spellCheck={false}
          placeholder={filterExamples[0].json} value={filter} disabled={busy} onChange={(event) => setFilter(event.target.value)} />
      </div>}
    </form>
    {confirmation}
    <ErrorNotice error={error} t={t} />
    <h2 className="result-heading">{t("recentTasks")}</h2>
    {!jobs.length && <p className="muted">{t("tasksEmpty")}</p>}
    {jobs.map((job) => <article key={job.id} className="transfer-job">
      <div className="action-row">
        <strong>{t(labels[job.kind])}</strong>
        <span>{profiles.find((item) => item.id === job.connectionId)?.name ?? job.connectionId} / {job.collection}</span>
        <span className="spacer" /><span className="tag">{t(job.status)}</span>
        {job.status === "running" && <button onClick={() => void cancel(job.id)}>{t("cancelTask")}</button>}
      </div>
      <div className="action-row muted">
        <span>{t("readRows", { count: job.progress.read })}</span><span>{t("writtenRows", { count: job.progress.written })}</span>
        <span>{t("failedRows", { count: job.progress.failed })}</span><span>{t("uncertainRows", { count: job.progress.uncertain })}</span>
      </div>
      {(job.error || job.progress.issues.length > 0) && <details className="advanced"><summary>{t("taskErrors")}</summary>
        <pre className="output">{[job.error, ...job.progress.issues.map((issue) =>
          `${issue.first}–${issue.last}: ${issue.outcomeUnknown ? `${t("unknownOutcome")} ` : ""}${issue.detail}`)].filter(Boolean).join("\n")}</pre>
      </details>}
    </article>)}
  </section>;
}
