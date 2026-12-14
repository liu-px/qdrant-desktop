import { isLosslessNumber } from "lossless-json";

/** 官方账单目录的四种资源类型，分别使用各自的字段与金额单位。 */
export type CloudBillingTab = "cloudInvoices" | "cloudDiscounts" | "cloudCreditContracts" | "cloudCommitments";

/** 输出原始数值文本，禁止把高精度金额强制转换为 JS number 或自行换算币种。 */
export function billingNumber(value: unknown, zeroDefault = false): string {
  if (value === undefined && zeroDefault) return "0";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "—";
  if (isLosslessNumber(value)) return value.toString();
  return typeof value === "string" && /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value) ? value : "—";
}

/** 合同金额与固定优惠使用明确的 ISO 币种，发票的 millicents 由列标题标明。 */
export function billingMoney(value: unknown, currency: unknown, zeroDefault = false): string {
  const text = billingNumber(value, zeroDefault);
  return text === "—" ? text : text + (typeof currency === "string" && /^[A-Z]{3}$/.test(currency) ? " " + currency : "");
}

/** 百分比和固定金额是两个互斥的优惠类型；protobuf 可省略数值为零的标量。 */
export function billingDiscount(item: Record<string, unknown>): string {
  const percentage = item.percentage;
  if (percentage && typeof percentage === "object" && !Array.isArray(percentage)) {
    const number = billingNumber((percentage as Record<string, unknown>).value, true);
    return number === "—" ? number : number + "%";
  }
  const fixed = item.fixed;
  if (fixed && typeof fixed === "object" && !Array.isArray(fixed)) {
    const value = fixed as Record<string, unknown>;
    return billingMoney(value.value, value.currency);
  }
  return "—";
}

/** 返回当前目录实际定义的时间字段，原值保留在详细 JSON。 */
export function billingPeriod(tab: CloudBillingTab, item: Record<string, unknown>): { start?: string; end?: string } {
  const start = tab === "cloudInvoices" ? item.createdAt : tab === "cloudDiscounts" ? item.validFrom : item.activeFrom;
  const end = tab === "cloudInvoices" ? undefined : tab === "cloudDiscounts" ? item.validUntil : item.activeTo;
  return { start: typeof start === "string" ? start : undefined, end: typeof end === "string" ? end : undefined };
}
