import { isLosslessNumber, stringify } from "lossless-json";

/** 分量连续排列，由显示区域自然换行；稀疏字段和多向量行保留结构，数值不舍入。 */
export function formatVector(value: unknown): string {
  if (Array.isArray(value)) {
    if (value.some(Array.isArray))
      return "[\n  " + value.map((row) => formatVector(row).replaceAll("\n", "\n  ")).join(",\n  ") + "\n]";
    return "[" + value.map((item) => stringify(item) ?? "null").join(", ") + "]";
  }
  if (value && typeof value === "object" && !isLosslessNumber(value)) {
    const entries = Object.entries(value);
    if (!entries.length) return "{}";
    return "{\n" + entries.map(([key, item]) => "  " + stringify(key) + ": " + formatVector(item).replaceAll("\n", "\n  ")).join(",\n") + "\n}";
  }
  return stringify(value) ?? "null";
}

/** 单个已读取向量的紧凑说明，完整值由查看窗口单独展示。 */
export interface VectorPreview {
  /** 默认向量用空名称，命名向量使用服务器字段名。 */ name: string;
  /** 未经数值转换的原始向量。 */ value: unknown;
  /** 向量结构类型。 */ kind: "dense" | "sparse" | "multi" | "unknown";
  /** 稠密分量数或多向量单行维度，稀疏向量为空。 */ dimensions: number | null;
  /** 多向量行数或稀疏非零项数。 */ count: number;
  /** 有界的分量预览，避免为高维数据生成完整字符串。 */ preview: string;
}
/** 保留服务端数值文本，不用 Number 舍入向量分量。 */
function scalar(value: unknown): string {
  return typeof value === "number" || isLosslessNumber(value) ? String(value) : "?";
}
/** 只读取前四项生成预览，分量再多也不撑高表格。 */
function densePreview(value: unknown[]) {
  return "[" + value.slice(0, 4).map(scalar).join(", ") + (value.length > 4 ? ", …" : "") + "]";
}
/** 对默认稠密、命名稠密、稀疏和多向量生成各自的结构说明。 */
function describe(name: string, value: unknown): VectorPreview {
  if (Array.isArray(value)) {
    if (value.length && Array.isArray(value[0])) {
      const first = value[0] as unknown[];
      return { name, value, kind: "multi", dimensions: first.length, count: value.length,
        preview: "[" + densePreview(first) + (value.length > 1 ? ", …" : "") + "]" };
    }
    return { name, value, kind: "dense", dimensions: value.length, count: 1, preview: densePreview(value) };
  }
  if (value && typeof value === "object") {
    const { indices, values } = value as { indices?: unknown; values?: unknown };
    if (Array.isArray(indices) && Array.isArray(values) && indices.length === values.length) {
      return { name, value, kind: "sparse", dimensions: null, count: indices.length,
        preview: "{" + indices.slice(0, 4).map((index, i) => scalar(index) + ": " + scalar(values[i])).join(", ")
          + (indices.length > 4 ? ", …" : "") + "}" };
    }
  }
  return { name, value, kind: "unknown", dimensions: null, count: 0, preview: "—" };
}
/** undefined 表示尚未读取，null 或空映射才表示服务器未返回任何向量。 */
export function storedVectors(value: unknown): VectorPreview[] {
  if (value == null) return [];
  if (Array.isArray(value)) return [describe("", value)];
  if (typeof value === "object" && !isLosslessNumber(value))
    return Object.entries(value).map(([name, vector]) => describe(name, vector));
  return [describe("", value)];
}
