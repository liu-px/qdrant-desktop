import { HelpTip } from "./help-tip";
import { useSwitchRead } from "./workspace-switch";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { RefreshCw } from "lucide-react";
import * as db from "./database";
import type { Message, Translate } from "./i18n";
import { ErrorNotice, type WorkspaceProps } from "./desktop";
import { useMutationConfirmation } from "./mutation-confirmation";

/** 系统菜单中的集合资源页和实例配额页。 */
export type MonitorMode = "optimizationView" | "quotaView";

/** 请求使用页面当前的连接，轮询等待上次响应完成后再计时。 */
function useMonitor<T>(id: string, path: string, poll: boolean, refreshRevision = 0) {
  const read = () => db.request(id, "GET", path).then(db.result<T>);
  const { initial, skipFirstRead } = useSwitchRead(path, read);
  const [data, setData] = useState<T | null>(initial?.data ?? null);
  const [error, setError] = useState<db.DatabaseError | null>(initial?.error ?? null);
  const [loading, setLoading] = useState(!initial);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (skipFirstRead.current) { skipFirstRead.current = false; return; }
    let alive = true,
      timer: ReturnType<typeof setTimeout>;
    async function fetchData() {
      setLoading(true);
      try {
        const result = await read();
        if (alive) {
          setData(result);
          setError(null);
        }
      } catch (e) {
        if (alive) setError(db.databaseError(e));
      } finally {
        if (alive) {
          setLoading(false);
          if (poll) timer = setTimeout(fetchData, 5000);
        }
      }
    }
    void fetchData();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [id, path, poll, revision, refreshRevision]);
  return { data, error, loading, refresh: () => setRevision((v) => v + 1) };
}

/** Qdrant 内存报告按资源层级嵌套，每个叶子给出一组字节数。 */
const memoryColumns = {
  disk_bytes: "memDisk",
  ram_bytes: "memRam",
  cached_bytes: "memCached",
  expected_cache_bytes: "memExpected",
} as const;
const componentLabels: Record<string, Message> = {
  total: "memTotal",
  vectors: "vector",
  sparse_vectors: "memSparse",
  payload: "payload",
  payload_index: "memPayloadIndex",
  index: "memIndex",
  storage: "memStorage",
  quantization: "memQuant",
  id_tracker: "memTracker",
};

/** 保留未知组件和服务端的命名字段，逐层展开存储、索引和量化数据。 */
function memoryRows(data: unknown, t: Translate, prefix: string[] = []): { path: string; bytes: Record<string, unknown> }[] {
  if (!data || typeof data !== "object") return [];
  if (Array.isArray(data))
    return data.flatMap((item, i) =>
      memoryRows(item, t, [...prefix, String(item?.name ?? item?.field_name ?? i + 1) || t("defaultVector")]),
    );
  const record = data as Record<string, unknown>;
  if (Object.keys(memoryColumns).some((key) => key in record)) return [{ path: prefix.join(" / "), bytes: record }];
  return Object.entries(record).flatMap(([key, value]) =>
    memoryRows(value, t, key === "other" ? prefix : [...prefix, componentLabels[key] ? t(componentLabels[key]!) : key]),
  );
}

/** 以二进制容量单位显示字节数，原始计数保留在悬停提示中。 */
function sizeText(value: unknown) {
  if (value == null) return "—";
  const bytes = Number(value),
    units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  const i = bytes > 0 ? Math.min(units.length - 1, Math.floor(Math.log2(bytes) / 10)) : 0;
  return (
    new Intl.NumberFormat(document.documentElement.lang, { maximumFractionDigits: 1 }).format(bytes / 1024 ** i) +
    " " +
    units[i]
  );
}

