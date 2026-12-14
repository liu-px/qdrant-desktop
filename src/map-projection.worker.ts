import { TSNE, UMAP } from "@saehrimnir/druidjs";

/** 计算线程只接收数值矩阵，原始 64 位 ID 留在主线程。 */
interface ProjectionInput {
  /** 抽样点数。 */ count: number;
  /** 各边对应的源点行号。 */ rows: number[];
  /** 各边对应的目标列号。 */ cols: number[];
  /** 每条边的服务端距离或相似度。 */ scores: number[];
  /** 欧氏、曼哈顿等距离使用升序。 */ smallerFirst: boolean;
}

/** 用双向近邻排名构造对称距离，再以经典 MDS 的前两个正特征分量投影。 */
function projectRanks({ count: n, rows: indices, cols, scores, smallerFirst }: ProjectionInput): number[][] {
  if (n < 2) return Array.from({ length: n }, () => [320, 175]);
  const rows = Array.from({ length: n }, () => [] as { col: number; score: number }[]);
  scores.forEach((score, i) => {
    const row = indices[i]!,
      col = cols[i]!;
    if (row !== col && rows[row] && col >= 0 && col < n) rows[row].push({ col, score: Number(score) });
  });
  const ranks = rows.map((row, i) => {
    const rank = new Float64Array(n).fill(1);
    rank[i] = 0;
    row.sort((a, b) => (smallerFirst ? a.score - b.score : b.score - a.score));
    for (let start = 0; start < row.length;) {
      let end = start + 1;
      while (end < row.length && row[start]!.score === row[end]!.score) end++;
      for (let j = start; j < end; j++) rank[row[j]!.col] = (start + end + 1) / (2 * (n - 1));
      start = end;
    }
    return rank;
  });
  const gram = ranks.map((row, i) => row.map((r, j) => ((r + ranks[j]![i]!) / 2) ** 2));
  const means = gram.map((row) => row.reduce((a, b) => a + b, 0) / n);
  const mean = means.reduce((a, b) => a + b, 0) / n;
  gram.forEach((row, i) =>
    row.forEach((d, j) => {
      row[j] = -0.5 * (d - means[i]! - means[j]! + mean);
    }),
  );
  const shift = Math.max(...gram.map((row) => row.reduce((a, b) => a + Math.abs(b), 0)));
  const axes: number[][] = [];
  const scales: number[] = [];
  for (let axis = 0; axis < 2; axis++) {
    let v = means.map((_, i) => Math.sin((i + 1) * (axis + 2) * 1.37));
    for (let step = 0; step < 90; step++) {
      const w = gram.map((row, i) => row.reduce((sum, x, j) => sum + x * v[j]!, shift * v[i]!));
      const avg = w.reduce((a, b) => a + b, 0) / n;
      const prev = axes[0];
      const along = prev ? w.reduce((sum, x, i) => sum + x * prev[i]!, 0) : 0;
      const centered = w.map((x, i) => x - avg - along * (prev?.[i] ?? 0));
      const norm = Math.hypot(...centered);
      if (norm < 1e-10) {
        v = centered.map(() => 0);
        break;
      }
      v = centered.map((x) => x / norm);
    }
    axes.push(v);
    scales.push(
      Math.sqrt(
        Math.max(
          0,
          gram.reduce((sum, row, i) => sum + v[i]! * row.reduce((a, x, j) => a + x * v[j]!, 0), 0),
        ),
      ),
    );
  }
  const xs = axes[0]!.map((x) => x * scales[0]!);
  const ys = axes[1]!.map((y) => y * scales[1]!);
  return fit(xs, ys);
}

/** 两轴共用比例，保持图形纵横比。 */
function fit(xs: number[], ys: number[]) {
  const scale = Math.min(
    580 / (Math.max(...xs) - Math.min(...xs) || 1e-8),
    295 / (Math.max(...ys) - Math.min(...ys) || 1e-8),
  );
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2,
    cy = (Math.max(...ys) + Math.min(...ys)) / 2;
  return xs.map((x, i) => [320 + (x - cx) * scale, 175 + (ys[i]! - cy) * scale]);
}

/** 使用中心化矩阵的乘积迭代主轴，无需分配维度平方大小的协方差矩阵。 */
function principalComponents(rows: number[][]) {
  const d = rows[0]!.length,
    n = rows.length;
  const mean = new Float64Array(d);
  for (const row of rows) for (let j = 0; j < d; j++) mean[j]! += row[j]! / n;
  for (const row of rows) for (let j = 0; j < d; j++) row[j]! -= mean[j]!;
  const axes: Float64Array[] = [];
  for (let axis = 0; axis < 2; axis++) {
    let v = Float64Array.from({ length: d }, (_, i) => Math.sin((i + 1) * (axis + 1.5)));
    for (let step = 0; step < 36; step++) {
      const w = new Float64Array(d);
      for (const row of rows) {
        let dot = 0;
        for (let j = 0; j < d; j++) dot += row[j]! * v[j]!;
        for (let j = 0; j < d; j++) w[j]! += row[j]! * dot;
      }
      const prev = axes[0];
      if (prev) {
        const along = w.reduce((s, x, j) => s + x * prev[j]!, 0);
        for (let j = 0; j < d; j++) w[j]! -= along * prev[j]!;
      }
      const norm = Math.sqrt(w.reduce((s, x) => s + x * x, 0));
      v = norm < 1e-12 ? w.fill(0) : w.map((x) => x / norm);
      if (norm < 1e-12) break;
    }
    axes.push(v);
  }
  return rows.map((row) => axes.map((v) => row.reduce((sum, x, j) => sum + x * v[j]!, 0)));
}

/** 稠密向量的原始分量仅传入计算线程，点的身份和业务数据保留在主线程。 */
interface DenseProjection {
  /** 用户选择的降维方法。 */ method: "PCA" | "UMAP" | "t-SNE";
  /** 维度相同的样本向量。 */ vectors: number[][];
}

/** 对空集、单点、两个点和重合样本给出有限坐标。 */
function projectDense({ vectors, method }: DenseProjection) {
  if (vectors.length < 2) return vectors.map(() => [320, 175]);
  const identical = vectors.every((row) => row.every((x, j) => x === vectors[0]![j]));
  if (identical) return vectors.map(() => [320, 175]);
  const n = vectors.length;
  let points;
  if (method === "PCA" || n === 2) points = principalComponents(vectors);
  else if (method === "UMAP") points = new UMAP(vectors, { n_neighbors: Math.min(15, n - 1), seed: 42 }).transform();
  else points = new TSNE(vectors, { perplexity: Math.min(30, (n - 1) / 2), seed: 42 }).transform(350);
  if (points.some((row) => !Number.isFinite(row[0]) || !Number.isFinite(row[1])))
    throw new Error("Projection returned non-finite coordinates");
  return fit(
    points.map((row) => row[0]!),
    points.map((row) => row[1]!),
  );
}

/** 单次投影结束或取消后，调用方关闭工作线程。 */
self.onmessage = (event: MessageEvent<ProjectionInput | DenseProjection>) =>
  self.postMessage("vectors" in event.data ? projectDense(event.data) : projectRanks(event.data));
