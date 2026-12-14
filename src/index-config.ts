import { isLosslessNumber } from "lossless-json";

/** 索引表单中的服务端参数；未提供的参数沿用服务端默认值。 */
export interface IndexConfig {
  /** Payload 索引类型。 */ type: string;
  /** 磁盘存储。 */ on_disk?: boolean;
  /** 租户字段优化。 */ is_tenant?: boolean;
  /** 主范围字段优化。 */ is_principal?: boolean;
  /** 整数精确值索引。 */ lookup?: boolean;
  /** 整数范围索引。 */ range?: boolean;
  /** 关键词前缀索引。 */ prefix?: boolean;
  /** 文本分词方式。 */ tokenizer?: string;
  /** 忽略大小写。 */ lowercase?: boolean;
  /** 保存词位置以支持短语匹配。 */ phrase_matching?: boolean;
  /** 折叠带重音字符。 */ ascii_folding?: boolean;
  /** 最短词长度，未填写时交给服务端。 */ min_token_len?: number;
  /** 最长词长度，未填写时交给服务端。 */ max_token_len?: number;
  /** Snowball 词干算法与语言。 */ stemmer?: { type: string; language?: string };
  /** 内置语言或自定义停用词。 */ stopwords?: string | { languages?: string[]; custom?: string[] };
  /** 不在表单中的新版本参数也保留，防止编辑时丢失。 */ [key: string]: unknown;
}

/** 从真实索引配置回填，复制未知参数以支持无损编辑。 */
export function indexConfig(info?: unknown): IndexConfig {
  const entry = info as { data_type?: string; params?: Record<string, unknown> } | undefined;
  const type = entry?.data_type || "keyword";
  const result: IndexConfig = { ...(type === "integer" ? { lookup: true, range: true } : {}),
    ...(type === "text" ? { tokenizer: "word", lowercase: true } : {}), ...entry?.params, type };
  for (const key of ["min_token_len", "max_token_len"] as const) if (isLosslessNumber(result[key])) result[key] = Number(String(result[key]));
  return result;
}

/** 基于样本提出可修改的类型建议；不把 uint64 或小数无条件转成 JS number。 */
export function suggestIndex(value: unknown): string {
  if (Array.isArray(value)) return suggestIndex(value.find((v) => v != null));
  if (typeof value === "boolean") return "bool";
  if (typeof value === "number" || isLosslessNumber(value)) return /^-?\d+$/.test(String(value)) ? "integer" : "float";
  if (value && typeof value === "object" && "lat" in value && "lon" in value) return "geo";
  if (typeof value === "string") {
    if (/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value)) return "uuid";
    if (/^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value))) return "datetime";
    return /\s/.test(value.trim()) ? "text" : "keyword";
  }
  return "keyword";
}

/** 整理可索引路径，数组使用 Qdrant 的 [] 路径形式；每个字段只取首个非空样本。 */
export function payloadSamples(payloads: Record<string, unknown>[]): Map<string, unknown> {
  const fields = new Map<string, unknown>();
  function visit(value: unknown, path: string, depth: number) {
    if (depth > 12 || value == null) return;
    if (Array.isArray(value)) {
      if (value.some((v) => v != null && typeof v !== "object")) fields.set(path, value);
      else for (const child of value.slice(0, 5)) visit(child, path + "[]", depth + 1);
    } else if (typeof value === "object" && !isLosslessNumber(value) && !("lat" in value && "lon" in value)) {
      for (const [key, child] of Object.entries(value)) visit(child, path ? path + "." + key : key, depth + 1);
    } else if (!fields.has(path)) fields.set(path, value);
  }
  payloads.forEach((payload) => visit(payload, "", 0));
  return fields;
}

/** 仅检查表单能表达的约束，完整服务端模式由 JSON 编辑器和 Rust 校验。 */
export function validIndex(config: IndexConfig): boolean {
  return !(config.type === "integer" && config.lookup === false && config.range === false) &&
    [config.min_token_len, config.max_token_len].every((v) => v === undefined || Number.isSafeInteger(v) && v >= 0) &&
    !(config.min_token_len !== undefined && config.max_token_len !== undefined && config.min_token_len > config.max_token_len);
}
