/** Payload 图片字段和可安全放入 img 的地址。 */
export interface PayloadImage {
  /** 用于标题与辅助阅读的真实字段路径。 */ path: string;
  /** HTTP(S) 图片地址，不传递数据库凭据。 */ url: string;
}

/** 识别图片地址，保留签名查询参数，拒绝脚本、文件和内联 HTML URL。 */
export function imageUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && /\.(?:jpe?g|png|webp|gif|svg|avif|bmp)$/i.test(url.pathname) ? url.href : null;
  } catch { return null; }
}

/** 遍历嵌套 Payload 与数组，限制预览数量及深度以保持详情面板响应。 */
export function payloadImages(payload: Record<string, unknown>): PayloadImage[] {
  const images: PayloadImage[] = [], seen = new Set<string>();
  function visit(value: unknown, path: string, depth: number) {
    if (depth > 12 || images.length >= 24) return;
    const url = imageUrl(value);
    if (url && !seen.has(url)) { images.push({ path, url }); seen.add(url); }
    else if (Array.isArray(value)) value.slice(0, 80).forEach((child, index) => visit(child, `${path}[${index}]`, depth + 1));
    else if (value && typeof value === "object") for (const [key, child] of Object.entries(value)) {
      visit(child, path ? `${path}.${key}` : key, depth + 1);
      if (images.length >= 24) break;
    }
  }
  visit(payload, "", 0);
  return images;
}
