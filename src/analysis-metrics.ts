/** 一次种子查询的真实命中与耗时，缺失服务端计时用 null 表示。 */
export interface RecallRow {
  /** 查询种子的完整 ID。 */ id: string;
  /** 精确与近似结果中共同 ID 的数量。 */ shared: number;
  /** 精确结果中的不同 ID 数量。 */ exact: number;
  /** 近似查询的服务端耗时，单位毫秒。 */ approximateMs: number | null;
  /** 精确查询的服务端耗时，单位毫秒。 */ exactMs: number | null;
  /** 近似查询端到端耗时，单位毫秒。 */ approximateClientMs: number;
  /** 精确查询端到端耗时，单位毫秒。 */ exactClientMs: number;
}

/** 计算总体均值和总体标准差；空集合返回 null，不将缺失结果显示为零。 */
export function statistics(values: number[]): { mean: number; deviation: number } | null {
  const finite = values.filter(Number.isFinite);
  if (!finite.length) return null;
  const mean = finite.reduce((sum, value) => sum + value, 0) / finite.length;
  const deviation = Math.sqrt(finite.reduce((sum, value) => sum + (value - mean) ** 2, 0) / finite.length);
  return { mean, deviation };
}

/** 服务端 time 使用秒；不以客户端耗时代替缺失的服务端计时。 */
export function serverMilliseconds(time: unknown): number | null {
  const value = time == null ? NaN : Number(time);
  return Number.isFinite(value) && value >= 0 ? value * 1000 : null;
}
