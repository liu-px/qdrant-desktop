import { LosslessNumber, parse } from "lossless-json";
import type { NeighborMatrix } from "./vector-map";

/** 图中的下标和 f32 分数直接解析为 number，只有 Point ID 保留无损整数。
 * 避免为万级图的每条边创建多个 LosslessNumber 对象。 */
export function parseMapMatrix(body: string): NeighborMatrix {
  const parsed = parse(body, null, (raw: string) => {
    const value = Number(raw);
    return /^-?\d+$/.test(raw) && !Number.isSafeInteger(value) ? new LosslessNumber(raw) : value;
  }) as { result: NeighborMatrix };
  const matrix = parsed.result;
  matrix.ids = matrix.ids.map((id) => typeof id === "number" ? new LosslessNumber(String(id)) : id);
  if (matrix.scores.length !== matrix.offsets_row.length || matrix.scores.length !== matrix.offsets_col.length) throw new SyntaxError("Invalid distance matrix edge arrays");
  return matrix;
}
