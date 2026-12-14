import { useEffect, useRef, useState } from "react";
import { parse } from "lossless-json";
import * as db from "./database";
import { ErrorNotice, type WorkspaceProps } from "./desktop";
import { tutorialSteps, type TutorialKind } from "./tutorial-model";
import { JsonEditor } from "./json-editor";
import { HelpTip } from "./help-tip";
import { useMutationConfirmation } from "./mutation-confirmation";

/** 可执行的练习步骤：独立创建集合，只有成功执行后才解锁下一步。 */
export function InteractiveTutorial({ profile, t, refresh, open, official }: WorkspaceProps & {
  /** 写入成功后刷新目录。 */ refresh: (created?: string) => Promise<void>;
  /** 查看练习集合。 */ open: (collection: string) => void;
  /** 进入官方快照载入页面。 */ official: () => void;
}) {
  const [kind, setKind] = useState<TutorialKind>("quickstart"), [name, setName] = useState("desktop_tutorial_" + crypto.randomUUID().slice(0, 8));
  const [step, setStep] = useState(0), [completed, setCompleted] = useState(-1), [drafts, setDrafts] = useState<Record<number, string>>({});
  const [response, setResponse] = useState<db.Response | null>(null), [error, setError] = useState<db.DatabaseError | null>(null), [busy, setBusy] = useState(false);
  const [created, setCreated] = useState(false);
  const ticket = useRef(0), running = useRef(false);
  const { confirmation, confirmMutation } = useMutationConfirmation(t, profile.id);
  const steps = tutorialSteps(kind, name.trim()), current = steps[step]!;
  const body = drafts[step] ?? (current.body === undefined ? "" : db.pretty(current.body));
  const topics: TutorialKind[] = ["quickstart", "filterBasic", "filterAdvanced", "fullText", "multivector", "sparse", "hybrid", "multitenancy"];
  useEffect(() => () => { ticket.current++; }, []);
  /** 更换主题创建新的练习空间，已有数据保留以便继续浏览。 */
  function reset(next: TutorialKind) {
    setKind(next); setName("desktop_tutorial_" + crypto.randomUUID().slice(0, 8)); setStep(0); setCompleted(-1); setDrafts({}); setCreated(false); setResponse(null); setError(null);
  }
  /** 目标集合一旦创建就锁定；任何步骤都只能写入这个练习集合。 */
  async function execute() {
    if (running.current || profile.readOnly || step > completed + 1 || !name.trim()) return;
    const turn = ++ticket.current; running.current = true; setBusy(true); setError(null);
    try {
      if (body) parse(body);
      if (step === 0 && (await db.collections(profile.id)).includes(name.trim())) throw new SyntaxError(t("collectionExists"));
      const mutation = current.method !== "GET" && current.method !== "POST";
      if (mutation && !await confirmMutation({ action: t(current.title), details: { name: profile.name, target: name.trim(), endpoint: current.method + " " + current.path }, body: body || null })) return;
      if (turn !== ticket.current) return;
      const result = await db.request(profile.id, current.method, current.path, body || null);
      if (turn !== ticket.current) return;
      setResponse(result); setCompleted((value) => Math.max(value, step));
      if (step === 0) { setCreated(true); await refresh(name.trim()); }
    } catch (reason) { if (turn === ticket.current) setError(db.databaseError(reason)); }
    finally { if (turn === ticket.current) { running.current = false; setBusy(false); } }
  }
  return <section className="interactive-tutorial">
    <div className="field-actions"><label className="grow">{t("tutorialTopic")}<select disabled={busy} value={kind} onChange={(event) => reset(event.target.value as TutorialKind)}>{topics.map((topic) => <option key={topic} value={topic}>{t(topic)}</option>)}</select></label>
      <button type="button" disabled={busy} onClick={official}>{t("tutorialLoadDataset")}</button></div>
    <div className="field-actions"><label className="grow"><span className="field-title">{t("tutorialCollection")}<HelpTip t={t} title={t("tutorialCollection")}>{t("tutorialCollectionHelp")}</HelpTip></span><input required disabled={busy || created} value={name} onChange={(event) => { setName(event.target.value); setDrafts({}); }} /></label>
      <button type="button" disabled={busy} onClick={() => reset(kind)}>{t("tutorialRestart")}</button>{created && <button type="button" onClick={() => open(name.trim())}>{t("openCollection")}</button>}</div>
    <nav className="tutorial-steps" aria-label={t("interactiveTutorials")}>{steps.map((item, index) => <button type="button" disabled={busy || index > completed + 1} aria-current={index === step} key={index} onClick={() => { setStep(index); setResponse(null); setError(null); }}>{index <= completed ? "✓ " : ""}{index + 1}. {t(item.title)}</button>)}</nav>
    <div className="tutorial-workbench operation-workbench">
      <article className="operation-card"><header className="operation-card-heading"><h2 className="field-title">{t(current.title)}<HelpTip t={t} title={t(kind)}>{t((kind + "Help") as Parameters<typeof t>[0])}</HelpTip></h2><span className="spacer" /><button className="primary" disabled={busy || profile.readOnly || !name.trim()} onClick={() => void execute()}>{t("send")}</button></header>
        <div className="request-endpoint"><span className="http-method">{current.method}</span><code>{current.path}</code></div>
        {current.body !== undefined && <JsonEditor value={body} onChange={(value) => setDrafts((previous) => ({ ...previous, [step]: value }))} onExecute={() => void execute()} t={t} />}
      </article>
      <article className="operation-card response-card" aria-busy={busy}><header className="operation-card-heading"><h2>{t("rawResponse")}</h2></header><div className="response-content"><ErrorNotice error={error} t={t} />
        {response ? <><p className="response-meta">HTTP {response.status} · {response.elapsedMs.toFixed(1)} ms</p><pre className="output">{db.pretty(parse(response.body))}</pre></> : <p className="response-empty" role="status">{t(busy ? "responsePending" : "noResponse")}</p>}</div>
      </article>
    </div>
    <div className="action-row"><span role="status">{t("tutorialCompleted", { done: completed + 1, total: steps.length })}</span><span className="spacer" />
      <button type="button" disabled={busy || step === 0} onClick={() => { setStep(step - 1); setResponse(null); }}>{t("previous")}</button><button type="button" disabled={busy || step > completed || step + 1 >= steps.length} onClick={() => { setStep(step + 1); setResponse(null); }}>{t("next")}</button></div>{confirmation}
  </section>;
}
