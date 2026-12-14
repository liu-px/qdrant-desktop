import { useEffect, useState } from "react";
import { cloudRequest, cloudResult, type CloudAuth, type CloudCluster } from "./cloud-client";
import type { Translate } from "./i18n";
import * as db from "./database";
import { ErrorNotice } from "./desktop";

/** 一条带 UTC 时间的监控样本。 */
interface Metric {
  /** 采样时间。 */ timestamp: string;
  /** 服务端数值，单位按字段约定。 */ value: unknown;
}
/** 单条服务端日志或事件。 */
interface LogEntry {
  /** UTC 时间。 */ timestamp?: string;
  /** 原始日志内容。 */ message?: string;
  /** 其他事件字段。 */ [key: string]: unknown;
}
/** Cloud 告警字段。 */
interface Alert {
  /** 告警的其余只读元数据。 */ [key: string]: unknown;
  /** 告警 UUID。 */ id: string;
  /** 可读标题。 */ title?: string;
  /** 详细说明。 */ description?: string;
  /** 严重程度。 */ severity?: string;
  /** 触发或已解决。 */ state?: string;
  /** 最近触发时间。 */ lastFiringAt?: string;
}

/** 使用实际时间间隔绘制时间序列，同时提供可访问的数值范围。 */
function MetricChart({ label, unit, rows, t }: { /** 指标名称。 */ label: string; /** 指标单位。 */ unit: string; /** 服务端时间序列。 */ rows: Metric[]; /** 当前语言。 */ t: Translate }) {
  const points = rows.map((row) => ({ time: Date.parse(row.timestamp), value: Number(row.value) })).filter((row) => Number.isFinite(row.time) && Number.isFinite(row.value)).sort((a, b) => a.time - b.time);
  let min = Infinity, max = -Infinity; for (const point of points) { min = Math.min(min, point.value); max = Math.max(max, point.value); }
  const from = points[0]?.time ?? 0, until = points[points.length - 1]?.time ?? 1;
  const path = points.map((point, index) => `${index ? "L" : "M"}${20 + 560 * (point.time - from) / (until - from || 1)},${130 - 110 * (point.value - Math.min(0, min)) / (max - Math.min(0, min) || 1)}`).join(" ");
  return <figure className="cloud-metric"><figcaption><strong>{label}</strong><span>{points.length ? `${points[points.length - 1]!.value.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${unit}` : "—"}</span></figcaption>
    <svg viewBox="0 0 600 155" role="img" aria-label={label + (points.length ? `: ${min}–${max} ${unit}` : ": " + t("cloudNoItems"))}><line x1={20} x2={580} y1={130} y2={130} /><path d={path} fill="none" strokeWidth={2} />{!points.length && <text x={300} y={80} textAnchor="middle">{t("cloudNoItems")}</text>}</svg>
    {points.length > 0 && <small>{new Date(from).toLocaleString()} — {new Date(until).toLocaleString()}</small>}
  </figure>;
}

