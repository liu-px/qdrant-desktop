import { sampleVector, type VectorField } from "./query-vectors.ts";

/** 生成示例时使用的当前集合上下文，不包含连接密钥和真实业务数据。 */
export interface ApiExampleContext {
  /** 侧栏当前集合，用于别名、快照路径等正文中的集合引用。 */ collection: string;
  /** 来自集合配置的默认、命名、稀疏或多向量字段。 */ fields?: VectorField[];
}

/** 这些示例需要读取当前向量配置，未取得配置时不允许直接执行自动生成的向量。 */
export const vectorExampleOperations = new Set(["batch_update", "create_vector_name", "delete_vectors", "query_batch_points", "query_points", "query_points_groups", "search_matrix_offsets", "search_matrix_pairs", "update_vectors", "upsert_points"]);

/** 稠密向量示例最多保留三项；配置中的真实维度及稀疏向量结构保持原值。 */
function exampleVector(field: VectorField) {
  return sampleVector({ ...field, size: field.size === null ? null : Math.min(3, field.size) });
}

/** 返回被缩短的实际向量字段，只有包含向量数值的操作才需要补齐提示。 */
export function apiExampleTruncation(operation: string, context: ApiExampleContext) {
  const writes = ["batch_update", "update_vectors", "upsert_points"].includes(operation);
  const queries = ["query_batch_points", "query_points", "query_points_groups"].includes(operation);
  if (!writes && !queries) return;
  const fields = writes ? context.fields : context.fields?.slice(0, 1);
  const field = fields?.find((entry) => entry.size !== null && entry.size > 3);
  if (field?.size) return { expected: field.size, actual: 3 };
}

/** 为每个 JSON 操作提供可编辑的完整请求，示例中的 ID、路径、节点等仍需用户核对。 */
export function apiRequestExample(operation: string, context: ApiExampleContext): unknown {
  const fallback: VectorField = { name: "", size: 3, multi: false, distance: "Cosine" };
  const fields = context.fields?.length ? context.fields : [fallback];
  const field = fields[0]!;
  const using = field.name ? { using: field.name } : {};
  const vector = fields.length === 1 && !field.name ? exampleVector(field)
    : Object.fromEntries(fields.map((entry) => [entry.name, exampleVector(entry)]));
  const point = { id: 1, vector, payload: { title: "Example document", category: "example" } };
  const query = { query: exampleVector(field) ?? 1, ...using, limit: 10, with_payload: true, with_vector: false };
  switch (operation) {
    case "batch_update": return { operations: [
      { upsert: { points: [point] } },
      { set_payload: { payload: { category: "updated" }, points: [1] } },
    ] };
    case "clear_payload": case "delete_points": return { points: [1] };
    case "count_points": return { filter: { must: [{ key: "category", match: { value: "example" } }] }, exact: true };
    case "create_collection": return { vectors: { size: field.size ?? 3, distance: field.distance ?? "Cosine" }, shard_number: 1, replication_factor: 1,
      on_disk_payload: false, hnsw_config: { m: 16, ef_construct: 128 }, optimizers_config: { indexing_threshold: 20000 } };
    case "create_field_index": return { field_name: "category", field_schema: "keyword" };
    case "create_shard_key": return { shard_key: "example-region", shards_number: 1, replication_factor: 1 };
    case "create_vector_name": return field.size === null ? { sparse: {} } : { dense: { size: field.size, distance: field.distance ?? "Cosine",
      ...(field.multi ? { multivector_config: { comparator: "max_sim" } } : {}) } };
    case "delete_payload": return { keys: ["category"], points: [1] };
    case "delete_shard_key": return { shard_key: "example-region" };
    case "delete_vectors": return { vector: [field.name], points: [1] };
    case "facet": return { key: "category", limit: 10, exact: true };
    case "get_points": return { ids: [1, 2], with_payload: true, with_vector: true };
    case "overwrite_payload": case "set_payload": return { payload: { title: "Updated document", category: "example" }, points: [1] };
    case "query_batch_points": return { searches: [query, { ...query, limit: 5 }] };
    case "query_points": return query;
    case "query_points_groups": return { query: query.query, ...using, group_by: "category", group_size: 3, limit: 10, with_payload: true, with_vector: false };
    case "recover_from_snapshot": case "recover_shard_from_snapshot": return {
      location: "https://example.com/" + encodeURIComponent(context.collection || "collection") + ".snapshot", priority: "snapshot",
    };
    case "scroll_points": return { limit: 20, with_payload: true, with_vector: false, filter: { must: [{ key: "category", match: { value: "example" } }] } };
    case "search_matrix_offsets": case "search_matrix_pairs": return { sample: 10, limit: 3, ...using };
    case "update_aliases": return { actions: [{ create_alias: { collection_name: context.collection, alias_name: "example_alias" } }] };
    case "update_collection": return { optimizers_config: { indexing_threshold: 20000 }, hnsw_config: { m: 16, ef_construct: 128 }, params: { replication_factor: 1, write_consistency_factor: 1 } };
    case "update_collection_cluster": return { move_shard: { shard_id: 0, from_peer_id: 1, to_peer_id: 2, method: "stream_records" } };
    case "update_quotas": return { enabled: true, max_resident_memory_percent: 80, max_disk_usage_percent: 90, release_margin_percent: 5 };
    case "update_vectors": return { points: [{ id: 1, vector }] };
    case "upsert_points": return { points: [point] };
    default: return undefined;
  }
}

/** 为额外路径段提供可替换的示例；collection_name 始终取当前侧栏集合。 */
export function apiPathExamples(collection: string): Record<string, string> {
  return { collection_name: collection, id: "1", field_name: "category", vector_name: "example_vector", shard_id: "0", peer_id: "1", snapshot_name: "example.snapshot" };
}

/** 示例中的标量数组连续排列，保留对象缩进，避免高维向量淹没其余请求字段。 */
export function formatApiExample(value: unknown, depth = 0): string {
  if (value === undefined) return "";
  const indent = "  ".repeat(depth), child = indent + "  ";
  if (Array.isArray(value)) {
    if (value.every((item) => item === null || typeof item !== "object")) return "[" + value.map((item) => JSON.stringify(item)).join(", ") + "]";
    return "[\n" + value.map((item) => child + formatApiExample(item, depth + 1)).join(",\n") + "\n" + indent + "]";
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    if (!entries.length) return "{}";
    return "{\n" + entries.map(([key, item]) => child + JSON.stringify(key) + ": " + formatApiExample(item, depth + 1)).join(",\n") + "\n" + indent + "}";
  }
  return JSON.stringify(value);
}