/** 一个优化任务的阶段及其递归子阶段。 */
interface Stage {
  /** 服务端阶段名。 */ name: string;
  /** 开始时间。 */ started_at?: string;
  /** 结束时间。 */ finished_at?: string;
  /** 已完成阶段的耗时。 */ duration_sec?: unknown;
  /** 已完成的工作量。 */ done?: unknown;
  /** 总工作量。 */ total?: unknown;
  /** 按时间组织的子阶段。 */ children?: Stage[];
}
/** 运行、排队或已完成的优化任务。 */
interface Optimization {
  /** 任务标识，排队时可能尚未分配。 */ uuid?: string;
  /** 服务端优化器名称。 */ optimizer: string;
  /** 完成、运行、取消或失败原因。 */ status?: unknown;
  /** 涉及的段。 */ segments?: { /** 段 ID。 */ uuid: string; /** 段中点数。 */ points_count: unknown }[];
  /** 阶段时间线。 */ progress?: Stage;
}
/** 本次读取的优化任务队列和计数。 */
interface OptimizationReport {
  /** 等待点数与空闲段数。 */ summary: { /** 排队的点。 */ queued_points: unknown; /** 空闲段。 */ idle_segments: unknown };
  /** 正在运行。 */ running: Optimization[];
  /** 预计等待。 */ queued?: Optimization[];
  /** 最近结束的任务。 */ completed?: Optimization[];
}

/** 时间戳按界面语言与用户时区展示，缺失值保留为空。 */
function localTime(value?: string) {
  if (!value) return "";
  const stamp = new Date(value);
  return Number.isNaN(stamp.getTime()) ? value : stamp.toLocaleString(document.documentElement.lang);
}
/** 逐级展示真实阶段的起止、耗时和完成进度。 */
function StageTimeline({ stage }: { /** 当前阶段。 */ stage: Stage }) {
  return (
    <li>
      <strong>{stage.name}</strong>{" "}
      <span className="muted">
        {localTime(stage.started_at)} {stage.finished_at && " → " + localTime(stage.finished_at)}
        {stage.duration_sec != null && " · " + Number(stage.duration_sec).toFixed(2) + " s"}
      </span>
      {stage.total != null && Number(stage.total) > 0 && (
        <progress max={Number(stage.total)} value={Number(stage.done ?? 0)} />
      )}
      {!!stage.children?.length && (
        <ol>
          {stage.children.map((s, i) => (
            <StageTimeline key={i} stage={s} />
          ))}
        </ol>
      )}
    </li>
  );
}

