import * as db from "./database";
import type { VectorField } from "./query-vectors";
import type { MapSample, NeighborMatrix } from "./vector-map";
import { parseMapMatrix } from "./map-matrix";

/** PCA 读取原始稠密向量，其他算法使用服务端距离矩阵。 */
export type MapMethod = "MDS" | "PCA" | "UMAP" | "t-SNE";

/** 读取已提交的样本，并在可终止的后台线程计算投影。 */
export async function sampleMap(options: {
  /** 当前连接 ID。 */ profile: string;
  /** 已编码的集合路径。 */ path: string;
  /** 服务端向量名称、类型和距离。 */ field: VectorField;
  /** 采样条件，其中包含 has_vector。 */ filter: unknown;
  /** 只改变点的显示强调，不参与抽样。 */ highlight?: unknown;
  /** 用于着色的 Payload 字段路径。 */ color: string;
  /** 按此查询对样本评分，仅用于着色。 */ scoreQuery?: unknown;
  /** 采样上限。 */ count: number;
  /** 已选计算方法。 */ method: MapMethod;
  /** 服务端为每个样本返回的近邻数量。 */ neighbors?: number;
  /** t-SNE 困惑度。 */ perplexity?: number;
  /** UMAP 最小距离。 */ minDistance?: number;
  /** 每个矩阵或数据请求的时限，包含 Rust 排队与网络，单位毫秒。 */ timeoutMs?: number;
  /** 页面离开或点击取消时中止后续批次和投影。 */ signal: AbortSignal;
  /** 当前已准备的样本数。 */ progress: (done: number, total: number) => void;
  /** 投影迭代进度，区别于数据读取进度。 */ projectionProgress?: (done: number, total: number) => void;
}): Promise<MapSample> {
  const { profile, path, field, filter, highlight, color, count, method, signal, progress } = options;
  const graph = method === "UMAP" || method === "t-SNE";
  const matrix = graph || method === "MDS";
  async function post<T>(route: string, body: unknown) {
    signal.throwIfAborted();
    const response = await db.request(profile, "POST", path + "/points" + route, db.pretty(body), options.timeoutMs);
    signal.throwIfAborted();
    return route === "/search/matrix/offsets" ? parseMapMatrix(response.body) as T : db.result<T>(response);
  }
  let ids: db.Point["id"][], input: object;
  const transfer: Transferable[] = [];
  const vectors: number[][] = [];
  if (matrix) {
    const m = await post<NeighborMatrix>("/search/matrix/offsets", {
      sample: count,
      limit: method === "MDS" ? count - 1 : Math.min(count - 1, Math.max(options.neighbors ?? 15, method === "t-SNE" ? Math.ceil(3 * (options.perplexity ?? 30)) : 0)),
      using: field.name || undefined,
      filter,
    });
    ids = m.ids;
    const base = {
      count: ids.length,
      smallerFirst: field.distance === "Euclid" || field.distance === "Manhattan",
      method, metric: field.distance, perplexity: options.perplexity ?? 30, minDistance: options.minDistance ?? 0.1,
    };
    if (graph) {
      // 所有权转交 worker，避免复制百万条边的 JS 数组；Point ID 始终留在页面。
      const rows = Uint32Array.from(m.offsets_row), cols = Uint32Array.from(m.offsets_col), scores = Float64Array.from(m.scores);
      input = { ...base, rows, cols, scores }; transfer.push(rows.buffer, cols.buffer, scores.buffer);
    } else input = { ...base, rows: m.offsets_row, cols: m.offsets_col, scores: m.scores };
  } else {
    const seeds = await post<{ points: db.Point[] }>("/query", {
      query: { sample: "random" },
      filter,
      limit: count,
      with_payload: false,
      with_vector: false,
    });
    ids = seeds.points.map((p) => p.id);
    input = { method, vectors };
  }
  const included: db.Point["id"][] = [];
  const groups = new Map<string, string>();
  const matches = new Set<string>();
  const batchSize = matrix ? 256 : Math.min(64, Math.max(1, Math.floor(65536 / (field.size || 1))));
  let offset = 0, completed = 0;
  const denseRows = new Map<string, number[]>();
  async function readBatches() {
   while (offset < ids.length) {
    const i = offset; offset += batchSize;
    const batch = ids.slice(i, i + batchSize);
    if (!matrix || color) {
      const rows = await post<db.Point[]>("", {
        ids: batch,
        with_vector: matrix ? false : field.name ? [field.name] : true,
        with_payload: color ? [color] : false,
      });
      for (const p of rows) {
        if (!matrix) {
          const raw = Array.isArray(p.vector) ? p.vector : (p.vector as Record<string, unknown>)?.[field.name];
          if (!Array.isArray(raw) || raw.length !== field.size) continue;
          const row = raw.map(Number);
          if (!row.every(Number.isFinite)) continue;
          denseRows.set(db.pointId(p.id), row);
        }
        if (color) {
          let value: unknown = p.payload;
          for (const key of color.split("."))
            value = value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
          if (value != null)
            groups.set(
              db.pointId(p.id),
              typeof value === "string" ? value : db.pretty(value).replace(/\s*\n\s*/g, " "),
            );
        }
      }
    }
    if (highlight) {
      const page = await post<{ points: db.Point[] }>("/scroll", {
        filter: { must: [{ has_id: batch }, highlight] },
        limit: batch.length,
        with_payload: false,
        with_vector: false,
      });
      for (const p of page.points) matches.add(db.pointId(p.id));
    }
    completed += batch.length; progress(completed, ids.length);
   }
  }
  await Promise.all(Array.from({ length: Math.min(4, Math.ceil(ids.length / batchSize)) }, readBatches));
  // 并发回包可以乱序，向量与 ID 必须按最初抽样顺序配对。
  for (const id of ids) { const row = denseRows.get(db.pointId(id)); if (row) { included.push(id); vectors.push(row); } }

  if (!matrix) ids = included;
  let scores: (number | null)[] | undefined;
  if (options.scoreQuery !== undefined && ids.length) {
    const result = await post<{ points: db.Point[] }>("/query", { query: options.scoreQuery, using: field.name || undefined,
      filter: { must: [{ has_id: ids }] }, limit: ids.length, with_payload: false, with_vector: false });
    const indexed = new Map(result.points.map((point) => [db.pointId(point.id), Number(point.score)]));
    scores = ids.map((id) => { const score = indexed.get(db.pointId(id)); return score !== undefined && Number.isFinite(score) ? score : null; });
  }
  signal.throwIfAborted();
  const worker = graph ? new Worker(new URL("./graph-projection.worker.ts", import.meta.url), { type: "module" }) : new Worker(new URL("./map-projection.worker.ts", import.meta.url), { type: "module" });
  let abort: (() => void) | undefined;
  try {
    const positions = await new Promise<number[][]>((resolve, reject) => {
      abort = () => reject(new DOMException("Aborted", "AbortError"));
      signal.addEventListener("abort", abort, { once: true });
      worker.onmessage = (e) => {
        if (e.data.error) reject(new Error(e.data.error));
        else if (e.data.progress) (options.projectionProgress ?? progress)(e.data.progress.done, e.data.progress.total);
        else resolve(graph ? e.data.positions : e.data);
      };
      worker.onerror = (e) => reject(new Error(e.message));
      worker.postMessage(input, transfer);
    });
    return {
      ids,
      positions,
      scores,
      groups: color ? ids.map((id) => groups.get(db.pointId(id)) ?? null) : undefined,
      matches: highlight ? ids.map((id) => matches.has(db.pointId(id))) : undefined,
    };
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
    worker.terminate();
  }
}
