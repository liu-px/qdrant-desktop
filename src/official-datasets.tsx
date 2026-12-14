import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import * as db from "./database";
import { ErrorNotice, type WorkspaceProps } from "./desktop";
import { compatibleDataset, parseDatasets, type OfficialDataset } from "./dataset-model";
import { HelpTip } from "./help-tip";
import { useMutationConfirmation } from "./mutation-confirmation";

/** 官方目录与恢复流程独立于合成数据示例，恢复前核对版本与新集合名称。 */
export function OfficialDatasets({ profile, collection, serverVersion, t, refresh, open }: WorkspaceProps & {
  /** 导入后更新侧栏。 */ refresh: (created?: string) => Promise<void>;
  /** 查看成功导入的数据。 */ open: (collection: string) => void;
}) {
  const [datasets, setDatasets] = useState<OfficialDataset[]>([]), [selected, setSelected] = useState("");
  const [name, setName] = useState(""), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [error, setError] = useState<db.DatabaseError | null>(null), [result, setResult] = useState<db.Response | null>(null);
  const [revision, setRevision] = useState(0), [showAll, setShowAll] = useState(false), [imported, setImported] = useState("");
  const [page, setPage] = useState(0);
  const ticket = useRef(0), running = useRef(false);
  const { confirmation, confirmMutation } = useMutationConfirmation(t, profile.id);
  const chosen = datasets.find((dataset) => dataset.file_name === selected);
  useEffect(() => () => { ticket.current++; }, [profile.id]);
  useEffect(() => {
    let active = true; setLoading(true);
    invoke<db.Response>("official_dataset_manifest").then((response) => {
      const records = parseDatasets(JSON.parse(response.body));
      if (active) { setDatasets(records); setError(null); }
    }).catch((reason) => { if (active) setError(db.databaseError(reason)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [revision]);
  const filtered = datasets.filter((dataset) => showAll || compatibleDataset(dataset, serverVersion));
  const pages = Math.max(1, Math.ceil(filtered.length / 10)), current = Math.min(page, pages - 1);
  /** URL 固定到官方快照域名，导入仅允许创建新集合。 */
  async function restore() {
    if (profile.readOnly || running.current || !chosen || !compatibleDataset(chosen, serverVersion)) return;
    const turn = ++ticket.current, target = name.trim(); running.current = true; setBusy(true); setError(null);
    try {
      if (!target || (await db.collections(profile.id)).includes(target)) throw new SyntaxError(t("collectionExists"));
      const body = db.pretty({ location: "https://snapshots.qdrant.io/" + chosen.file_name, priority: "snapshot" });
      if (turn !== ticket.current || !await confirmMutation({ action: t("datasetImport"), details: { name: profile.name, target, endpoint: chosen.name }, body })) return;
      if (turn !== ticket.current) return;
      if ((await db.collections(profile.id)).includes(target)) throw new SyntaxError(t("collectionExists"));
      const response = await db.request(profile.id, "PUT", db.collectionPath(target) + "/snapshots/recover?wait=true", body);
      if (turn !== ticket.current) return;
      setResult(response); setImported(target); await refresh(target);
    } catch (reason) { if (turn === ticket.current) setError(db.databaseError(reason)); }
    finally { if (turn === ticket.current) { running.current = false; setBusy(false); } }
  }
  return <section className="official-datasets">
    <div className="field-actions"><h2 className="field-title">{t("officialDatasets")}<HelpTip t={t} title={t("officialDatasets")}>{t("datasetCatalogHelp")}</HelpTip></h2><span className="spacer" />
      <label className="check"><input type="checkbox" disabled={busy} checked={showAll} onChange={(e) => { setShowAll(e.target.checked); setPage(0); }} />{t("datasetShowIncompatible")}</label><button type="button" disabled={loading || busy} onClick={() => setRevision((value) => value + 1)}>{t("refresh")}</button></div>
    <ErrorNotice error={error} t={t} />
    <div className="analysis-table dataset-catalog" aria-busy={loading}><table><thead><tr><th>{t("datasetName")}</th><th>{t("snapshotSize")}</th><th>{t("vector")}</th><th>{t("approxPoints")}</th><th>{t("datasetCompatibility")}</th></tr></thead><tbody>
      {filtered.slice(current * 10, (current + 1) * 10).map((dataset) => <tr key={dataset.file_name} className={selected === dataset.file_name ? "selected-row" : ""}>
        <td><span className="field-title"><button type="button" className="cell-button" disabled={busy || !compatibleDataset(dataset, serverVersion)} onClick={() => { setSelected(dataset.file_name); setImported(""); setResult(null); setName(dataset.file_name.replace(/\.snapshot$/, "")); }}>{dataset.name}</button><HelpTip t={t} title={dataset.name}>{dataset.description}</HelpTip></span></td>
        <td>{(dataset.size / 1048576).toFixed(1)} MiB</td><td>{dataset.vectors?.name ? dataset.vectors.name + " · " : ""}{dataset.vectors?.size ?? "—"} · {dataset.vectors?.distance ?? "—"}<br /><small>{dataset.vectors?.model}</small></td><td>{dataset.vector_count.toLocaleString()}</td>
        <td>{compatibleDataset(dataset, serverVersion) ? t("datasetCompatible") : t("datasetIncompatible")}{dataset.min_version && <small className="dataset-version">≥ {dataset.min_version}</small>}{dataset.max_version && <small className="dataset-version">≤ {dataset.max_version}</small>}</td>
      </tr>)}
      {!filtered.length && <tr><td colSpan={5} className="table-empty">{t(loading ? "loading" : "datasetNoMatches")}</td></tr>}
    </tbody></table></div>
    <nav className="pagination"><span>{t("neighborResultRange", { start: filtered.length ? current * 10 + 1 : 0, end: Math.min((current + 1) * 10, filtered.length), total: filtered.length })}</span><span className="spacer" /><button disabled={busy || current === 0} onClick={() => setPage(current - 1)}>{t("previous")}</button><span>{current + 1} / {pages}</span><button disabled={busy || current + 1 >= pages} onClick={() => setPage(current + 1)}>{t("next")}</button></nav>
    <form className="field-actions" onSubmit={(event) => { event.preventDefault(); void restore(); }}><label className="grow">{t("newCollectionName")}<input required value={name} disabled={busy || !chosen || profile.readOnly} onChange={(e) => setName(e.target.value)} /></label>
      <button className="primary" disabled={busy || profile.readOnly || !chosen || !name.trim() || !compatibleDataset(chosen, serverVersion)}>{t(busy ? "loading" : "datasetImport")}</button>{imported && <button type="button" onClick={() => open(imported)}>{t("openCollection")}</button>}</form>
    <div className="dataset-result" role="status">{imported && <strong>{t("datasetImported", { collection: imported })}</strong>}{result && <details><summary>{t("rawResponse")}</summary><pre className="output">{result.body}</pre></details>}</div>{confirmation}
  </section>;
}