/** 展开内存明细时读取当前集合的报告。 */
export function CollectionMemory({ profile, collection, t, revision }: WorkspaceProps & {
  /** 跟随工作区刷新，读取期间保留上一次的内存报告。 */ revision: number;
}) {
  const state = useMonitor<Record<string, unknown>>(profile.id, db.collectionPath(collection) + "/memory", false, revision);
  if (state.error) return <><ErrorNotice error={state.error} t={t} />
    {state.error.code === "not_found" && <p className="muted">{t("featureUnsupported")}</p>}</>;
  if (!state.data) return <p role="status">{t(state.loading ? "loading" : "notReported")}</p>;
  return (
    <div className="analysis-table" role="region" aria-label={t("memoryView")} tabIndex={0}>
      <table>
        <thead>
          <tr>
            <th>{t("resourceComponent")}</th>
            {Object.values(memoryColumns).map((k) => (
              <th key={k}>{t(k)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {memoryRows(state.data, t).map((row, i) => (
            <tr key={i}>
              <th scope="row">{row.path}</th>
              {Object.keys(memoryColumns).map((k) => (
                <td key={k} title={db.pointId(row.bytes[k])}>
                  {sizeText(row.bytes[k])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 查看当前集合的优化队列，可开启自动刷新。 */
function CollectionMonitor({ profile, collection, t }: WorkspaceProps) {
  const [poll, setPoll] = useState(false);
  const state = useMonitor<OptimizationReport>(profile.id,
    db.collectionPath(collection) + "/optimizations?with=queued,completed&completed_limit=50", poll);
  const report = state.data;
  const [triggering, setTriggering] = useState(false), [triggerError, setTriggerError] = useState<db.DatabaseError | null>(null);
  const [triggered, setTriggered] = useState(false);
  const { confirmation, confirmMutation } = useMutationConfirmation(t, profile.id + ":" + collection);
  async function trigger() {
    setTriggering(true); setTriggered(false); setTriggerError(null);
    try {
      if (!await confirmMutation({ action: t("triggerOptimizers"), details: { name: profile.name, target: collection }, body: "{}" })) return;
      await db.request(profile.id, "PATCH", db.collectionPath(collection), "{}");
      setTriggered(true); state.refresh();
    } catch (e) { setTriggerError(db.databaseError(e)); } finally { setTriggering(false); }
  }
  return (
    <section className="panel monitor-page">
      <div className="analysis-card">
        <header>
          <h2>{collection}</h2>
          <div className="action-row">
            <label className="check">
              <input type="checkbox" checked={poll} onChange={(e) => setPoll(e.target.checked)} />
              {t("autoRefresh")}
            </label>
            <button disabled={triggering || profile.readOnly} onClick={() => void trigger()}>{t("triggerOptimizers")}</button>
            <button disabled={state.loading} onClick={state.refresh}>
              <RefreshCw size={15} />{t("refresh")}
            </button>
          </div>
        </header>
        <ErrorNotice error={triggerError ?? state.error} t={t} />
        <p className="operation-feedback" role="status">{triggered ? t("optimizerTriggered") : ""}</p>
        {state.error?.code === "not_found" && <p>{t("featureUnsupported")}</p>}
        {!report && state.loading && <p role="status">{t("loading")}</p>}
        {report && (
          <>
            <div className="analysis-metrics">
              <div>
                {t("optQueuedPoints")}
                <strong>{db.pointId(report.summary.queued_points)}</strong>
              </div>
              <div>
                {t("optIdle")}
                <strong>{db.pointId(report.summary.idle_segments)}</strong>
              </div>
            </div>
            {(
              [
                ["optActive", report.running],
                ["optQueued", report.queued],
                ["optHistory", report.completed],
              ] as const
            ).map(([label, items]) => (
              <section key={label}>
                <h3>
                  {t(label)} · {items?.length ?? 0}
                </h3>
                {items?.length ? (
                  <div className="analysis-table">
                    <table>
                      <thead>
                        <tr>
                          <th>{t("optName")}</th>
                          <th>{t("taskStatus")}</th>
                          <th>{t("optStages")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {items.map((item, i) => (
                          <tr key={item.uuid ?? i}>
                            <td>{item.optimizer}</td>
                            <td>
                              {typeof item.status === "string"
                                ? item.status
                                : item.status
                                  ? db.pretty(item.status)
                                  : t(label)}
                            </td>
                            <td>
                              {item.progress && (
                                <ol className="stage-timeline">
                                  <StageTimeline stage={item.progress} />
                                </ol>
                              )}
                              {!!item.segments?.length && (
                                <details>
                                  <summary>
                                    {t("segments")} · {item.segments.length}
                                  </summary>
                                  {item.segments.map((s) => (
                                    <div key={s.uuid}>
                                      {s.uuid} · {db.pointId(s.points_count)}
                                    </div>
                                  ))}
                                </details>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="muted">{t("optNone")}</p>
                )}
    </section>
            ))}
          </>
        )}
      </div>
      {confirmation}
    </section>
  );
}

/** 服务端阈值和表单标签。空输入会从配置中移除此字段。 */
const quotaLimits = {
  max_resident_memory_percent: "quotaRam",
  max_disk_usage_percent: "quotaDisk",
  release_margin_percent: "quotaMargin",
} as const;
type Limit = keyof typeof quotaLimits;
/** 节点当前测得的资源利用率。缺失表示服务端未提供。 */
interface Usage {
  /** 进程使用的内存占比。 */ resident_memory_percent?: unknown;
  /** 存储所在文件系统的磁盘使用占比。 */ disk_usage_percent?: unknown;
}
/** 实例配额配置以及节点用量。 */
interface Quotas {
  /** 服务端的完整可写配置，提交时保留未知字段。 */ config: Record<string, unknown>;
  /** 当前节点用量。 */ usage: Usage;
  /** 分布式实例中有响应的节点。 */ peers?: Record<string, Usage>;
}
/** 比较配置时忽略服务端对象键顺序。 */
function quotaSignature(config: Quotas["config"]) {
  return db.pretty(Object.entries(config).sort(([a], [b]) => a.localeCompare(b)));
}

/** 更改额度前重读配置并明确确认目标，网络错误后允许重新读取实际配置。 */
function QuotaForm({ profile, t }: WorkspaceProps) {
  const state = useMonitor<Quotas>(profile.id, "/quotas", false);
  const [draft, setDraft] = useState<Record<string, unknown> | null>(null);
  const [issue, setIssue] = useState<db.DatabaseError | null>(null);
  const [busy, setBusy] = useState(false),
    [saved, setSaved] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const { confirmation, confirmMutation } = useMutationConfirmation(t, profile.id);
  const config = draft ?? state.data?.config;
  /** 编辑时保留本次响应的完整配置，包括服务端新增的字段。 */
  function change(key: string, value: unknown) {
    const next = { ...config, [key]: value };
    if (value === "") delete next[key];
    setSaved(false);
    setDraft(next);
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || !state.data || profile.readOnly || busy) return;
    setBusy(true);
    setIssue(null);
    setSaved(false);
    try {
      if (
        !(await confirmMutation({
          action: t("quotaView"),
          details: { name: profile.name, restUrl: profile.restUrl },
          consequence: "quotaEffect",
          body: db.pretty(draft),
        }))
      )
        return;
      const latest = db.result<Quotas>(await db.request(profile.id, "GET", "/quotas"));
      if (!alive.current) return;
      if (quotaSignature(latest.config) !== quotaSignature(state.data.config)) throw new Error(t("quotaConflict"));
      await db.request(profile.id, "PUT", "/quotas?wait=true", db.pretty(draft));
      if (alive.current) {
        setSaved(true);
        setDraft(null);
        state.refresh();
      }
    } catch (e) {
      if (alive.current) setIssue(db.databaseError(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  const disabled = busy || state.loading || profile.readOnly;
  const usage = state.data?.usage;
  const percent = (n: unknown) => (n == null ? "—" : db.pointId(n) + "%");
  return (
    <section className="panel monitor-page">
      <div className="analysis-card">
        <header>
          <h2 className="field-title">{t("quotaUsage")}<HelpTip t={t} title={t("quotaView")}>{t("quotaHelp")}</HelpTip></h2>
          <button
            disabled={busy || state.loading}
            onClick={() => {
              setDraft(null);
              setSaved(false);
              setIssue(null);
              state.refresh();
            }}
          >
            <RefreshCw size={15} />
            {t("refresh")}
          </button>
        </header>
        <ErrorNotice t={t} error={issue ?? state.error} />
        {state.error?.code === "not_found" && <p>{t("featureUnsupported")}</p>}
        {state.loading && !config && <p>{t("loading")}</p>}
        {usage && (
          <div className="analysis-metrics">
            <div>
              {t("memRam")}
              <strong>{percent(usage.resident_memory_percent)}</strong>
            </div>
            <div>
              {t("memDisk")}
              <strong>{percent(usage.disk_usage_percent)}</strong>
            </div>
          </div>
        )}
        {state.data?.peers && (
          <div className="analysis-table">
            <table>
              <thead>
                <tr>
                  <th>{t("quotaNode")}</th>
                  <th>{t("memRam")}</th>
                  <th>{t("memDisk")}</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(state.data.peers).map(([id, node]) => (
                  <tr key={id}>
                    <td>{id}</td>
                    <td>{percent(node.resident_memory_percent)}</td>
                    <td>{percent(node.disk_usage_percent)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {config && (
          <form className="quota-form" onSubmit={save}>
            <label className="check">
              <input
                type="checkbox"
                disabled={disabled}
                checked={config.enabled === true}
                onChange={(e) => change("enabled", e.target.checked)}
              />
              {t("quotaOn")}
            </label>
            <div className="analysis-controls">
              {(Object.keys(quotaLimits) as Limit[]).map((key) => (
                <label key={key}>
                  {t(quotaLimits[key])}
                  <input
                    name={key}
                    type="number"
                    min={key === "release_margin_percent" ? 0 : 1}
                    max={100}
                    disabled={disabled}
                    value={db.pointId(config[key])}
                    onChange={(e) => change(key, e.target.value === "" ? "" : Number(e.target.value))}
                  />
                </label>
              ))}
              <button
                className="primary"
                disabled={disabled || !draft || !!state.error || quotaSignature(draft) === quotaSignature(state.data!.config)}
              >
                {t("save")}
              </button>
            </div>
          </form>
        )}
        {saved && (
          <p className="notice success" role="status">
            {t("quotaStored")}
          </p>
        )}
      </div>
      {confirmation}
    </section>
  );
}

/** 实例级配额在空实例也可访问；集合级监控等待用户选定集合。 */
export function ResourceMonitor(props: WorkspaceProps & { /** 当前监控视图。 */ mode: MonitorMode }) {
  if (props.mode === "quotaView") return <QuotaForm {...props} />;
  if (!props.collection) return <p className="panel">{props.t("selectCollection")}</p>;
  return <CollectionMonitor {...props} />;
}
