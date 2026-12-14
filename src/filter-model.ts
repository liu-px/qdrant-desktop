import { parse, stringify, isLosslessNumber } from "lossless-json";

/** 构建器可编辑的单组逻辑；复杂或混合逻辑继续使用完整 JSON。 */
export type FilterGroup = "must" | "should" | "must_not";
/** 当前可视化表单支持的原子条件。 */
export type FilterOperator = "equals" | "containsText" | "greaterEqual" | "lessEqual" | "greaterThan" | "lessThan" | "isEmpty" | "isNull";
/** 表单值类型独立于字符串内容，避免数字字符串被改成数字。 */
export type FilterValueType = "text" | "number" | "boolean";
/** 一条已有或正在编辑的筛选条件。 */
export interface FilterRule {
  /** 表单行标识。 */ id: number;
  /** Qdrant Payload 字段路径。 */ key: string;
  /** 匹配方式。 */ op: FilterOperator;
  /** 解析输入时使用的类型。 */ type: FilterValueType;
  /** 未经过 Number 转换的输入，保留整数精度。 */ value: string;
}
/** 成功反解析的单组筛选。null 表示需要使用 JSON 保留其完整语义。 */
export interface FilterForm {
  /** 条件组合方式。 */ group: FilterGroup;
  /** 按服务端条件顺序回填的表单行。 */ rules: FilterRule[];
}
/** 无条件时的新建行不默认选择字段，避免误提交不存在的空字符串条件。 */
export function emptyRule(id = 1): FilterRule {
  return { id, key: "", op: "equals", type: "text", value: "" };
}
/** 普通对象不包含无损数值包装对象。 */
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) && !isLosslessNumber(value);
}
/** 签名只用于去重，不对原始值做有损数值转换。 */
function signature(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(signature).join(",") + "]";
  if (record(value)) return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + signature(value[key])).join(",") + "}";
  return stringify(value) ?? "null";
}
/** 仅展开纯 must 链；should、must_not、min_should 和未知字段保持原有分组。 */
function normalize(value: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(value.must)) return value;
  const conditions: unknown[] = [];
  function include(item: unknown) {
    if (record(item) && Object.keys(item).length === 1 && Array.isArray(item.must)) item.must.forEach(include);
    else conditions.push(item);
  }
  value.must.forEach(include);
  const seen = new Set<string>();
  const unique = conditions.filter((item) => { const key = signature(item); if (seen.has(key)) return false; seen.add(key); return true; });
  if (Object.keys(value).length === 1 && unique.length === 1 && record(unique[0])) {
    const only = unique[0];
    if (Object.keys(only).length === 1 && ["must", "should", "must_not"].some((key) => Array.isArray(only[key])))
      return only;
  }
  return { ...value, must: unique };
}
/** 读取筛选对象。空输入不生成人工的 must 包装。 */
export function readFilter(text: string): Record<string, unknown> {
  const value = text.trim() ? parse(text) : {};
  if (!record(value)) throw new SyntaxError("Expected a filter object");
  return normalize(value);
}
/** 成功应用后统一单行展示，避免把格式化 JSON 的换行变成大量空格。 */
export function compactFilter(text: string): string {
  const value = readFilter(text);
  if (!Object.keys(value).length || (Object.keys(value).length === 1 && Array.isArray(value.must) && !value.must.length)) return "";
  return stringify(value) ?? "";
}
/** 数字输入保留 lossless-json 类型。 */
function number(value: unknown) {
  return (typeof value === "number" || isLosslessNumber(value)) && Number.isFinite(Number(value));
}
/** 将精确匹配值映射回表单，不能无损表达的结构返回 null。 */
function decodeCondition(value: unknown, id: number): FilterRule | null {
  if (!record(value)) return null;
  const keys = Object.keys(value);
  const rule = emptyRule(id);
  for (const [key, op] of [["is_empty", "isEmpty"], ["is_null", "isNull"]] as const) {
    const inner = value[key];
    if (keys.length === 1 && record(inner) && Object.keys(inner).length === 1 && typeof inner.key === "string")
      return { ...rule, key: inner.key, op };
  }
  if (typeof value.key !== "string" || keys.length !== 2) return null;
  const match = value.match;
  if (record(match) && Object.keys(match).length === 1) {
    if (typeof match.text === "string") return { ...rule, key: value.key, op: "containsText", value: match.text };
    const v = match.value;
    if (typeof v === "string") return { ...rule, key: value.key, value: v };
    if (typeof v === "boolean") return { ...rule, key: value.key, type: "boolean", value: String(v) };
    if (number(v) && /^-?\d+$/.test(String(v))) return { ...rule, key: value.key, type: "number", value: String(v) };
  }
  const range = value.range;
  if (record(range)) {
    const operators = { gte: "greaterEqual", lte: "lessEqual", gt: "greaterThan", lt: "lessThan" } as const;
    const entries = Object.entries(range);
    if (entries.length === 1) {
      const [operator, operand] = entries[0]!;
      if (Object.hasOwn(operators, operator) && number(operand))
        return { ...rule, key: value.key, type: "number", op: operators[operator as keyof typeof operators], value: String(operand) };
    }
    if (entries.length === 2 && number(range.gte) && signature(range.gte) === signature(range.lte))
      return { ...rule, key: value.key, type: "number", value: String(range.gte) };
  }
  return null;
}
/** 只转换可完整回填的表达式。无法表达的条件由 JSON 模式原样维护。 */
export function decodeFilter(text: string): FilterForm | null {
  const filter = readFilter(text), keys = Object.keys(filter);
  if (!keys.length || (keys.length === 1 && Array.isArray(filter.must) && !filter.must.length)) return { group: "must", rules: [] };
  if (keys.length !== 1 || !["must", "should", "must_not"].includes(keys[0]!)) return null;
  const group = keys[0] as FilterGroup, raw = filter[group];
  const values = Array.isArray(raw) ? raw : record(raw) ? [raw] : null;
  // 空 should 的语义不能用空表单推断，继续保留 JSON。
  if (!values || !values.length) return null;
  const rules = values.map((value, index) => decodeCondition(value, index + 1));
  return rules.every((rule) => rule !== null) ? { group, rules: rules as FilterRule[] } : null;
}
/** 已有筛选在表单内被编辑后整体替换，绝不再次附加原筛选。 */
export function buildFilter(group: FilterGroup, rules: FilterRule[]): string {
  const conditions = rules.map((rule) => {
    const key = rule.key.trim();
    if (!key) throw new SyntaxError("A field path is required");
    if (rule.op === "isEmpty") return { is_empty: { key } };
    if (rule.op === "isNull") return { is_null: { key } };
    if (rule.op === "containsText") return { key, match: { text: rule.value } };
    const value = rule.type === "text" ? rule.value : parse(rule.value);
    if (rule.type === "number" && !number(value)) throw new SyntaxError("Expected a number");
    if (rule.type === "boolean" && typeof value !== "boolean") throw new SyntaxError("Expected a boolean");
    const operators = { greaterEqual: "gte", lessEqual: "lte", greaterThan: "gt", lessThan: "lt" } as const;
    if (Object.hasOwn(operators, rule.op)) {
      if (!number(value)) throw new SyntaxError("Expected a number");
      return { key, range: { [operators[rule.op as keyof typeof operators]]: value } };
    }
    return matchCondition(key, value);
  });
  return conditions.length ? compactFilter(stringify({ [group]: conditions })!) : "";
}
/** 从字段值构造单个条件，浮点值用相等范围表达。 */
export function matchCondition(key: string, value: unknown) {
  if (value === null) return { is_null: { key } };
  if (typeof value === "string" || typeof value === "boolean" || number(value) && /^-?\d+$/.test(String(value))) return { key, match: { value } };
  if (number(value)) return { key, range: { gte: value, lte: value } };
  throw new SyntaxError("Unsupported payload value");
}
/** 字段快捷筛选追加到根 must，已有 OR/NOT 组和未知条件不被改写。 */
export function appendFilter(original: string, condition: unknown) {
  const filter = readFilter(original);
  const must = Array.isArray(filter.must) ? filter.must : record(filter.must) ? [filter.must] : [];
  if (filter.must != null && !Array.isArray(filter.must) && !record(filter.must)) throw new SyntaxError("Invalid must condition");
  return compactFilter(stringify({ ...filter, must: [...must, condition] })!);
}
