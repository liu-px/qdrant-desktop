import { HelpTip } from "./help-tip";
import { useEffect, useRef, useState } from "react";
import { parse } from "lossless-json";
import * as db from "./database";
import { ErrorNotice, type WorkspaceProps } from "./desktop";
import { ClusterTables } from "./cluster-tables";
import { OperationView } from "./operations";
import { useSwitchRead } from "./workspace-switch";
import { useMutationConfirmation } from "./mutation-confirmation";
import { ClusterTopology, type ReshardingOperation, type ReshardingProgress, type TopologyTransfer } from "./cluster-topology";

/** 拓扑表单所需的字段；完整响应同时保留给 JSON 展示。 */
interface Topology {
  /** 当前节点。 */ peer_id?: unknown;
  /** 所有节点。 */ peers?: Record<string, { uri: string }>;
  /** 本地分片。 */ local_shards?: { shard_id: unknown; state: string }[];
  /** 远程副本。 */ remote_shards?: { shard_id: unknown; peer_id: unknown; state: string }[];
  /** 重分片阶段。 */ resharding_operations?: ReshardingOperation[];
  /** 迁移与复制队列。 */ shard_transfers?: TopologyTransfer[];
}
/** 并列读取实例和当前集合拓扑，切换资源时等待两份数据一起提交。 */
function TopologyPage({ profile, collection, t }: WorkspaceProps) {
  const read = async () => {
    const [instance, info] = await Promise.all([db.request(profile.id, "GET", "/cluster"), collection ? db.request(profile.id, "GET", db.collectionPath(collection) + "/cluster") : Promise.resolve(null)]);
    let progress: ReshardingProgress | null = null;
    if (info && db.result<Topology>(info).resharding_operations?.length) {
      try {
        const result = db.result<ReshardingProgress & { value?: ReshardingProgress }>(await db.request(profile.id, "GET", "/cluster/metadata/keys/" + encodeURIComponent("_cluster_manager/resharding/progress/" + collection)));
        progress = result?.value ?? result;
      } catch { /* 自建集群通常没有 Cloud 管理器进度，仍显示真实拓扑状态。 */ }
    }
    return { instance, info, progress };
  };
  const { initial, skipFirstRead } = useSwitchRead("cluster-topology", read);
  const [data, setData] = useState(initial?.data ?? null), [error, setError] = useState<db.DatabaseError | null>(initial?.error ?? null);
  const [revision, setRevision] = useState(0), [loading, setLoading] = useState(!initial), [busy, setBusy] = useState(false), [poll, setPoll] = useState(false);
  const [action, setAction] = useState("move_shard"), [shard, setShard] = useState(""), [from, setFrom] = useState(""), [to, setTo] = useState("");
  const [shardKey, setShardKey] = useState(""), [response, setResponse] = useState<db.Response | null>(null);
  const { confirmation, confirmMutation } = useMutationConfirmation(t, profile.id + ":" + collection);
  const actionForm = useRef<HTMLFormElement>(null);
  const live = data?.info ? db.result<Topology>(data.info) : null;
  const inProgress = !!(live?.resharding_operations?.length || live?.shard_transfers?.length);
  useEffect(() => {
    if (skipFirstRead.current && !poll && !inProgress) { skipFirstRead.current = false; return; }
    let alive = true, timer: ReturnType<typeof setTimeout>;
    async function load() { setLoading(true); try { const next = await read(); if (alive) { setData(next); setError(null); } }
      catch (e) { if (alive) setError(db.databaseError(e)); }
      finally { if (alive) { setLoading(false); if (poll || inProgress) timer = setTimeout(load, 5000); } } }
    void load(); return () => { alive = false; clearTimeout(timer); };
  }, [profile.id, collection, revision, poll, inProgress]);
  const instance = data ? db.result<Topology & { status?: string }>(data.instance) : null;
  const info = data?.info ? db.result<Topology>(data.info) : null;
  const peers = Object.keys(instance?.peers ?? {}).sort(), current = db.pointId(info?.peer_id);
  const replicas = [...(info?.local_shards ?? []).map((s) => ({ ...s, peer_id: current })), ...(info?.remote_shards ?? [])];
  const shards = [...new Set(replicas.map((s) => db.pointId(s.shard_id)))];
  const shardId = shards.includes(shard) ? shard : shards[0] ?? "";
  const sources = [...new Set(replicas.filter((s) => db.pointId(s.shard_id) === shardId).map((s) => db.pointId(s.peer_id)))];
  const source = sources.includes(from) ? from : sources[0] ?? "", target = peers.includes(to) && to !== source ? to : peers.find((p) => p !== source) ?? "";
  const choices = [
    ["move_shard", "clusterMove"], ["replicate_shard", "clusterReplicate"], ["drop_replica", "clusterDrop"], ["abort_transfer", "clusterAbort"],
    ["up", "reshardUp"], ["down", "reshardDown"], ["abort_resharding", "reshardAbort"],
  ] as const;
  /** 数字标识保持 JSON 整数，避免节点 uint64 ID 被 Number 截断。 */
  function integer(value: string) { if (!/^\d+$/.test(value)) throw new SyntaxError(t("schemaInvalid")); return parse(value); }
  async function execute() {
    if (busy || profile.readOnly || !collection) return;
    setBusy(true); setError(null);
    try {
      const body = action === "up" || action === "down" ? { start_resharding: { direction: action, shard_key: shardKey || null } } :
        action === "abort_resharding" ? { abort_resharding: {} } : action === "drop_replica" ? { drop_replica: { shard_id: integer(shardId), peer_id: integer(source) } } :
        { [action]: { shard_id: integer(shardId), from_peer_id: integer(source), to_peer_id: integer(target) } };
      if (!await confirmMutation({ action: t(choices.find(([id]) => id === action)![1]), details: { name: profile.name, target: collection }, body: db.pretty(body) })) return;
      setResponse(await db.request(profile.id, "POST", db.collectionPath(collection) + "/cluster", db.pretty(body)));
      setRevision((n) => n + 1);
    } catch (e) { setError(db.databaseError(e)); } finally { setBusy(false); }
  }
  return <div className="panel">
    <div className="field-actions"><label className="check"><input type="checkbox" checked={poll} onChange={(e) => setPoll(e.target.checked)} />{t("autoRefresh")}</label>
      <button disabled={busy || loading} onClick={() => setRevision((n) => n + 1)}>{t("refresh")}</button></div>
    <ErrorNotice error={error} t={t} />
    <article className="analysis-card" aria-busy={loading}>
      {instance?.status === "enabled" && <ClusterTopology peers={instance.peers ?? {}} current={current} replicas={replicas} transfers={info?.shard_transfers ?? []} operations={info?.resharding_operations ?? []} progress={data?.progress ?? null} t={t} disabled={profile.readOnly || busy} move={(id, source, destination) => { setAction("move_shard"); setShard(id); setFrom(source); setTo(destination); actionForm.current?.scrollIntoView({ block: "nearest" }); }} />}
      <details><summary>{t("clusterTableView")}</summary>{data && <ClusterTables response={data.instance} t={t} />}{data?.info && <ClusterTables response={data.info} t={t} />}</details>
      <details><summary>{t("rawResponse")}</summary><pre className="output">{data ? db.pretty({ instance: db.result(data.instance), collection: data.info ? db.result(data.info) : null }) : t("loading")}</pre></details>
    </article>
    <article className="analysis-card"><h2 className="field-title">{t("clusterActions")}<HelpTip t={t} title={t("clusterActions")}>{t("clusterHelp")}</HelpTip></h2>
      <form ref={actionForm} onSubmit={(e) => { e.preventDefault(); void execute(); }}><fieldset disabled={profile.readOnly || busy || !collection || instance?.status !== "enabled"}><div className="form-grid">
        <label>{t("operation")}<select value={action} onChange={(e) => setAction(e.target.value)}>{choices.map(([id, label]) => <option key={id} value={id}>{t(label)}</option>)}</select></label>
        {["up", "down"].includes(action) ? <label>{t("shardKeyLabel")}<input value={shardKey} onChange={(e) => setShardKey(e.target.value)} /></label> :
          action !== "abort_resharding" && <>
            <label>{t("shardId")}<select required value={shardId} onChange={(e) => setShard(e.target.value)}>{shards.map((id) => <option key={id}>{id}</option>)}</select></label>
            <label>{t("sourcePeer")}<select required value={source} onChange={(e) => setFrom(e.target.value)}>{sources.map((id) => <option key={id}>{id}</option>)}</select></label>
            {action !== "drop_replica" && <label>{t("targetPeer")}<select required value={target} onChange={(e) => setTo(e.target.value)}>{peers.filter((p) => p !== source).map((id) => <option key={id}>{id}</option>)}</select></label>}
          </>}
      </div><div className="action-row"><span className="spacer" /><button className="primary" disabled={!["up", "down", "abort_resharding"].includes(action) && (!shardId || !source || (action !== "drop_replica" && (!target || target === source)))}>{t("send")}</button></div></fieldset></form>
      {response && <pre className="output">{response.body}</pre>}
    </article>{confirmation}
  </div>;
}
/** 专用集群操作保留原有高级 API 预设入口。 */
export function ClusterWorkspace(props: WorkspaceProps & {
  /** 集合目录。 */ collections: string[];
  /** 读取目录中。 */ listing: boolean;
  /** 刷新目录。 */ refresh: () => Promise<void>;
}) {
  const [advanced, setAdvanced] = useState(false);
  return <section><nav className="tabs management-tabs">
    <button aria-current={!advanced} onClick={() => setAdvanced(false)}>{props.t("clusterStatus")}</button>
    <button aria-current={advanced} onClick={() => setAdvanced(true)}>{props.t("advancedOperations")}</button></nav>
    {advanced ? <OperationView {...props} area="cluster" /> : <TopologyPage key={JSON.stringify([props.profile.id, props.collection])} {...props} />}
  </section>;
}
