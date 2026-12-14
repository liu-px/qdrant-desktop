import { parse, stringify } from "lossless-json";
import { writeFile, mkdir } from "node:fs/promises";

// 显式指定本轮创建的三个节点，所有写入限定到唯一测试集合。
const endpoints = process.env.QDRANT_ALIGNMENT_CLUSTER?.split(",");
if (!endpoints || endpoints.length !== 3) throw new Error("Set QDRANT_ALIGNMENT_CLUSTER to three disposable node URLs");
const name = "alignment_cluster_" + crypto.randomUUID().slice(0, 8), path = "/collections/" + name;
const report = { name, endpoints, events: [] };

/** 保留节点 ID 的无符号整数精度。 */
async function request(endpoint, method, route, body) {
  const response = await fetch(endpoint + route, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : stringify(body) });
  const raw = await response.text();
  if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${raw}`);
  return parse(raw).result;
}

/** 只轮询已提交的操作，达到期限则保留最后状态并失败。 */
async function until(read, predicate, label, timeout = 60000) {
  const started = Date.now(); let value;
  while (Date.now() - started < timeout) {
    value = await read(); if (predicate(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${label} timed out: ${stringify(value)}`);
}
const cluster = await until(() => request(endpoints[0], "GET", "/cluster"), (value) => Object.keys(value.peers ?? {}).length === 3, "Three-node discovery");
const peers = Object.keys(cluster.peers);
await request(endpoints[0], "PUT", path, { vectors: { size: 16, distance: "Cosine" }, shard_number: 3, replication_factor: 1 });
await until(() => request(endpoints[0], "GET", path), (value) => value.status === "green", "Collection readiness");
for (let start = 0; start < 30000; start += 500) {
  await request(endpoints[0], "PUT", path + "/points?wait=true", { points: Array.from({ length: 500 }, (_, offset) => ({ id: start + offset + 1, vector: Array.from({ length: 16 }, (_, column) => Math.sin((start + offset + 1) * (column + 1))), payload: { sample: start + offset, text: "alignment ".repeat(30) } })) });
}
const readTopology = () => request(endpoints[0], "GET", path + "/cluster");
const replicas = (value) => [...value.local_shards.map((shard) => ({ ...shard, peer_id: value.peer_id })), ...value.remote_shards];
const equal = (a, b) => String(a) === String(b);
const first = (await readTopology()).local_shards[0];
const source = parse(peers.find((peer) => equal(peer, cluster.peer_id)));
const destination = parse(peers.find((peer) => !equal(peer, source)));
await request(endpoints[0], "POST", path + "/cluster", { replicate_shard: { shard_id: first.shard_id, from_peer_id: source, to_peer_id: destination } });
await until(readTopology, (value) => replicas(value).some((replica) => equal(replica.shard_id, first.shard_id) && equal(replica.peer_id, destination) && replica.state === "Active") && !value.shard_transfers.length, "Replication");
report.events.push({ action: "replicate", shard: first.shard_id, from: source, to: destination, verified: "Active" });
await request(endpoints[0], "POST", path + "/cluster", { drop_replica: { shard_id: first.shard_id, peer_id: destination } });
await until(readTopology, (value) => !replicas(value).some((replica) => equal(replica.shard_id, first.shard_id) && equal(replica.peer_id, destination)), "Replica removal");
report.events.push({ action: "drop_replica", verified: true });
await request(endpoints[0], "POST", path + "/cluster", { move_shard: { shard_id: first.shard_id, from_peer_id: source, to_peer_id: destination } });
await until(readTopology, (value) => !value.shard_transfers.length && !replicas(value).some((replica) => equal(replica.shard_id, first.shard_id) && equal(replica.peer_id, source)) && replicas(value).some((replica) => equal(replica.shard_id, first.shard_id) && equal(replica.peer_id, destination) && replica.state === "Active"), "Migration");
report.events.push({ action: "move_shard", verified: true });

// 把迁移回原节点并立即终止，确认队列最终为空且仍有活动副本。
await request(endpoints[0], "POST", path + "/cluster", { replicate_shard: { shard_id: first.shard_id, from_peer_id: destination, to_peer_id: source } });
try {
  await request(endpoints[0], "POST", path + "/cluster", { abort_transfer: { shard_id: first.shard_id, from_peer_id: destination, to_peer_id: source } });
  await until(readTopology, (value) => !value.shard_transfers.length && replicas(value).some((replica) => equal(replica.shard_id, first.shard_id) && replica.state === "Active"), "Abort transfer");
  report.events.push({ action: "abort_transfer", verified: true });
} catch (error) { report.events.push({ action: "abort_transfer", verified: false, error: String(error) }); }
await until(readTopology, (value) => !value.shard_transfers.length, "Transfer settlement");

for (const direction of ["up", "down"]) {
  const before = Number((await readTopology()).shard_count);
  const timeline = [];
  try {
    await request(endpoints[0], "POST", path + "/cluster", { start_resharding: { direction } });
    const topology = await until(async () => { const value = await readTopology(); timeline.push({ count: value.shard_count, operations: value.resharding_operations }); return value; }, (value) => !value.resharding_operations.length && Number(value.shard_count) === before + (direction === "up" ? 1 : -1), "Reshard " + direction, 120000);
    report.events.push({ action: "reshard_" + direction, verified: true, before, after: topology.shard_count, timeline });
  } catch (error) { report.events.push({ action: "reshard_" + direction, verified: false, error: String(error), timeline }); break; }
}
const count = await request(endpoints[0], "POST", path + "/points/count", { exact: true });
if (Number(count.count) !== 30000) throw new Error("Point count changed during cluster operations");
report.pointCount = count.count;
await mkdir("tests/artifacts/alignment", { recursive: true });
await writeFile("tests/artifacts/alignment/cluster-report.json", stringify(report, null, 2));
console.log(stringify(report, null, 2));
if (report.events.some((event) => !event.verified)) process.exitCode = 1;
