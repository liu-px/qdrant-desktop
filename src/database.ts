import { invoke } from "@tauri-apps/api/core";
import { isLosslessNumber, parse, stringify, type LosslessNumber } from "lossless-json";

/** 连接标记的本地存储格式，默认插头无需单独保存。 */
export interface ConnectionIcon {
  /** 内置图形、单个 Emoji 或本地图片。 */
  kind: "preset" | "emoji" | "image";
  /** 对应的图形名称、完整表情或 PNG 缩略图的 data URL。 */
  value: string;
}

/** 连接表单和磁盘清单共用的无密钥数据。 */
export interface Profile {
  /** 用于定位连接和系统凭据的 UUID，新连接在保存前留空。 */
  id: string;
  /** 连接列表中的名称。 */
  name: string;
  /** 连接在侧栏和工作区中的图标；旧配置缺省时使用插头。 */
  icon?: ConnectionIcon;
  /** REST URL，可带反向代理路径前缀。 */
  restUrl: string;
  /** gRPC URL，留空时仅使用 REST。 */
  grpcUrl: string;
  /** 包含排队和读取响应时间的总时限，单位毫秒。 */
  timeoutMs: number;
  /** 自建 HTTPS 服务使用的可选 CA 证书，PEM 格式。 */
  caPem: string;
  /** 在客户端拒绝数据库变更。 */
  readOnly: boolean;
}

/** Rust 接口返回的可本地化错误。 */
export interface DatabaseError {
  /** 翻译键对应的错误分类。 */
  code: "invalid_input" | "unauthorized" | "not_found" | "timeout" | "network" | "server" | "local";
  /** 原始排障信息。 */
  detail: string;
  /** 变更可能已执行，需要重新读取状态。 */
  outcomeUnknown: boolean;
}

/** 一次连接探测的结果。 */
export interface Health {
  /** Qdrant 服务端报告的版本。 */
  version: string;
  /** gRPC 探测是否成功，未建立 gRPC 客户端时为 null。 */
  grpc: boolean | null;
  /** REST 探测耗时，单位毫秒。 */
  elapsedMs: number;
}

/** 原始请求结果。业务 JSON 保持文本形式跨进程传输。 */
export interface Response {
  /** HTTP 状态码。 */
  status: number;
  /** 排队和网络处理的客户端耗时，单位毫秒。 */
  elapsedMs: number;
  /** 原始响应。 */
  body: string;
}

/** Qdrant 返回的一条记录。 */
export interface Point {
  /** 字符串 UUID 或保留精度的无符号整数。 */
  id: string | LosslessNumber;
  /** 结构化业务字段。 */
  payload?: Record<string, unknown>;
  /** 只有检索结果返回的分数。 */
  score?: unknown;
  /** 按需请求的向量值。 */
  vector?: unknown;
}

/** Scroll 接口的单页数据。 */
interface ScrollPage {
  /** 当前页的记录。 */
  points: Point[];
  /** 直接传回服务端的分页游标。 */
  next_page_offset: unknown;
}

/** 根据环境值建立连接表单的初始值。 */
export function newProfile(): Profile {
  return { id: "", name: "", restUrl: "http://127.0.0.1:6333", grpcUrl: "http://127.0.0.1:6334", timeoutMs: 10000, caPem: "", readOnly: false };
}

/** 识别原生 IPC 错误，同时处理界面产生的 JSON 解析错误。 */
export function databaseError(error: unknown): DatabaseError {
  if (typeof error === "object" && error !== null && "code" in error && "detail" in error) {
    return error as DatabaseError;
  }
  return {
    code: error instanceof SyntaxError ? "invalid_input" : "local",
    detail: error instanceof Error ? error.message : String(error),
    outcomeUnknown: false,
  };
}

/** 读取连接清单，结果不含密钥。 */
export function profiles(): Promise<Profile[]> {
  return invoke("list_profiles");
}

