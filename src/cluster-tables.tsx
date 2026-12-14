import { pointId, result, type Response } from "./database";
import type { Translate } from "./i18n";

/** 集群接口或集合拓扑接口中的部分字段。原始响应保留其他配置。 */
interface Topology {
  /** 对请求作出响应的节点 ID。 */
  peer_id?: unknown;
  /** 节点 ID 到集群内部 URI 的映射。 */
  peers?: Record<string, Peer>;
  /** 当前节点负责的分片副本。 */
  local_shards?: Replica[];
  /** 其他节点上的分片副本。 */
  remote_shards?: Replica[];
  /** 尚在执行的分片传输。 */
  shard_transfers?: Transfer[];
}

/** 集群节点的内部通讯信息。 */
interface Peer {
  /** 节点间使用的 URI。 */
  uri?: string;
}

/** 一个节点上的单个分片副本。 */
interface Replica {
  /** 当前分片标识。 */
  shard_id: unknown;
  /** 保存分片的节点。当前节点的副本不带这个字段。 */
  peer_id?: unknown;
  /** Qdrant 报告的副本状态。 */
  state?: string;
}

/** 一次正在执行的分片传输。 */
interface Transfer {
  /** 要复制或迁移的分片。 */
  shard_id: unknown;
  /** 当前数据来源的节点。 */
  from: unknown;
  /** 接收分片的节点。 */
  to: unknown;
}

/** 把集群和拓扑结果中的节点、副本及迁移展开成表格。 */
export function ClusterTables({ response, t }: {
  /** Qdrant 响应正文。 */ response: Response;
  /** 当前语言。 */ t: Translate;
}) {
  let value: Topology | undefined;
  try { value = result<Topology>(response); } catch { return null; }
  if (!value) return null;
  const current = pointId(value.peer_id);
  const peers = Object.entries(value.peers ?? {});
  const shards = [...value.local_shards ?? [], ...value.remote_shards ?? []];
  const transfers = value.shard_transfers ?? [];
  return <>
    {peers.length > 0 && <><h3>{t("nodes")}</h3><div className="table-scroll"><table>
      <thead><tr><th>{t("peerId")}</th><th>{t("peerAddress")}</th></tr></thead>
      <tbody>{peers.map(([id, peer]) => <tr key={id}><td className="mono">{id}{id === current && ` · ${t("currentNode")}`}</td><td className="mono">{peer.uri}</td></tr>)}</tbody>
    </table></div></>}
    {shards.length > 0 && <><h3>{t("replicas")}</h3><div className="table-scroll"><table>
      <thead><tr><th>{t("shardId")}</th><th>{t("peerId")}</th><th>{t("shardState")}</th></tr></thead>
      <tbody>{shards.map((shard, index) => <tr key={index}><td>{pointId(shard.shard_id)}</td>
        <td className="mono">{pointId(shard.peer_id) || current}</td><td>{shard.state}</td></tr>)}</tbody>
    </table></div></>}
    {transfers.length > 0 && <><h3>{t("shardTransfers")}</h3><div className="table-scroll"><table>
      <thead><tr><th>{t("shardId")}</th><th>{t("transferFrom")}</th><th>{t("transferTo")}</th></tr></thead>
      <tbody>{transfers.map((transfer, index) => <tr key={index}><td>{pointId(transfer.shard_id)}</td>
        <td className="mono">{pointId(transfer.from)}</td><td className="mono">{pointId(transfer.to)}</td></tr>)}</tbody>
    </table></div></>}
  </>;
}
