import { LayoutParams, TsneParams, UmapLayout, TsneLayout } from "@qdrant/graph-layout-wasm";
import { graphDistances } from "./graph-distances.ts";

/** 工作线程只接收近邻图，不接收 Point ID、密钥、Payload 或原始向量。 */
export interface GraphProjection {
  /** 使用的降维算法。 */ method: "UMAP" | "t-SNE";
  /** 顶点数量。 */ count: number;
  /** 图边的起点下标；页面使用可转移的紧凑缓冲区。 */ rows: number[] | Uint32Array;
  /** 图边的终点下标。 */ cols: number[] | Uint32Array;
  /** 服务端相似度或距离，保留解析后精度再换算为 f32 距离。 */ scores: number[] | Float64Array;
  /** 当前向量的距离度量；稀疏向量采用 Dot。 */ metric?: string;
  /** t-SNE 的困惑度。 */ perplexity: number;
  /** UMAP 的最小距离。 */ minDistance: number;
}

/** 用同一比例适配现有画布，避免超大数组展开导致栈溢出。 */
function fitted(flat: Float32Array): number[][] {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < flat.length; i += 2) {
    const x = flat[i]!, y = flat[i + 1]!;
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("Projection returned non-finite coordinates");
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  const scale = Math.min(580 / (maxX - minX || 1), 295 / (maxY - minY || 1));
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  return Array.from({ length: flat.length / 2 }, (_, i) => [320 + (flat[2 * i]! - cx) * scale, 175 + (flat[2 * i + 1]! - cy) * scale]);
}

/** 逐批运行 WASM，定期报告进度；取消时主线程直接终止此工作线程。 */
export function projectGraph(data: GraphProjection, progress: (done: number, total: number) => void): number[][] {
  let layout: UmapLayout | TsneLayout | undefined;
  try {
    if (data.count <= 2) return data.count < 2 ? Array.from({ length: data.count }, () => [320, 175]) : [[250, 175], [390, 175]];
    const rows = data.rows instanceof Uint32Array ? data.rows : Uint32Array.from(data.rows);
    const cols = data.cols instanceof Uint32Array ? data.cols : Uint32Array.from(data.cols);
    const distances = graphDistances(data.scores, data.metric);
    if (data.method === "UMAP") {
      const parameters = new LayoutParams();
      parameters.min_dist = data.minDistance; parameters.seed = 42;
      // wasm-bindgen 构造函数取得 parameters 所有权，不能再次手动释放。
      layout = new UmapLayout(data.count, rows, cols, distances, parameters);
    } else {
      const parameters = new TsneParams();
      parameters.perplexity = Math.min(data.perplexity, Math.max(1, (data.count - 1) / 3)); parameters.seed = 42;
      layout = new TsneLayout(data.count, rows, cols, distances, parameters);
    }
    let previous = 0;
    while (!layout.step(data.method === "UMAP" ? 5 : 10)) {
      if (performance.now() - previous > 200) {
        previous = performance.now();
        progress(layout.current_epoch(), layout.n_epochs());
      }
    }
    return fitted(layout.embedding());
  }
  finally { layout?.free(); }
}
