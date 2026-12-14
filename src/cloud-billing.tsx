import { useEffect, useState } from "react";
import { cloudRequest, cloudResult, type CloudAuth } from "./cloud-client";
import type { Translate } from "./i18n";
import * as db from "./database";
import { ErrorNotice } from "./desktop";
import { cloudItems } from "./cloud-response";
import { billingDiscount, billingMoney, billingNumber, billingPeriod, type CloudBillingTab } from "./cloud-billing-model";
/** 账单、优惠、合同和消费承诺均只读；原始金额与元数据可展开核对。 */
export function CloudBilling({ auth, t }: { /** 当前账户。 */ auth: CloudAuth; /** 当前语言。 */ t: Translate }) {
  const [tab, setTab] = useState<CloudBillingTab>("cloudInvoices");
  const [items, setItems] = useState<Record<string, unknown>[]>([]), [loading, setLoading] = useState(false), [revision, setRevision] = useState(0), [page, setPage] = useState(0);
  const [raw, setRaw] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<db.DatabaseError | null>(null);
  useEffect(() => {
    let alive = true; setLoading(true); setError(null); setPage(0); setItems([]); setRaw(null);
    cloudRequest(auth, tab).then((response) => {
      const value = cloudResult<Record<string, unknown>>(response), rows = cloudItems<Record<string, unknown>>(tab, value);
      if (alive) { setItems(rows); setRaw(value); }
    }).catch((reason) => { if (alive) setError(db.databaseError(reason)); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [auth.account, tab, revision]);
  const pages = Math.max(1, Math.ceil(items.length / 10)), current = Math.min(page, pages - 1);
  const invoice = tab === "cloudInvoices", discount = tab === "cloudDiscounts";
  const history = tab === "cloudCreditContracts" && Array.isArray(raw?.consumptionHistory) ? raw.consumptionHistory as Record<string, unknown>[] : [];
  /** 仅按当前语言展示有效时间，不把未知或非法服务端时间显示成 Invalid Date。 */
  function date(value?: string) { return value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(document.documentElement.lang) : value || "—"; }
  return <section className="cloud-billing"><div className="field-actions"><nav className="tabs">{(["cloudInvoices", "cloudDiscounts", "cloudCreditContracts", "cloudCommitments"] as const).map((item) => <button key={item} aria-current={tab === item} onClick={() => setTab(item)}>{t(item)}</button>)}</nav><span className="spacer" /><button disabled={loading} onClick={() => setRevision((value) => value + 1)}>{t("refresh")}</button></div>
    <ErrorNotice error={error} t={t} /><div className="analysis-table cloud-billing-table" aria-busy={loading}><table><thead><tr>
      <th>{t("cloudBillingItem")}</th>{invoice && <th>{t("cloudItemState")}</th>}
      <th>{t(invoice ? "cloudAmountMillicents" : discount ? "cloudDiscountValue" : "cloudContractTotal")}</th>
      {invoice ? <th>{t("cloudAmountDueMillicents")}</th> : !discount && <><th>{t("cloudUsedAmount")}</th><th>{t("cloudRemainingAmount")}</th></>}
      <th>{t(invoice ? "apiHistoryTime" : "cloudValidFrom")}</th>{!invoice && <th>{t("cloudValidUntil")}</th>}
    </tr></thead><tbody>{items.slice(current * 10, (current + 1) * 10).map((item, index) => {
      const period = billingPeriod(tab, item);
      return <tr key={String(item.id ?? index)}><td><details><summary>{String(item.number ?? item.name ?? item.id ?? index + 1)}</summary><pre className="output">{db.pretty(item)}</pre></details></td>
        {invoice && <td>{String(item.status ?? "—")}</td>}
        <td className="mono">{invoice ? billingNumber(item.totalAmount, true) : discount ? billingDiscount(item) : billingMoney(item.totalAmount, item.currency)}</td>
        {invoice ? <td className="mono">{billingNumber(item.amountDue)}</td> : !discount && <><td className="mono">{billingMoney(item.usedAmount, item.currency, true)}</td><td className="mono">{billingMoney(item.remainingAmount, item.currency, true)}</td></>}
        <td>{date(period.start)}</td>{!invoice && <td>{date(period.end)}</td>}
      </tr>;
    })}{!items.length && <tr><td colSpan={invoice ? 5 : discount ? 4 : 6} className="table-empty">{t(loading ? "loading" : "cloudNoItems")}</td></tr>}</tbody></table></div>
    <nav className="pagination"><span>{t("neighborResultRange", { start: items.length ? current * 10 + 1 : 0, end: Math.min((current + 1) * 10, items.length), total: items.length })}</span><span className="spacer" /><button disabled={!current} onClick={() => setPage(current - 1)}>{t("previous")}</button><span>{current + 1} / {pages}</span><button disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}>{t("next")}</button></nav>
    {history.length > 0 && <details><summary>{t("cloudCreditConsumption")}</summary><div className="analysis-table"><table><thead><tr><th>{t("cloudBillingMonth")}</th><th>{t("cloudUsedAmount")}</th></tr></thead><tbody>{history.map((item, index) => <tr key={index}><td>{billingNumber(item.year)}-{billingNumber(item.month).padStart(2, "0")}</td><td className="mono">{billingMoney(item.amount, item.currency, true)}</td></tr>)}</tbody></table></div></details>}
    {raw && <details><summary>{t("rawResponse")}</summary><pre className="output">{db.pretty(raw)}</pre></details>}
  </section>;
}
