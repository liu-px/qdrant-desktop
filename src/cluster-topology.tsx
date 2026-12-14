import { useState } from "react";
import { Server, ArrowRight, GripVertical } from "lucide-react";
import * as db from "./database";
import type { Translate } from "./i18n";
import { HelpTip } from "./help-tip";

/** 集合在一个节点上的副本。 */
export interface TopologyReplica {
  /** 分片整数标识，保留 JSON 整数。 */ shard_id: unknown;
  /** 所属节点标识。 */ peer_id: unknown;
  /** 服务端副本状态。 */ state: string;
}
/** 服务端当前的分片传输。 */
export interface TopologyTransfer {
  /** 被传输的分片。 */ shard_id: unknown;
  /** 源节点。 */ from: unknown;
  /** 目标节点。 */ to: unknown;
  /** true 为复制副本，false 为迁移。 */ sync?: boolean;
  /** 服务端选用的传输方式。 */ method?: string;
}
/** 只展示服务端报告的阶段，不推测进度百分比。 */
export interface ReshardingOperation {
  /** 操作标识。 */ uuid?: string;
  /** 增加或减少分片。 */ direction?: string;
  /** 操作的分片。 */ shard_id?: unknown;
  /** 可选租户分片键。 */ shard_key?: unknown;
  /** 运行操作的节点。 */ peer_id?: unknown;
  /** 服务端报告的阶段。 */ stage?: string;
}
/** Cloud 集群管理器提供的可选阶段说明。 */
export interface ReshardingProgress {
  /** 当前阶段的可读描述。 */ description?: string;
  /** 是否在等待前置条件。 */ waiting?: boolean;
}

/** 节点按列展示副本，拖动只填入迁移表单，真正提交仍需确认。 */
export function ClusterTopology({ peers, current, replicas, transfers, operations, progress, t, disabled, move }: {
  /** 实例公开的节点与内部 URI。 */ peers: Record<string, { uri?: string }>;
  /** 当前响应节点。 */ current: string;
  /** 所有已知分片副本。 */ replicas: TopologyReplica[];
  /** 当前传输。 */ transfers: TopologyTransfer[];
  /** 当前重分片。 */ operations: ReshardingOperation[];
  /** 管理器可选的进度。 */ progress: ReshardingProgress | null;
  /** 当前语言。 */ t: Translate;
  /** 只读或写操作进行时不允许拖动。 */ disabled: boolean;
  /** 为迁移表单填入分片、来源与目的节点。 */ move: (shard: string, from: string, to: string) => void;
}) {
  const [dropPeer, setDropPeer] = useState<string | null>(null);
  return <section className="cluster-topology">
    <h3 className="field-title">{t("clusterTopology")}<HelpTip t={t} title={t("clusterTopology")}>{t("clusterTopologyHelp")}</HelpTip></h3>
    <div className="cluster-peer-grid">
      {Object.entries(peers).sort(([a], [b]) => a.localeCompare(b)).map(([peer, entry]) => <article className="cluster-peer" key={peer} data-drop={dropPeer === peer || undefined}
        onDragOver={(event) => { if (!disabled && event.dataTransfer.types.includes("application/x-qdrant-shard")) { event.preventDefault(); event.dataTransfer.dropEffect = "move"; setDropPeer(peer); } }}
        onDragLeave={() => setDropPeer(null)} onDrop={(event) => {
          event.preventDefault(); setDropPeer(null); if (disabled) return;
          try {
            const item = JSON.parse(event.dataTransfer.getData("application/x-qdrant-shard"));
            const valid = replicas.some((replica) => db.pointId(replica.shard_id) === item.shard && db.pointId(replica.peer_id) === item.from && replica.state === "Active");
            if (valid && item.from !== peer && !replicas.some((replica) => db.pointId(replica.shard_id) === item.shard && db.pointId(replica.peer_id) === peer)) move(item.shard, item.from, peer);
          } catch { /* 忽略其他页面或外部拖入的数据。 */ }
        }}>
        <header><Server size={17} aria-hidden="true" /><strong title={peer}>{peer}</strong>{peer === current && <small>{t("currentNode")}</small>}</header>
        <p className="cluster-peer-uri" title={entry.uri}>{entry.uri}</p>
        <div className="cluster-shard-list">
          {replicas.filter((replica) => db.pointId(replica.peer_id) === peer).sort((a, b) => db.pointId(a.shard_id).localeCompare(db.pointId(b.shard_id), undefined, { numeric: true })).map((replica) => <button type="button" className="cluster-shard" key={db.pointId(replica.shard_id)} data-state={replica.state}
            disabled={disabled} draggable={!disabled && replica.state === "Active"} title={t("clusterSelectShard")}
            onDragStart={(event) => { event.dataTransfer.setData("application/x-qdrant-shard", JSON.stringify({ shard: db.pointId(replica.shard_id), from: peer })); event.dataTransfer.effectAllowed = "move"; }}
            onDragEnd={() => setDropPeer(null)} onClick={() => move(db.pointId(replica.shard_id), peer, Object.keys(peers).find((candidate) => candidate !== peer && !replicas.some((item) => db.pointId(item.shard_id) === db.pointId(replica.shard_id) && db.pointId(item.peer_id) === candidate)) ?? "")}>
            <GripVertical size={13} aria-hidden="true" /><strong>{t("shardId")} {db.pointId(replica.shard_id)}</strong><span>{replica.state}</span>
          </button>)}
          {!replicas.some((replica) => db.pointId(replica.peer_id) === peer) && <span className="muted">{t("clusterNoShards")}</span>}
        </div>
      </article>)}
    </div>
    {transfers.length > 0 && <div className="cluster-transfer-list" role="status"><h3>{t("shardTransfers")}</h3>{transfers.map((transfer, index) => <div key={index}><strong>{t("shardId")} {db.pointId(transfer.shard_id)}</strong><code>{db.pointId(transfer.from)}</code><ArrowRight size={15} aria-hidden="true" /><code>{db.pointId(transfer.to)}</code><span>{t(transfer.sync ? "clusterReplicate" : "clusterMove")}</span><small>{transfer.method}</small></div>)}</div>}
    {operations.length > 0 && <section className="cluster-resharding" role="status"><h3>{t("reshardingState")}</h3>{operations.map((operation, index) => <dl key={operation.uuid ?? index}>
      <div><dt>{t("operation")}</dt><dd>{t(operation.direction === "down" ? "reshardDown" : "reshardUp")}</dd></div>
      <div><dt>{t("shardId")}</dt><dd>{db.pointId(operation.shard_id)}</dd></div>
      {operation.shard_key != null && <div><dt>{t("shardKeyLabel")}</dt><dd>{db.pointId(operation.shard_key)}</dd></div>}
      {operation.peer_id != null && <div><dt>{t("peerId")}</dt><dd>{db.pointId(operation.peer_id)}</dd></div>}
      <div><dt>{t("clusterReshardingStage")}</dt><dd>{operation.stage ?? progress?.description ?? t("clusterStageNotReported")}</dd></div>
    </dl>)}{progress?.description && <p>{progress.description}{progress.waiting && " · " + t("clusterWaiting")}</p>}</section>}
  </section>;
}