/** 保存连接。null 沿用旧密钥，空字符串清除旧密钥。 */
export function saveProfile(profile: Profile, apiKey: string | null): Promise<Profile> {
  return invoke("save_profile", { profile, apiKey });
}

/** 删除指定连接的本地资料和凭据。 */
export function deleteProfile(id: string): Promise<void> {
  return invoke("delete_profile", { id });
}

/** 使用表单内容试连。试连不会保存配置。 */
export function testProfile(profile: Profile, apiKey: string | null): Promise<Health> {
  return invoke("test_profile", { profile, apiKey });
}

/** 用已保存的配置测试连接。 */
export function health(id: string): Promise<Health> {
  return invoke("connection_health", { id });
}

/** 获取某个连接上的集合名称。 */
export function collections(id: string): Promise<string[]> {
  return invoke("list_collections", { id });
}

/** 调用当前连接，正文和响应保持原始精度；长查询可显式指定 100–300000 ms 总时限。 */
export function request(id: string, method: string, path: string, body: string | null = null, timeoutMs?: number): Promise<Response> {
  return invoke("database_request", { id, request: { method, path, body }, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
}

/** 日常浏览和表单查询走同一条读取命令，Rust 根据请求参数选择 gRPC 或 REST。 */
export function interactiveRead(id: string, collection: string, action: "scroll" | "query", body: string): Promise<Response> {
  return invoke("interactive_read", { id, collection, action, body });
}

/** 对集合名进行路径段编码，支持包含空格和 Unicode 的名字。 */
export function collectionPath(name: string): string {
  if (!name || name === "." || name === "..") throw new SyntaxError("Invalid collection name");
  return `/collections/${encodeURIComponent(name)}`;
}

/** 解析 Qdrant 返回的 result，不将 64 位整数转换成 JavaScript number。 */
export function result<T>(response: Response): T {
  return (parse(response.body) as { result: T }).result;
}

/** 将数字或字符串 ID 转成可用于界面和 URL 的文本。 */
export function pointId(id: unknown): string {
  return typeof id === "string" || typeof id === "number" || isLosslessNumber(id) ? String(id) : "";
}

/** 格式化 JSON 并保留整数的类型和位数。 */
export function pretty(value: unknown): string {
  return stringify(value, null, 2) ?? "";
}

/** 解析十进制 uint64 或 UUID。32 位紧凑 UUID 可以完全由数字组成。 */
export function lookupId(input: string): Point["id"] | undefined {
  if (input.length !== 32 && /^\d+$/.test(input)) {
    const digits = input.replace(/^0+(?=\d)/, "");
    if (digits.length < 20 || (digits.length === 20 && digits <= "18446744073709551615")) {
      return parse(digits) as LosslessNumber;
    }
  }
  const uuid = input.replace(/^urn:uuid:/i, "").replace(/^\{(.+)\}$/, "$1");
  if (/^(?:[\da-f]{32}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i.test(uuid)) return uuid;
}

/** 浏览时传回分页游标。按 ID 查找时从整个集合精确匹配，并随命中记录读取详情向量。 */
export async function scroll(id: string, collection: string, offset: unknown, filter: string, limit: number, exactId?: Point["id"]): Promise<ScrollPage> {
  const payloadFilter = filter.trim() ? parse(filter) : undefined;
  let conditions = payloadFilter;
  if (exactId !== undefined) {
    const must: unknown[] = [{ has_id: [exactId] }];
    if (payloadFilter !== undefined) must.push(payloadFilter);
    conditions = { must };
  }
  const body = pretty({
    offset: exactId === undefined ? offset ?? undefined : undefined,
    filter: conditions,
    limit: exactId === undefined ? limit : 1,
    with_payload: true,
    with_vector: exactId !== undefined,
  });
  const response = await interactiveRead(id, collection, "scroll", body);
  return result<ScrollPage>(response);
}
