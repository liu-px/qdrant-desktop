import { isLosslessNumber } from "lossless-json";

/** 集合配置中的一个向量字段。名称和维度直接来自 Qdrant 的集合详情。 */
export interface VectorField {
  /** 默认向量使用空名，命名向量保留服务端原名。 */
  name: string;
  /** 稠密向量长度，稀疏向量没有固定维度。 */
  size: number | null;
  /** 多向量的每一行均使用同一个维度。 */
  multi: boolean;
  /** 稠密向量的距离度量，保留服务端名称。 */ distance?: string;
}

/** 筛选普通 JSON 对象，避免将数组识别成命名向量配置。 */
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 从已解析的集合参数中读取向量字段，概览与查询表单共用同一套维度判断。 */
export function collectionVectors(params: unknown): VectorField[] {
  if (!record(params)) throw new Error("Missing collection parameters");
  const fields: VectorField[] = [];
  const vectors = params.vectors;
  if (record(vectors)) {
    const entries = typeof vectors.size === "number" || isLosslessNumber(vectors.size) ? [["", vectors] as const] : Object.entries(vectors);
    for (const [name, config] of entries) {
      if (!record(config) || !(typeof config.size === "number" || isLosslessNumber(config.size))) continue;
      const size = Number(String(config.size));
      if (Number.isSafeInteger(size) && size > 0) {
        fields.push({ name, size, multi: !!config.multivector_config,
          distance: typeof config.distance === "string" ? config.distance : undefined });
      }
    }
  }
  if (record(params.sparse_vectors)) {
    for (const name of Object.keys(params.sparse_vectors)) fields.push({ name, size: null, multi: false });
  }
  return fields;
}

/** 生成与字段形状相符的非零示例；无法确定维度时保留空输入。 */
export function sampleVector(field?: VectorField): unknown {
  if (!field) return undefined;
  if (field.size === null) return { indices: [0], values: [1] };
  // 即使实例返回异常的超大维度，也不让自动示例耗尽客户端内存。
  if (field.size > 65536) return undefined;
  const vector = Array<number>(field.size).fill(0);
  vector[Math.min(1, field.size - 1)] = 1;
  return field.multi ? [vector] : vector;
}

/** 仅检查显式输入的向量。Point ID、稀疏索引以及推理对象由服务端解释。 */
function wrongLength(query: unknown, field?: VectorField): number | undefined {
  if (!field?.size || !Array.isArray(query)) return;
  const rows = query.length && Array.isArray(query[0]) ? query : [query];
  for (const row of rows) {
    if (Array.isArray(row) && row.every((item) => typeof item === "number") && row.length !== field.size) return row.length;
  }
}

/** 对普通、批量及多阶段请求按各自的 using 字段检查维度。 */
export function dimensionMismatch(request: unknown, fields: VectorField[]): { expected: number; actual: number } | undefined {
  if (!record(request)) return;
  const field = fields.find(({ name }) => name === (request.using ?? ""));
  const actual = wrongLength(request.query, field);
  if (actual !== undefined && field?.size) return { expected: field.size, actual };
  const nested = request.searches ?? request.prefetch;
  if (nested) {
    for (const child of Array.isArray(nested) ? nested : [nested]) {
      const mismatch = dimensionMismatch(child, fields);
      if (mismatch) return mismatch;
    }
  }
}