/** 指标图、日志、事件和告警在同一集群下分开查看。 */
export function CloudMonitoring({ auth, cluster, t }: { /** 当前 Cloud 账户。 */ auth: CloudAuth; /** 选中的集群。 */ cluster?: CloudCluster; /** 当前语言。 */ t: Translate }) {
  const [tab, setTab] = useState<"metrics" | "logs" | "events" | "alerts">("metrics"), [hours, setHours] = useState(1), [poll, setPoll] = useState(false), [revision, setRevision] = useState(0);
  const [data, setData] = useState<Record<string, unknown> | null>(null), [loading, setLoading] = useState(false), [error, setError] = useState<db.DatabaseError | null>(null);
  const [filter, setFilter] = useState(""), [page, setPage] = useState(0);
  useEffect(() => {
    let alive = true, timer: ReturnType<typeof setTimeout>;
    if (!cluster) { setData(null); return; }
    async function load() {
      setLoading(true);
      try {
        const operation = tab === "metrics" ? "cloudUsageMetrics" : tab === "logs" ? "cloudLogs" : tab === "events" ? "cloudEvents" : "cloudAlerts";
        const response = await cloudRequest(auth, operation, cluster!.id, undefined, tab === "alerts" ? {} : { since: new Date(Date.now() - hours * 3600000).toISOString(), until: new Date().toISOString() });
        if (alive) { setData(cloudResult<Record<string, unknown>>(response)); setError(null); }
      } catch (reason) { if (alive) setError(db.databaseError(reason)); }
      finally { if (alive) { setLoading(false); if (poll) timer = setTimeout(load, 15000); } }
    }
    setPage(0); setData(null); void load(); return () => { alive = false; clearTimeout(timer); };
  }, [auth.account, cluster?.id, tab, hours, poll, revision]);
  const metrics = [["cpu", "CPU", "cores"], ["ram", t("cloudMemory"), "bytes"], ["disk", t("cloudDisk"), "bytes"], ["rps", t("cloudRequestRate"), "req/s"], ["latency", t("cloudLatency"), "ms"]] as const;
  const rows = tab === "alerts" ? (data?.alerts ?? []) as Alert[] : (data?.items ?? []) as LogEntry[];
  const filtered = rows.filter((row) => db.pretty(row).toLowerCase().includes(filter.toLowerCase()));
  const pages = Math.max(1, Math.ceil(filtered.length / 20)), current = Math.min(page, pages - 1);
  return <section className="cloud-monitoring"><div className="field-actions"><nav className="tabs">{(["metrics", "logs", "events", "alerts"] as const).map((item) => <button key={item} aria-current={tab === item} onClick={() => { setTab(item); setFilter(""); }}>{t(item === "metrics" ? "cloudMetricsCharts" : item === "logs" ? "cloudLogs" : item === "events" ? "cloudEvents" : "cloudAlerts")}</button>)}</nav><span className="spacer" /><label>{t("cloudTimeRange")}<select value={hours} onChange={(event) => setHours(Number(event.target.value))}>{[1, 6, 24, 168].map((value) => <option key={value} value={value}>{value} h</option>)}</select></label><label className="check"><input type="checkbox" checked={poll} onChange={(event) => setPoll(event.target.checked)} />{t("cloudAutoRefresh15")}</label><button disabled={loading || !cluster} onClick={() => setRevision((value) => value + 1)}>{t("refresh")}</button></div>
    <ErrorNotice error={error} t={t} />
    {!cluster ? <p className="cloud-empty">{t("cloudSelectCluster")}</p> : tab === "metrics" ? <div className="cloud-metrics-grid" aria-busy={loading}>{metrics.map(([key, label, unit]) => <MetricChart key={key} label={label} unit={unit} rows={(data?.[key] ?? []) as Metric[]} t={t} />)}</div> : <>
      <label>{t("cloudFilterText")}<input value={filter} onChange={(event) => { setFilter(event.target.value); setPage(0); }} /></label>
      <div className="analysis-table cloud-log-table" aria-busy={loading}><table><thead><tr><th>{t("apiHistoryTime")}</th><th>{t(tab === "alerts" ? "cloudAlertDescription" : "cloudLogMessage")}</th></tr></thead><tbody>{filtered.slice(current * 20, (current + 1) * 20).map((row, index) => <tr key={index}><td>{String("lastFiringAt" in row ? row.lastFiringAt ?? "—" : row.timestamp ?? "—")}</td><td className="cloud-log-message">{"title" in row ? [row.severity, row.state, row.title, row.description].filter(Boolean).join(" · ") : typeof row.message === "string" ? row.message : db.pretty(row)}</td></tr>)}{!filtered.length && <tr><td colSpan={2} className="table-empty">{t(loading ? "loading" : "cloudNoItems")}</td></tr>}</tbody></table></div>
      <nav className="pagination"><span>{t("neighborResultRange", { start: filtered.length ? current * 20 + 1 : 0, end: Math.min((current + 1) * 20, filtered.length), total: filtered.length })}</span><span className="spacer" /><button disabled={!current} onClick={() => setPage(current - 1)}>{t("previous")}</button><span>{current + 1} / {pages}</span><button disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}>{t("next")}</button></nav>
    </>}
    {data && <details><summary>{t("rawResponse")}</summary><pre className="output">{db.pretty(data)}</pre></details>}
  </section>;
}
