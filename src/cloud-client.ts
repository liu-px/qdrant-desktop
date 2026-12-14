import { preferences } from "./client-storage.ts";
import { invoke } from "@tauri-apps/api/core";
import { parse } from "lossless-json";
import { pretty, type Response } from "./database";
import { cloudItems } from "./cloud-response";
import type { CloudEndpoint } from "./cloud-endpoint";

/** Cloud 账户使用自己的管理密钥；不使用工作区数据库密钥。 */
export interface CloudAuth {
  /** 当前账户 UUID。 */ account: string;
  /** 本次临时管理密钥，空字符串表示从 Windows 凭据管理器读取。 */ key: string;
}
/** 管理 API 中的云集群，保留未知字段供配置预览。 */
export interface CloudCluster {
  /** 集群 UUID。 */ id: string;
  /** 所属账户 UUID。 */ accountId: string;
  /** 显示名称。 */ name: string;
  /** 云平台标识。 */ cloudProviderId: string;
  /** 云地区标识。 */ cloudProviderRegionId: string;
  /** 资源配置。 */ configuration: {
    /** 节点数。 */ numberOfNodes: number;
    /** 节点套餐 UUID。 */ packageId: string;
    /** Qdrant 版本。 */ version?: string;
    /** 服务端其他配置，不因编辑表单而丢失。 */ [key: string]: unknown;
  };
  /** 服务端运行状态。 */ state?: {
    /** 运行阶段枚举。 */ phase?: string;
    /** 阶段原因。 */ reason?: string;
    /** 活动节点数。 */ nodesUp?: number;
    /** 数据库访问地址与 REST/gRPC 端口。 */ endpoint?: CloudEndpoint;
    /** 其他只读状态。 */ [key: string]: unknown;
  };
  /** 未来版本字段保留在原始响应中。 */ [key: string]: unknown;
}
/** 平台、地区、套餐和角色共用的目录标识。 */
export interface CloudCatalogItem {
  /** API 要求提交的真实 ID。 */ id: string;
  /** 目录显示名称。 */ name?: string;
  /** 是否可使用。 */ available?: boolean;
  /** 是否免费档。 */ freeTier?: boolean;
  /** 服务端其他配置，如套餐资源。 */ [key: string]: unknown;
}

/** 统一调用 Rust 的固定 Cloud 操作，不接受任意远程 URL。 */
export function cloudRequest(auth: CloudAuth, operation: string, resource?: string | null, body?: unknown, parameters: Record<string, string> = {}): Promise<Response> {
  return invoke("cloud_request", { request: { account: auth.account, operation, resource: resource || null, body: body === undefined ? null : typeof body === "string" ? body : pretty(body), parameters }, temporaryKey: auth.key || null });
}

/** Cloud gRPC Gateway 返回直接对象，使用无损解析保留金额等整数。 */
export function cloudResult<T>(response: Response): T { return parse(response.body) as T; }

/** 读取列表响应。接口未提供 items 时按空列表处理，未知响应仍保留原文。 */
export async function cloudList<T>(auth: CloudAuth, operation: string, resource?: string, parameters: Record<string, string> = {}): Promise<T[]> {
  const all: T[] = [], seen = new Set<string>();
  let pageToken = "";
  do {
    const response = cloudResult<Record<string, unknown>>(await cloudRequest(auth, operation, resource, undefined, { ...parameters, ...(pageToken ? { pageToken } : {}) }));
    all.push(...cloudItems<T>(operation, response));
    const next = response.nextPageToken;
    if (next != null && typeof next !== "string") throw new SyntaxError("Invalid Cloud pagination token");
    pageToken = typeof next === "string" ? next : "";
    if (pageToken && seen.has(pageToken)) throw new Error("Cloud pagination token repeated");
    if (pageToken) seen.add(pageToken);
  } while (pageToken);
  return all;
}

/** 管理配置只存账户名称与 UUID，密钥始终留在系统凭据中。 */
export interface CloudAccountProfile {
  /** 官方账户 UUID。 */ id: string;
  /** 用户填写的账户别名。 */ name: string;
}
/** 兼容旧版单账户记录，保留原凭据使用的账户 UUID。 */
export function cloudAccounts(): CloudAccountProfile[] {
  try {
    const value: unknown = JSON.parse(preferences.getItem("qdrant.cloud.accounts.v1") ?? "[]");
    const entries: CloudAccountProfile[] = Array.isArray(value) ? value.filter((item) => item && typeof item.id === "string" && typeof item.name === "string") : [];
    if (entries.length) return entries;
    const legacy = preferences.getItem("qdrant.cloudAccount");
    return legacy ? [{ id: legacy, name: legacy }] : [];
  } catch { return []; }
}
