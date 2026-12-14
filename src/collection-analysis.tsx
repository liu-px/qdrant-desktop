import { HelpTip } from "./help-tip";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { isLosslessNumber, parse } from "lossless-json";
import { useCollectionInfo } from "./collection-overview";
import { collectionVectors } from "./query-vectors";
import { ErrorNotice, type WorkspaceProps } from "./desktop";
import type { Translate } from "./i18n";
import * as db from "./database";
import { sampleMap, type MapMethod } from "./map-sampling";
import { NeighborNetwork, mergeNetwork, type Network } from "./neighbor-network";
import { VectorMap, type MapSample, type NeighborMatrix } from "./vector-map";
import { serverMilliseconds, statistics, type RecallRow } from "./analysis-metrics";

/** 集合内的三个分析标签。 */
export type AnalysisMode = "distribution" | "neighbors" | "recall";
/** 进入近邻图时携带的 Point 和向量配置。 */
export interface GraphSeed {
  /** 用户选择的中心 Point ID。 */ id: string;
  /** 由分布图进入时沿用的向量字段。 */ field?: string;
}
/** 每次绘图固定使用提交时的参数。 */
type AnalysisResult =
  | { kind: "distribution"; sample: MapSample }
  | { kind: "neighbors"; center: string; points: db.Point[]; graph: Network }
  | { kind: "recall"; k: number; rows: RecallRow[] };

/** 图中保留累积关系，下方表格对应最近一次中心查询的排名。 */
function Neighborhood({
  headerMeta,
  headerActions,
  center,
  graph,
  smaller,
  points,
  explore,
  disabled,
  t,
}: {
  /** 探索过程中累积的节点与边。 */ graph: Network;
  /** 距离度量的排序方向。 */ smaller: boolean;
  /** 标题内的统计入口。 */ headerMeta: HTMLElement | null;
  /** 标题右侧操作入口。 */ headerActions: HTMLElement | null;
  /** 当前的中心 ID。 */ center: string;
  /** 已按服务端排名排序的邻居。 */ points: db.Point[];
  /** 以相邻点为新的中心继续查询。 */ explore: (id: string) => void;
  /** 请求期间锁定导航。 */ disabled: boolean;
  /** 当前界面语言。 */ t: Translate;
}) {
  // 排名列表不单独纵向滚动；每页固定五行，末页保留同样高度。
  const pageSize = 5;
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(points.length / pageSize));
  const current = Math.min(page, pages - 1);
  const offset = current * pageSize;
  useLayoutEffect(() => { setPage(0); }, [points, center]);
  return (
    <>
      <NeighborNetwork graph={graph} center={center} smaller={smaller} disabled={disabled} explore={explore} t={t} headerMeta={headerMeta} headerActions={headerActions} />
      {center && (
        <section className="neighbor-results" aria-label={t("neighborResults")} aria-busy={disabled}>
          <div className="neighbor-results-heading"><strong>{t("centerPoint")}</strong><code title={center}>{center}</code></div>
          <div className="neighbor-results-table">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>{t("pointId")}</th>
                <th>{t("score")}</th>
              </tr>
            </thead>
            <tbody>
              {points.slice(offset, offset + pageSize).map((p, i) => (
                <tr key={db.pointId(p.id)}>
                  <td>{offset + i + 1}</td>
                  <td>
                    <button type="button" className="cell-button" title={db.pointId(p.id)} disabled={disabled} onClick={() => explore(db.pointId(p.id))}>
                      {db.pointId(p.id)}
                    </button>
                  </td>
                  <td title={db.pointId(p.score)}>{db.pointId(p.score)}</td>
                </tr>
              ))}
              {!points.length && <tr><td colSpan={3} className="table-empty">{t("noPoints")}</td></tr>}
            </tbody>
          </table>
          </div>
          <nav className="pagination neighbor-pagination" aria-label={t("neighborPagination")}>
            <span className="neighbor-result-range" role="status">{t("neighborResultRange", { start: points.length ? offset + 1 : 0, end: Math.min(offset + pageSize, points.length), total: points.length })}</span>
            <div className="page-navigation">
              <button type="button" disabled={disabled || current === 0} onClick={() => setPage(current - 1)}><ChevronLeft size={15} aria-hidden="true" />{t("previous")}</button>
              <span>{t("pageOf", { current: current + 1, total: pages })}</span>
              <button type="button" disabled={disabled || current === pages - 1} onClick={() => setPage(current + 1)}>{t("next")}<ChevronRight size={15} aria-hidden="true" /></button>
            </div>
          </nav>
        </section>
      )}
    </>
  );
}

