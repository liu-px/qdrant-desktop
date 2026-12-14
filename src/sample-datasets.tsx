import { HelpTip } from "./help-tip";
import { useEffect, useRef, useState } from "react";
import * as db from "./database";
import { ErrorNotice, type WorkspaceProps } from "./desktop";
import { useMutationConfirmation } from "./mutation-confirmation";

/** 用固定三角函数生成可复现的簇，无需外部模型即可练习筛选、索引和近邻。 */
export function syntheticPoints(start: number, count: number, documents: boolean) {
  const categories = documents ? ["engineering", "science", "history", "design"] : ["shoes", "books", "electronics", "sports"];
  return Array.from({ length: count }, (_, offset) => {
    const i = start + offset, group = i % categories.length;
    const vector = Array.from({ length: 16 }, (_, j) => (j % 4 === group ? 1 : 0) + Math.sin((i + 1) * (j + 1) * 1.71) * 0.14);
    return { id: i + 1, vector, payload: { category: categories[group], price: (i * 37) % 500 + 1,
      active: i % 5 !== 0, title: categories[group] + " " + (i + 1), synthetic: true } };
  });
}
/** 仅创建新集合，取消后保留已完成批次以便查看或由用户删除。 */
export function DatasetExamples({ profile, t, refresh, open }: WorkspaceProps & {
  /** 创建后更新目录。 */ refresh: (created?: string) => Promise<void>;
  /** 打开完成的示例集合。 */ open: (name: string) => void;
}) {
  const [name, setName] = useState("desktop_sample"), [count, setCount] = useState(1000), [kind, setKind] = useState("products");
  const [busy, setBusy] = useState(false), [done, setDone] = useState(0), [created, setCreated] = useState("");
  const [finished, setFinished] = useState(false), [error, setError] = useState<db.DatabaseError | null>(null);
  const stop = useRef(false), alive = useRef(true);
  useEffect(() => () => { stop.current = true; alive.current = false; }, []);
  const { confirmation, confirmMutation } = useMutationConfirmation(t, profile.id);
  async function create() {
    if (busy || profile.readOnly) return;
    setBusy(true); setError(null); stop.current = false; setFinished(false); setDone(0); setCreated("");
    let targetCreated = false;
    try {
      const target = name.trim();
      if (!target || (await db.collections(profile.id)).includes(target)) throw new Error(t("collectionExists"));
      if (!await confirmMutation({ action: t("examples"), details: { name: profile.name, target }, body: db.pretty({ points: count, dimensions: 16, synthetic: true }) })) return;
      await db.request(profile.id, "PUT", db.collectionPath(target), db.pretty({ vectors: { size: 16, distance: "Cosine" } }));
      targetCreated = true; if (alive.current) setCreated(target);
      for (let offset = 0; offset < count && !stop.current; offset += 128) {
        const points = syntheticPoints(offset, Math.min(128, count - offset), kind === "documents");
        await db.request(profile.id, "PUT", db.collectionPath(target) + "/points?wait=true", db.pretty({ points }));
        if (alive.current) setDone(offset + points.length);
      }
      if (alive.current) { setFinished(!stop.current); await refresh(target); }
    } catch (e) { if (alive.current) { setError(db.databaseError(e)); if (targetCreated) await refresh(); } }
    finally { if (alive.current) setBusy(false); }
  }
  return <div className="examples-page">
    <form onSubmit={(e) => { e.preventDefault(); void create(); }}>
      <fieldset disabled={busy || profile.readOnly}><div className="form-grid">
        <label>{t("exampleName")}<input required value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label><span className="field-title">{t("exampleKind")}<HelpTip t={t} title={t("exampleKind")}><span>{t("exampleHelp")}</span><span>{t("sampleSeed")}</span></HelpTip></span><select value={kind} onChange={(e) => setKind(e.target.value)}><option value="products">{t("exampleProducts")}</option><option value="documents">{t("exampleDocuments")}</option></select></label>
        <label>{t("exampleSize")}<input type="number" required min={100} max={10000} step={100} value={count} onChange={(e) => setCount(Number(e.target.value))} /></label>
      </div><div className="action-row"><span className="spacer" /><button className="primary">{t("create")}</button></div></fieldset>
    </form>
    {busy && <div className="field-actions"><progress value={done} max={count} /><span role="status">{t("exampleProgress", { done, total: count })}</span><button onClick={() => { stop.current = true; }}>{t("cancel")}</button></div>}
    <ErrorNotice error={error} t={t} />
    {created && !busy && <p role="status">{t(finished ? "exampleComplete" : "examplePartial")}</p>}
    {created && !busy && <div className="action-row"><span className="spacer" /><button onClick={() => open(created)}>{t("openCollection")}</button></div>}
    <div className="examples-guide"><span className="field-title">{t("usageGuide")}<HelpTip t={t} title={t("usageGuide")}>{(["tutorialStep1", "tutorialStep2", "tutorialStep3", "tutorialStep4"] as const).map((step) => <span key={step}>{t(step)}</span>)}</HelpTip></span></div>
    {confirmation}
  </div>;
}
