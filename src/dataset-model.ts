/** 官方目录的一条数据集，名称和模型来自官方元数据。 */
export interface OfficialDataset {
  /** 官方显示名称。 */ name: string;
  /** snapshots.qdrant.io 下的文件名称。 */ file_name: string;
  /** 下载大小，单位字节。 */ size: number;
  /** 向量数量。 */ vector_count: number;
  /** 官方提供的来源、许可和内容说明。 */ description: string;
  /** 最早兼容的服务端版本。 */ min_version?: string;
  /** 最后兼容的服务端版本。 */ max_version?: string;
  /** 向量模型与结构。 */ vectors?: { name?: string; size?: number; distance?: string; model?: string };
}

/** 只保留合法目录项，不接受第三方来源路径或越界文件名。 */
export function parseDatasets(value: unknown): OfficialDataset[] {
  if (!Array.isArray(value)) throw new SyntaxError("Dataset manifest must be an array");
  return value.filter((item) => item && typeof item.name === "string" && typeof item.file_name === "string" && /^[\w.-]+\.snapshot$/.test(item.file_name)).map((item) => ({
    name: item.name, file_name: item.file_name, size: Number(item.size) || 0, vector_count: Number(item.vector_count) || 0, description: String(item.description ?? ""),
    min_version: typeof item.min_version === "string" ? item.min_version : undefined, max_version: typeof item.max_version === "string" ? item.max_version : undefined,
    vectors: item.vectors && typeof item.vectors === "object" ? item.vectors : undefined,
  }));
}

/** 按主、次、修订号比较兼容范围，未知版本不能通过有约束的数据集。 */
export function compatibleDataset(dataset: OfficialDataset, server?: string): boolean {
  const version = (text?: string) => /^v?(\d+)\.(\d+)\.(\d+)/.exec(text ?? "")?.slice(1).map(Number);
  const current = version(server), min = version(dataset.min_version), max = version(dataset.max_version);
  if (!dataset.min_version && !dataset.max_version) return true;
  if (!current || dataset.min_version && !min || dataset.max_version && !max) return false;
  const compare = (a: number[], b: number[]) => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;
  return (!min || compare(current, min) >= 0) && (!max || compare(current, max) <= 0);
}