/** 检索和评估只按需发起请求；离开页面或取消后停止提交余下批次。 */
export function CollectionAnalysis({
  profile,
  collection,
  t,
  mode,
  seed,
  openGraph,
}: WorkspaceProps & {
  /** 当前分析标签。 */ mode: AnalysisMode;
  /** 数据浏览或分布图选中的起始点。 */ seed?: GraphSeed;
  /** 跨标签打开指定点的近邻。 */ openGraph: (id: string, field?: string) => void;
}) {
  const [headerMeta, setHeaderMeta] = useState<HTMLSpanElement | null>(null);
  const [headerActions, setHeaderActions] = useState<HTMLSpanElement | null>(null);
  const [revision, setRevision] = useState(0);
  const meta = useCollectionInfo(profile.id, collection, revision);
  const fields = meta.info?.config?.params ? collectionVectors(meta.info.config.params) : [];
  const [field, setField] = useState(seed?.field ?? "");
  const selected = fields.find((v) => v.name === field) ?? fields[0];
  const [sample, setSample] = useState(mode === "recall" ? 20 : 1000);
  const [preferred, setPreferred] = useState<MapMethod>("PCA");
  const [neighbors, setNeighbors] = useState(15), [perplexity, setPerplexity] = useState(30), [minDistance, setMinDistance] = useState(0.1);
  const [mapTimeout, setMapTimeout] = useState(180);
  const dense = selected?.size != null && !selected.multi;
  const method = !dense && preferred === "PCA" ? "UMAP" : preferred;
  const graphDegree = Math.max(neighbors, method === "t-SNE" ? Math.ceil(perplexity * 3) : 1);
  const sampleMax = method === "MDS" ? 500 : method === "PCA" ? Math.min(10000, Math.floor(8000000 / (selected?.size || 1))) : Math.min(100000, Math.floor(4000000 / Math.max(1, graphDegree)));
  const mapCount = Math.min(sample, sampleMax);
  const [color, setColor] = useState(""),
    [highlight, setHighlight] = useState("");
  const [colorMode, setColorMode] = useState("payload"), [scoreQuery, setScoreQuery] = useState("1");
  const smaller = selected?.distance === "Euclid" || selected?.distance === "Manhattan";
  const [graphSample, setGraphSample] = useState(80);
  const [k, setK] = useState(10),
    [ef, setEf] = useState(128);
  const [searchParams, setSearchParams] = useState("{}"), [searchTimeout, setSearchTimeout] = useState(30);
  const [filter, setFilter] = useState(""),
    [center, setCenter] = useState(seed?.id ?? "");
  const [history, setHistory] = useState<string[]>([]);
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [busy, setBusy] = useState(false),
    [issue, setIssue] = useState<db.DatabaseError | null>(null);
  const [progress, setProgress] = useState("");
  const ticket = useRef(0),
    autoSeed = useRef(false);
  const projection = useRef<AbortController | null>(null);
  const [mapRevision, setMapRevision] = useState(0);
  useEffect(
    () => () => {
      ticket.current++;
      projection.current?.abort();
    },
    [],
  );
  const path = db.collectionPath(collection) + "/points/";
  /** 通过现有 Rust 会话发起只读请求，保留 64 位 Point ID 的 JSON 类型。 */
  async function read<T>(route: string, body: unknown) {
    return db.result<T>(await db.request(profile.id, "POST", path + route, db.pretty(body)));
  }
  /** 保留当前图直到成功取得下一个中心，历史记录随成功导航更新。 */
  async function run(id = center, back = false, bootstrap = false) {
    if (!selected || busy) return;
    const turn = ++ticket.current;
    setIssue(null);
    setBusy(true);
    setProgress("");
    try {
      const condition = filter.trim() ? parse(filter) : undefined;
      if (
        condition !== undefined &&
        (!condition || typeof condition !== "object" || Array.isArray(condition) || isLosslessNumber(condition))
      )
        throw new SyntaxError(t("newFilterInvalid"));
      const using = selected.name || undefined;
      // 命名向量可只存在于部分点；抽样时剔除不含该字段的点。
      const sampleFilter = { must: [{ has_vector: selected.name }, ...(condition ? [condition] : [])] };
      const randomPoints = async (limit: number) =>
        (
          await read<{ points: db.Point[] }>("query", {
            query: { sample: "random" },
            filter: sampleFilter,
            limit,
            with_payload: false,
            with_vector: false,
          })
        ).points;
      let next: AnalysisResult;
      if (mode === "distribution") {
        const controller = new AbortController();
        projection.current = controller;
        try {
          const emphasis = highlight.trim() ? parse(highlight) : undefined;
          if (
            emphasis !== undefined &&
            (!emphasis || typeof emphasis !== "object" || Array.isArray(emphasis) || isLosslessNumber(emphasis))
          )
            throw new SyntaxError(t("newFilterInvalid"));
          const mapped = await sampleMap({
            profile: profile.id,
            path: db.collectionPath(collection),
            field: selected,
            count: mapCount,
            method,
            neighbors, perplexity, minDistance,
            timeoutMs: mapTimeout * 1000,
            color: colorMode === "payload" ? color.trim() : "",
            scoreQuery: colorMode === "score" ? parse(scoreQuery) : undefined,
            filter: sampleFilter,
            highlight: emphasis,
            signal: controller.signal,
            progress: (done, total) => setProgress(t("mapPrepared", { done, total })),
            projectionProgress: (done, total) => setProgress(t("mapProjectionProgress", { done, total })),
          });
          if (turn !== ticket.current) return;
          setMapRevision((value) => value + 1);
          next = { kind: mode, sample: mapped };
        } finally {
          if (projection.current === controller) projection.current = null;
        }
      } else if (mode === "neighbors" && bootstrap) {
        const matrix = await read<NeighborMatrix>("search/matrix/offsets", {
          sample: graphSample,
          limit: Math.min(k, graphSample - 1),
          using,
          filter: sampleFilter,
        });
        if (turn !== ticket.current) return;
        const ids = matrix.ids.map(db.pointId);
        const edges = matrix.scores.map((score, i) => ({
          from: ids[Number(matrix.offsets_row[i])]!,
          to: ids[Number(matrix.offsets_col[i])]!,
          score: Number(score),
        }));
        setCenter("");
        setHistory([]);
        next = { kind: mode, center: "", points: [], graph: mergeNetwork({ ids: [], edges: [] }, ids, edges, smaller) };
      } else if (mode === "neighbors") {
        const point = id.trim() ? db.lookupId(id.trim()) : (await randomPoints(1))[0]?.id;
        if (turn !== ticket.current) return;
        if (point === undefined) {
          if (id.trim()) throw new SyntaxError(t("invalidPointId"));
          next = { kind: mode, center: "", points: [], graph: { ids: [], edges: [] } };
        } else {
          const points = (
            await read<{ points: db.Point[] }>("query", {
              query: point,
              using,
              filter: condition,
              limit: k,
              with_payload: false,
            })
          ).points;
          if (turn !== ticket.current) return;
          const name = db.pointId(point);
          const prior = result?.kind === "neighbors" ? result.graph : { ids: [], edges: [] };
          const neighbors = points.map((p) => db.pointId(p.id));
          const graph = mergeNetwork(
            prior,
            [name, ...neighbors],
            points.map((p, i) => ({ from: name, to: neighbors[i]!, score: Number(p.score) })),
            smaller,
          );
          if (graph.ids.length > 300) throw new Error(t("graphLimit"));
          if (back) setHistory((h) => h.slice(0, -1));
          else if (result?.kind === "neighbors" && result.center && result.center !== name)
            setHistory((h) => [...h, result.center]);
          setCenter(name);
          next = { kind: mode, center: name, points, graph };
        }
      } else {
        const params = parse(searchParams);
        if (!params || typeof params !== "object" || Array.isArray(params) || isLosslessNumber(params)) throw new SyntaxError(t("recallParamsInvalid"));
        const extraParams = params as Record<string, unknown>;
        if (!Number.isSafeInteger(searchTimeout) || searchTimeout < 1 || searchTimeout > 300) throw new SyntaxError(t("recallTimeoutInvalid"));
        const seeds = await randomPoints(sample);
        const rows: RecallRow[] = [];
        /** 每次查询独立返回服务端 time，避免把整个批次耗时分摊给样本。 */
        async function measure(point: db.Point, exact: boolean) {
          const response = await db.request(profile.id, "POST", path + "query?timeout=" + searchTimeout, db.pretty({
            query: point.id, using, limit: k, filter: condition, with_payload: false, with_vector: false,
            params: { hnsw_ef: ef, ...extraParams, exact },
          }), Math.min(300000, (searchTimeout + 1) * 1000));
          const body = parse(response.body) as { time?: unknown; result: { points: db.Point[] } };
          return { points: body.result.points, serverMs: serverMilliseconds(body.time), clientMs: response.elapsedMs };
        }
        for (let i = 0; i < seeds.length; i += 4) {
          if (turn !== ticket.current) return;
          const chunk = seeds.slice(i, i + 4);
          const batch = await Promise.all(chunk.map((point) => Promise.all([measure(point, false), measure(point, true)])));
          if (turn !== ticket.current) return;
          chunk.forEach((p, j) => {
            const [approximate, reference] = batch[j]!;
            const approx = new Set(approximate.points.map((row) => db.pointId(row.id)));
            const exact = new Set(reference.points.map((row) => db.pointId(row.id)));
            rows.push({
              id: db.pointId(p.id),
              shared: [...exact].filter((x) => approx.has(x)).length,
              exact: exact.size,
              approximateMs: approximate.serverMs, exactMs: reference.serverMs,
              approximateClientMs: approximate.clientMs, exactClientMs: reference.clientMs,
            });
          });
          setProgress(t("samplesDone", { done: rows.length, total: seeds.length }));
        }
        next = { kind: mode, k, rows };
      }
      if (turn === ticket.current) setResult(next);
    } catch (e) {
      if (turn === ticket.current) setIssue(db.databaseError(e));
    } finally {
      if (turn === ticket.current) {
        setBusy(false);
        setProgress("");
      }
    }
  }
  useEffect(() => {
    if (mode === "neighbors" && seed?.id && selected && !autoSeed.current) {
      autoSeed.current = true;
      void run(seed.id);
    }
  }, [selected?.name, mode, seed?.id]);
  /** 参数变化后清空旧结论，避免把上一次的中心、过滤条件或 K 当作本次结果。 */
  function clear() {
    setResult(null);
    setIssue(null);
    setHistory([]);
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    void run();
  }
  const valid = result?.kind === "recall" ? result.rows.filter((r) => r.exact > 0) : [];
  const recallStats = statistics(valid.map((row) => row.shared / row.exact * 100));
  const timingRows = result?.kind === "recall" ? result.rows : [];
  const approximateStats = statistics(timingRows.flatMap((row) => row.approximateMs == null ? [] : [row.approximateMs]));
  const exactStats = statistics(timingRows.flatMap((row) => row.exactMs == null ? [] : [row.exactMs]));
  return (
    <section className="panel analysis-page">
      <form className={"analysis-controls" + (mode === "distribution" ? " analysis-distribution-controls" : "")} onSubmit={submit}>
        <label>
          {t("queryVectorField")}
          <select
            disabled={busy || !fields.length}
            value={selected?.name ?? ""}
            onChange={(e) => {
              setField(e.target.value);
              clear();
            }}
          >
            {fields.map((f) => (
              <option key={f.name} value={f.name}>
                {f.name || t("defaultVector")}
              </option>
            ))}
          </select>
        </label>
        {mode === "distribution" && (
          <>
            <label>
              {t("projectionMethod")}
              <select
                disabled={busy}
                value={method}
                onChange={(e) => {
                  setPreferred(e.target.value as MapMethod);
                  clear();
                }}
              >
                {(dense ? ["PCA", "UMAP", "t-SNE", "MDS"] : ["UMAP", "t-SNE", "MDS"]).map((m) => (
                  <option key={m} value={m}>
                    {m === "MDS" ? t("rankMds") : m}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        {mode !== "neighbors" && (
          <label>
            <span className="field-title">{t("sampleSize")}{mode === "distribution" && <HelpTip t={t} title={t("sampleSize")}><span>{t("sampleRange", { max: sampleMax })}</span><span>{t("mapLimitHelp")}</span></HelpTip>}</span>
            <input
              required
              type="number"
              min={mode === "recall" ? 1 : 2}
              max={mode === "recall" ? 100 : sampleMax}
              value={(mode === "distribution" ? mapCount : sample) || ""}
              disabled={busy}
              onChange={(e) => {
                setSample(Number(e.target.value));
                clear();
              }}
            />
          </label>
        )}
        {mode === "neighbors" && <label>{t("graphSamples")}<input type="number" min={10} max={200} step={10} disabled={busy} value={graphSample} onChange={(e) => setGraphSample(Number(e.target.value))} /></label>}
        {mode === "neighbors" && (
          <label className="seed-field">
            {t("centerPoint")}
            <input
              value={center}
              disabled={busy}
              placeholder={t("randomSeedPoint")}
              onChange={(e) => setCenter(e.target.value)}
            />
          </label>
        )}
        {mode !== "distribution" && (
          <label>
            {mode === "recall" ? "Top K" : t("neighborsCount")}
            <input
              required
              type="number"
              min={1}
              max={mode === "recall" ? 100 : 24}
              value={k || ""}
              disabled={busy}
              onChange={(e) => {
                setK(Number(e.target.value));
                clear();
              }}
            />
          </label>
        )}
        {mode === "recall" && (
          <><label>
            hnsw_ef
            <input
              required
              type="number"
              min={1}
              max={65536}
              value={ef || ""}
              disabled={busy}
              onChange={(e) => {
                setEf(Number(e.target.value));
                clear();
              }}
            />
          </label><label>{t("recallTimeout")}<input type="number" min={1} max={300} step={1} required disabled={busy} value={searchTimeout} onChange={(e) => { setSearchTimeout(Number(e.target.value)); clear(); }} /></label></>
        )}
        {mode === "distribution" && (
          <><label>{t("mapColorMode")}<select disabled={busy} value={colorMode} onChange={(e) => { setColorMode(e.target.value); clear(); }}><option value="none">{t("none")}</option><option value="payload">{t("payload")}</option><option value="score">{t("score")}</option></select></label>
          {colorMode === "payload" && <label>
            {t("colorField")}
            <input
              list="map-color-fields"
              value={color}
              disabled={busy}
              placeholder={t("optionalField")}
              onChange={(e) => {
                setColor(e.target.value);
                clear();
              }}
            />
            <datalist id="map-color-fields">
              {Object.keys(meta.info?.payload_schema ?? {}).map((key) => (
                <option key={key}>{key}</option>
              ))}
            </datalist>
          </label>}{colorMode === "score" && <label><span className="field-title">{t("mapColorQuery")}<HelpTip t={t} title={t("mapColorQuery")}>{t("mapColorQueryHelp")}</HelpTip></span><input required disabled={busy} value={scoreQuery} onChange={(e) => { setScoreQuery(e.target.value); clear(); }} placeholder='1 / "uuid" / [0.1, 0.2, 0.3]' /></label>}</>
        )}
        {mode === "distribution" && ["UMAP", "t-SNE"].includes(method) && <>
          <label>{t("mapNeighbors")}<input type="number" required min={2} max={200} step={1} disabled={busy} value={neighbors} onChange={(e) => { setNeighbors(Number(e.target.value)); clear(); }} /></label>
          {method === "t-SNE" ? <label>{t("mapPerplexity")}<input type="number" required min={1} max={100} disabled={busy} value={perplexity} onChange={(e) => { setPerplexity(Number(e.target.value)); clear(); }} /></label> :
            <label>{t("mapMinDistance")}<input type="number" required min={0} max={1} step={0.05} disabled={busy} value={minDistance} onChange={(e) => { setMinDistance(Number(e.target.value)); clear(); }} /></label>}
        </>}
        {mode === "distribution" && <label><span className="field-title">{t("mapRequestTimeout")}<HelpTip t={t} title={t("mapRequestTimeout")}>{t("mapRequestTimeoutHelp")}</HelpTip></span><input required type="number" min={1} max={300} step={1} disabled={busy} value={mapTimeout} onChange={(event) => setMapTimeout(Number(event.target.value))} /></label>}
        <div className="analysis-actions">
          <button className="primary analysis-run" type={busy ? "button" : "submit"} disabled={!busy && !selected}
            onClick={(event) => {
              if (!busy) return;
              event.preventDefault();
              ticket.current++;
              projection.current?.abort();
              setBusy(false);
              setProgress("");
            }}>
            <span aria-hidden={busy}>{t(mode === "distribution" ? "drawMap" : mode === "neighbors" ? "drawGraph" : "runRecall")}</span>
            <span aria-hidden={!busy}>{t("cancel")}</span>
          </button>
          {mode === "neighbors" && (
            <button
              type="button"
              disabled={busy || !selected || !Number.isInteger(k) || k < 1 || k > 24 || !Number.isInteger(graphSample) || graphSample < 10 || graphSample > 200}
              onClick={() => void run("", false, true)}
            >
              {t("sampleGraph")}
            </button>
          )}
        </div>
        <details>
          <summary>{t("filter")}</summary>
          <textarea
            aria-label={t("filter")}
            disabled={busy}
            value={filter}
            placeholder='{"must": []}'
            onChange={(e) => {
              setFilter(e.target.value);
              clear();
            }}
          />
          {mode === "distribution" && (
            <label>
              {t("highlightFilter")}
              <textarea
                value={highlight}
                disabled={busy}
                placeholder='{"must": []}'
                onChange={(e) => {
                  setHighlight(e.target.value);
                  clear();
                }}
              />
            </label>
          )}
        </details>
        {mode === "recall" && <details><summary className="field-title">{t("recallSearchParams")}<HelpTip t={t} title={t("recallSearchParams")}>{t("recallTimingHelp")}</HelpTip></summary>
          <textarea aria-label={t("recallSearchParams")} className="code" disabled={busy} value={searchParams} onChange={(e) => { setSearchParams(e.target.value); clear(); }} placeholder='{"hnsw_ef": 128, "quantization": {"rescore": true}}' />
        </details>}
      </form>
      <ErrorNotice t={t} error={meta.error ?? issue} />
      {meta.error && (
        <button className="quiet-button" onClick={() => setRevision((n) => n + 1)}>
          {t("retry")}
        </button>
      )}
      <article className="analysis-card">
        <header>
          <h2 className="field-title plot-heading">{t(mode)}{mode === "recall" && <HelpTip t={t} title={t(mode)}>{t("recallHelp")}</HelpTip>}<span className="plot-header-meta" ref={setHeaderMeta} /></h2>
          {busy && result && <span className="analysis-progress" role="status">{progress || t("loading")}</span>}
          <div className="plot-header-actions"><span className="plot-reset-slot" ref={setHeaderActions} />
          {result?.kind === "neighbors" && (
            <button
              disabled={busy}
              onClick={() => {
                clear();
                setCenter("");
              }}
            >
              {t("resetGraph")}
            </button>
          )}
          {mode === "neighbors" && history.length > 0 && (
            <button disabled={busy} onClick={() => void run(history[history.length - 1], true)}>
              {t("graphBack")}
            </button>
          )}
          </div>
        </header>
        {!result && (
          <p className="analysis-empty" role="status">
            {busy ? progress || t("loading") : t(meta.loading ? "loading" : !meta.error && !fields.length ? "noVectorFields" : "startAnalysis")}
          </p>
        )}
        {result?.kind === "distribution" &&
          (result.sample.ids.length ? (
            <VectorMap
              key={mapRevision}
              headerMeta={headerMeta} headerActions={headerActions}
              sample={result.sample}
              profile={profile.id}
              collection={collection}
              using={selected?.name ?? ""}
              explore={(id) => openGraph(id, selected?.name)}
              t={t}
            />
          ) : (
            <p>{t("mapEmpty")}</p>
          ))}
        {result?.kind === "neighbors" &&
          (result.graph.ids.length ? (
            <Neighborhood {...result} headerMeta={headerMeta} headerActions={headerActions} smaller={smaller} disabled={busy} explore={(id) => void run(id)} t={t} />
          ) : (
            <p>{t("mapEmpty")}</p>
          ))}
        {result?.kind === "recall" && (
          <>
            <div className="analysis-metrics">
              <div>
                {t("meanRecall", { k: result.k })}
                <strong>
                  {recallStats ? recallStats.mean.toFixed(1) + "% ± " + recallStats.deviation.toFixed(1) + "%" : "—"}
                </strong>
              </div>
              <div>
                {t("evaluated")}
                <strong>
                  {valid.length} / {result.rows.length}
                </strong>
              </div>
              <div>{t("recallApproximateTime")}<strong>{approximateStats ? approximateStats.mean.toFixed(2) + " ± " + approximateStats.deviation.toFixed(2) + " ms" : "—"}</strong></div>
              <div>{t("recallExactTime")}<strong>{exactStats ? exactStats.mean.toFixed(2) + " ± " + exactStats.deviation.toFixed(2) + " ms" : "—"}</strong></div>
            </div>
            {result.rows.length ? (
              <div className="analysis-table">
                <table>
                  <thead>
                    <tr>
                      <th>{t("pointId")}</th>
                      <th>{t("hitsExact")}</th>
                      <th>Recall@{result.k}</th>
                      <th>{t("recallApproximateTime")}</th><th>{t("recallExactTime")}</th>
                      <th>{t("recallApproximateClientTime")}</th><th>{t("recallExactClientTime")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.map((r) => (
                      <tr key={r.id}>
                        <td>{r.id}</td>
                        <td>
                          {r.shared} / {r.exact}
                        </td>
                        <td>{r.exact ? ((100 * r.shared) / r.exact).toFixed(1) + "%" : t("noReference")}</td>
                        <td>{r.approximateMs == null ? "—" : r.approximateMs.toFixed(2) + " ms"}</td><td>{r.exactMs == null ? "—" : r.exactMs.toFixed(2) + " ms"}</td>
                        <td>{r.approximateClientMs.toFixed(1)} ms</td><td>{r.exactClientMs.toFixed(1)} ms</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p>{t("mapEmpty")}</p>
            )}
          </>
        )}
      </article>
    </section>
  );
}
