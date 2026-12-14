/** 报价和缩容评估所使用的实际资源配置。 */
export interface CloudResourceSelection {
  /** 云平台。 */ cloudProviderId: string;
  /** 云地区。 */ cloudProviderRegionId: string;
  /** 节点套餐 UUID。 */ packageId: string;
  /** 节点数量。 */ numberOfNodes: number;
}

/** 按更新掩码计算最终资源，保证 JSON 编辑、报价和缩容评估使用同一份目标。
 * 未列入 updateMask 的字段沿用当前集群；父级 configuration 表示替换整个配置。 */
export function effectiveCloudResources(body: { cluster: Record<string, unknown>; updateMask?: string }, current?: {
  /** 不能变更的云平台。 */ cloudProviderId: string;
  /** 不能变更的地区。 */ cloudProviderRegionId: string;
  /** 当前资源配置。 */ configuration: Record<string, unknown>;
}): CloudResourceSelection {
  const mask = (body.updateMask ?? "").split(",").map((value) => value.trim().replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())).filter(Boolean);
  const applies = (field: string) => !current || !mask.length || mask.some((path) => field === path || field.startsWith(path + "."));
  const configuration = body.cluster.configuration;
  const requested = configuration && typeof configuration === "object" && !Array.isArray(configuration) ? configuration as Record<string, unknown> : {};
  const provider = current?.cloudProviderId ?? body.cluster.cloudProviderId;
  const region = current?.cloudProviderRegionId ?? body.cluster.cloudProviderRegionId;
  const packageId = applies("configuration.packageId") ? requested.packageId : current?.configuration.packageId;
  const nodes = applies("configuration.numberOfNodes") ? requested.numberOfNodes : current?.configuration.numberOfNodes;
  if (typeof provider !== "string" || !provider || typeof region !== "string" || !region || typeof packageId !== "string" || !packageId || !Number.isSafeInteger(Number(nodes)) || Number(nodes) < 1) throw new SyntaxError("Incomplete Cloud resource configuration");
  return { cloudProviderId: provider, cloudProviderRegionId: region, packageId, numberOfNodes: Number(nodes) };
}
