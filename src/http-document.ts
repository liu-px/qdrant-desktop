/** 一个 HTTP 文档中的请求，行号用于编辑器 CodeLens 和逐请求执行。 */
export interface DocumentRequest {
  /** 按文档顺序排列的下标。 */ index: number;
  /** 请求头所在行，从 1 开始。 */ line: number;
  /** 请求结束行，包含正文。 */ endLine: number;
  /** HTTP 方法。 */ method: string;
  /** 相对 Qdrant 路径，可使用 {collection_name}。 */ path: string;
  /** 原始 JSON 正文，完整保留数值。 */ body: string;
}

/** 支持多个 METHOD /path 请求，以及 #、//、### 分隔注释；正文仍是严格 JSON。 */
export function documentRequests(text: string): DocumentRequest[] {
  const lines = text.split(/\r?\n/), requests: DocumentRequest[] = [];
  let current: DocumentRequest | undefined, body: string[] = [];
  function finish(end: number) {
    if (!current) return;
    current.endLine = end; current.body = body.join("\n").trim(); requests.push(current); body = [];
  }
  lines.forEach((line, index) => {
    const request = /^\s*(GET|POST|PUT|PATCH|DELETE|HEAD)\s+(\S+)\s*$/i.exec(line);
    if (request) {
      finish(index); current = { index: requests.length, line: index + 1, endLine: index + 1, method: request[1]!.toUpperCase(), path: request[2]!, body: "" };
    } else if (!/^\s*(?:#|\/\/)/.test(line)) {
      if (current) body.push(line);
      else if (line.trim()) throw new SyntaxError(`Line ${index + 1}: expected METHOD /path`);
    }
  });
  finish(lines.length);
  return requests;
}

/** 固定集合路径使用侧栏集合；拒绝外部 URL 和不同集合，避免脚本悄悄切换操作目标。 */
export function documentPath(path: string, collection: string): string {
  const route = "/" + path.replace(/^\//, "");
  if (/^[a-z]+:/i.test(path) || route.startsWith("//") || route.includes("#")) throw new SyntaxError("Expected a relative Qdrant path");
  if (path.includes("{collection_name}") && !collection) throw new SyntaxError("Select a collection first");
  const resolved = route.replaceAll("{collection_name}", encodeURIComponent(collection));
  if (resolved.split("?")[0]!.split("/").some((segment) => { const decoded = decodeURIComponent(segment); return decoded.split(/[\\/]/).some((part) => part === "." || part === "..") || decoded.includes("\\"); })) throw new SyntaxError("Path traversal is not allowed");
  const match = /^\/collections\/([^/?]+)(?:[/?]|$)/.exec(resolved);
  if (match && match[1] !== "aliases" && decodeURIComponent(match[1]!) !== collection) throw new SyntaxError("Collection paths must use the current sidebar collection or {collection_name}");
  if (/\{[^}]+\}/.test(resolved)) throw new SyntaxError("Replace the remaining path parameters");
  return resolved;
}

/** 将单条历史请求载入文档；集合路径转换为可随侧栏更新的占位符。 */
export function requestSnippet(method: string, path: string, body: string): string {
  const route = path.replace(/^\/collections\/(?!aliases(?:[/?]|$))[^/?]+/, "/collections/{collection_name}");
  return `${method} ${route}${body.trim() ? "\n" + body.trim() : ""}`;
}
