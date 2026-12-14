import { parse, isLosslessNumber, stringify } from "lossless-json";
import type { Message } from "./i18n";
import { sampleVector, type VectorField } from "./query-vectors";

/** 各查询预设在集合 /points/ 下的接口路径。 */
export const queryModes = {
  standardQuery: "query", queryBatch: "query/batch", queryGroups: "query/groups",
  recommended: "query", discover: "query", bm25: "query", rerank: "query", formula: "query", hybrid: "query",
} satisfies Partial<Record<Message, string>>;

/** 已实现的查询预设标识。 */
export type QueryMode = keyof typeof queryModes;

/** 预设中的向量按当前字段生成，已有模板和用户输入均保留原文。 */
export function presetBody(mode: QueryMode, fields: VectorField[], selected?: VectorField, fallbackId?: number) {
  const options = { limit: 10, with_payload: true };
  const using = selected?.name || undefined;
  const nearest = { query: sampleVector(selected) ?? fallbackId, using };
  const dense = selected?.size ? selected : fields.find((field) => field.size !== null);
  const denseQuery = { query: sampleVector(dense) ?? 1, using: dense?.name || undefined };
  switch (mode) {
    case "standardQuery": return { ...nearest, ...options, with_vector: false };
    case "queryGroups": return { ...nearest, group_by: "category", group_size: 3, ...options };
    case "queryBatch": return { searches: [{ ...nearest, ...options }] };
    case "recommended": return { query: { recommend: { positive: [1], negative: [2] } }, using, ...options };
    case "discover": return { query: { discover: { target: 1, context: [{ positive: 2, negative: 3 }] } }, using, ...options };
    case "bm25": return { query: { text: "" }, using: "title", ...options };
    case "rerank": return { prefetch: { query: { text: "" }, using: "title", limit: 100 }, ...denseQuery, ...options };
    case "formula": return { prefetch: { ...nearest, limit: 30 },
      query: { formula: { sum: ["$score", { mult: [0.2, { key: "category", match: { value: "featured" } }] }] } }, ...options };
    case "hybrid": return { prefetch: [{ ...denseQuery, limit: 30 }, { query: { indices: [10, 25], values: [0.8, 1] },
      using: fields.find((field) => field.size === null)?.name ?? "sparse", limit: 30 }], query: { fusion: "rrf" }, ...options };
  }
}

/** 用户保存的请求模板，JSON 用文本保存以保留整数精度。 */
export interface Template {
  /** 下拉列表使用的名称。 */
  name: string;
  /** 选择正确接口时使用的查询类型。 */
  mode: QueryMode;
  /** 可直接提交给 Qdrant 的 JSON 请求正文。 */
  body: string;
}


/** 写入过的表单字段保留原始输入，允许用户逐字编辑尚未闭合的 JSON。 */
export interface FieldEdit {
  /** 输入框中的原文。 */ text: string;
  /** 文本字段直接传字符串，数值、向量及过滤条件按 JSON 解析。 */ format: "text" | "json";
  /** 是否是随向量名称更新的示例。用户输入后停止跟随。 */ example?: boolean;
}

/** 请求正文必须是对象，其中的 64 位数字保留原有文本精度。 */
export function readRequest(body: string): Record<string, unknown> {
  const value = parse(body);
  if (!value || typeof value !== "object" || Array.isArray(value) || isLosslessNumber(value)) throw new SyntaxError("Expected a JSON object");
  return value as Record<string, unknown>;
}

/** 路径来自各查询类型的字段定义，数字段对应批量查询的数组下标。 */
export function fieldValue(root: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((node, key) =>
    node && typeof node === "object" && Object.hasOwn(node, key) ? (node as Record<string, unknown>)[key] : undefined, root);
}

/** 仅写入用户改动的字段，模板里的其他参数和大整数原样保留。 */
export function editedBody(base: string, edits: Record<string, FieldEdit>): string {
  if (!Object.keys(edits).length) return base;
  const request = readRequest(base);
  for (const [path, edit] of Object.entries(edits)) {
    const parts = path.split(".");
    const last = parts.pop()!;
    let parent = request;
    for (const key of parts) {
      const child = parent[key];
      if (!child || typeof child !== "object" || isLosslessNumber(child)) parent[key] = {};
      parent = parent[key] as Record<string, unknown>;
    }
    if (edit.text.trim() === "") delete parent[last];
    else parent[last] = edit.format === "text" ? edit.text : parse(edit.text);
  }
  return stringify(request, null, 2)!;
}
