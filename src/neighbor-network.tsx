import { createPortal } from "react-dom";
import { PlotZoomBar, usePlotZoom } from "./plot-zoom";
import { HelpTip } from "./help-tip";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Translate } from "./i18n";

/** 一条无向近邻边；分数保留 Qdrant 使用的距离度量。 */
export interface GraphEdge {
  /** 起点 ID。 */ from: string;
  /** 终点 ID。 */ to: string;
  /** 查询返回的原始相似度或距离。 */ score: number;
}
/** 展示过的点和去重后的近邻关系，孤立点也保留。 */
export interface Network {
  /** 各节点的无损 ID 文本。 */ ids: string[];
  /** 同一对点只保留一条边。 */ edges: GraphEdge[];
}
/** 合并两个查询结果。排名方向由当前向量配置决定。 */
export function mergeNetwork(previous: Network, ids: string[], edges: GraphEdge[], smaller: boolean): Network {
  const links = new Map<string, GraphEdge>();
  for (const e of [...previous.edges, ...edges]) {
    if (e.from === e.to || !Number.isFinite(e.score)) continue;
    const key = [e.from, e.to].sort().join("|");
    const old = links.get(key);
    if (!old || (smaller ? old.score > e.score : old.score < e.score)) links.set(key, e);
  }
  return { ids: [...new Set([...previous.ids, ...ids])], edges: [...links.values()] };
}
/** Kruskal 按近邻优先级保留连通性，各不相连的分量独立成树。 */
export function spanningForest(graph: Network, smaller: boolean) {
  const parents = new Map(graph.ids.map((id) => [id, id]));
  function root(id: string): string {
    let node = id;
    while (parents.get(node)! !== node) node = parents.get(node)!;
    parents.set(id, node);
    return node;
  }
  return [...graph.edges]
    .sort((a, b) => (smaller ? a.score - b.score : b.score - a.score))
    .filter((e) => {
      const a = root(e.from),
        b = root(e.to);
      if (a === b) return false;
      parents.set(a, b);
      return true;
    });
}
/** 可点击的力导向图，切换生成树时沿用完整图的坐标，便于识别节点。 */
export function NeighborNetwork({
  graph,
  headerMeta,
  headerActions,
  center,
  smaller,
  explore,
  disabled,
  t,
}: {
  /** 标题内的节点统计。 */ headerMeta: HTMLElement | null;
  /** 标题右侧共用的连线方式和视图操作入口。 */ headerActions: HTMLElement | null;
  /** 至今探索过的图。 */ graph: Network;
  /** 当前中心点，可为空。 */ center: string;
  /** 距离值越小表示越近。 */ smaller: boolean;
  /** 获取新中心的近邻。 */ explore: (id: string) => void;
  /** 查询期间锁定导航。 */ disabled: boolean;
  /** 当前语言资源。 */ t: Translate;
}) {
  const [tree, setTree] = useState(false);
  const [coords, setCoords] = useState(new Map<string, { x: number; y: number }>());
  const [layingOut, setLayingOut] = useState(false);
  const controls = usePlotZoom();
  const { zoom, origin, setOrigin } = controls;
  const drag = useRef<{ id: number; start: DOMPoint; inverse: DOMMatrix; x: number; y: number } | null>(null);
  const panned = useRef(false);
  /** 鼠标抬起、取消或失去捕获时，保存已经完成的平移。 */
  function finishPan(element: SVGSVGElement) {
    if (!drag.current) return;
    const v = element.viewBox.baseVal;
    setOrigin([v.x + v.width / 2, v.y + v.height / 2]);
    drag.current = null; delete element.dataset.panning;
  }
  useEffect(() => {
    const worker = new Worker(new URL("./neighbor-layout.worker.ts", import.meta.url), { type: "module" });
    setLayingOut(true);
    worker.onmessage = (event) => { setCoords(new Map(event.data)); setLayingOut(false); worker.terminate(); };
    worker.onerror = () => { setLayingOut(false); worker.terminate(); };
    worker.postMessage(graph);
    return () => worker.terminate();
  }, [graph]);
  const edges = useMemo(() => (tree ? spanningForest(graph, smaller) : graph.edges), [tree, graph, smaller]);
  return (
    <>
      {headerMeta && createPortal(<span className="map-meta">{t("networkSize", { nodes: graph.ids.length, edges: edges.length })}<HelpTip t={t} title={t("neighbors")}><span>{t("graphHelp")}</span><span>{t("panMapHint")}</span></HelpTip></span>, headerMeta)}
      {headerActions && createPortal(<>
        <select className="graph-edge-select" aria-label={t("edgeView")} title={t("edgeView")} value={tree ? "tree" : "all"}
          onChange={(e) => setTree(e.target.value === "tree")}>
          <option value="all">{t("fullGraph")}</option>
          <option value="tree">{t("spanningTree")}</option>
        </select>
        <button type="button" disabled={zoom === 1 && origin[0] === 320 && origin[1] === 175} onClick={controls.reset}>{t("resetMapView")}</button>
      </>, headerActions)}
      <div className="neighbor-viewport" ref={controls.viewport}>
        <span className="graph-layout-status" role="status" hidden={!layingOut}>{layingOut ? t("graphWorker") : ""}</span>
      <svg className="analysis-plot graph-plot" ref={controls.svg} tabIndex={0}
        viewBox={`${origin[0]! - 320 / zoom} ${origin[1]! - 175 / zoom} ${640 / zoom} ${350 / zoom}`} role="group" aria-label={t("neighbors")}
        onPointerDown={(e) => {
          panned.current = false;
          if (!e.altKey || e.button !== 0) return;
          const inverse = e.currentTarget.getScreenCTM()?.inverse(); if (!inverse) return;
          const view = e.currentTarget.viewBox.baseVal;
          drag.current = { id: e.pointerId, start: new DOMPoint(e.clientX, e.clientY).matrixTransform(inverse), inverse, x: view.x, y: view.y };
          e.currentTarget.setPointerCapture(e.pointerId); e.currentTarget.dataset.panning = "true"; e.preventDefault();
        }}
        onPointerMove={(e) => {
          const d = drag.current; if (!d || d.id !== e.pointerId) return;
          const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(d.inverse), v = e.currentTarget.viewBox.baseVal;
          v.x = d.x + d.start.x - p.x; v.y = d.y + d.start.y - p.y; panned.current = true;
        }}
        onPointerUp={(e) => finishPan(e.currentTarget)}
        onPointerCancel={(e) => finishPan(e.currentTarget)}
        onLostPointerCapture={(e) => finishPan(e.currentTarget)}
      >
        {edges.map((e) => (
          <line
            key={e.from + "|" + e.to}
            x1={coords.get(e.from)?.x ?? 320}
            y1={coords.get(e.from)?.y ?? 175}
            x2={coords.get(e.to)?.x ?? 320}
            y2={coords.get(e.to)?.y ?? 175}
          >
            <title>
              {e.from} ↔ {e.to} · {e.score}
            </title>
          </line>
        ))}
        {graph.ids.map((id) => (
          <circle
            key={id}
            cx={coords.get(id)?.x ?? 320}
            cy={coords.get(id)?.y ?? 175}
            r={center === id ? 8 : 5}
            className={center === id ? "selected" : ""}
            role="button"
            aria-label={id}
            aria-pressed={center === id}
            tabIndex={disabled ? -1 : 0}
            onClick={() => {
              if (!disabled && !panned.current) explore(id);
            }}
            onKeyDown={(e) => {
              if (!disabled && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault();
                explore(id);
              }
            }}
          >
            <title>{id}</title>
          </circle>
        ))}
      </svg><PlotZoomBar controls={controls} t={t} /></div>
    </>
  );
}
