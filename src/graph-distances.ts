/** 将 Qdrant 的相似度统一为非负距离；支持距离矩阵的负距离兼容形式。 */
export function graphDistances(scores: number[] | Float64Array, metric?: string): Float32Array {
  let max = -Infinity;
  for (const score of scores) {
    if (!Number.isFinite(score)) throw new Error("Distance matrix contains a non-finite score");
    max = Math.max(max, score);
  }
  return Float32Array.from(scores, (score) => Math.max(0,
    metric === "Cosine" ? 1 - score : metric === "Euclid" || metric === "Manhattan" ? max <= 0 ? -score : score : max - score));
}
