import { preferences } from "./client-storage.ts";
/** 用户保存的一份 HTTP 文档。 */
export interface ApiDocument {
  /** 稳定标识，用于切换与重命名。 */ id: string;
  /** 用户填写的显示名称。 */ name: string;
  /** 多请求原文，不转换数值精度。 */ text: string;
}
/** 各连接独立的文档库。 */
export interface ApiDocuments {
  /** 当前文档标识。 */ active: string;
  /** 已保存的命名文档。 */ documents: ApiDocument[];
}

/** 首次打开使用只读示例，集合路径随侧栏选择解析。 */
export function initialDocument(name: string): ApiDocuments {
  const id = crypto.randomUUID();
  return { active: id, documents: [{ id, name, text: 'GET /collections\n\n###\nGET /collections/{collection_name}\n\n###\nPOST /collections/{collection_name}/points/scroll\n{\n  "limit": 20,\n  "with_payload": true,\n  "with_vector": false\n}' }] };
}

/** 忽略损坏的存储记录，保留所有可读取的文档。 */
export function readDocuments(profile: string, defaultName: string): ApiDocuments {
  try {
    const parsed = JSON.parse(preferences.getItem("qdrant.api.documents.v1." + profile) ?? "null");
    const documents = Array.isArray(parsed?.documents) ? parsed.documents.filter((item: ApiDocument) => item && typeof item.id === "string" && typeof item.name === "string" && typeof item.text === "string") : [];
    if (documents.length) return { active: documents.some((item: ApiDocument) => item.id === parsed.active) ? parsed.active : documents[0].id, documents };
  } catch { /* 损坏的数据不阻止打开新的请求文档。 */ }
  return initialDocument(defaultName);
}
