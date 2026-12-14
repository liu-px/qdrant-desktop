import { createPortal } from "react-dom";
import { PlotZoomBar, usePlotZoom } from "./plot-zoom";
import { HelpTip } from "./help-tip";
import { useMemo, useRef, useState, type PointerEvent } from "react";
import { MapCanvas, type MapRenderer } from "./map-canvas";
import * as db from "./database";
import type { Translate } from "./i18n";
import { MapPointResults } from "./map-point-results";

/** 服务端距离矩阵中的有序 Point ID 和非零位置。 */
export interface NeighborMatrix {
  /** 行列共用的 Point ID 顺序。 */ ids: db.Point["id"][];
  /** 每条边的起点行号。 */ offsets_row: number[];
  /** 每条边的终点列号。 */ offsets_col: number[];
  /** 与各条边对应的原始距离或相似度。 */ scores: number[];
}

/** 样本平面坐标与原始 ID 分开保存，复制过滤条件时保留整数精度。 */
export interface MapSample {
  /** 查询分数着色；未返回的分数保留 null。 */ scores?: (number | null)[];
  /** 分类着色值，null 表示字段缺失。 */ groups?: (string | null)[];
  /** 每个样本是否符合高亮过滤条件。 */ matches?: boolean[];
  /** 各坐标对应的服务端 ID。 */ ids: db.Point["id"][];
  /** 同比例缩放的二维投影坐标。 */ positions: number[][];
}

/** 鼠标按下时固定坐标变换，拖动画布时继续用同一比例换算屏幕位移。 */
interface MapDrag {
  /** 负责这次手势的指针。 */ pointerId: number;
  /** 收到本次捕获事件后才处理失去捕获，避免连续拖动时上一手势的延迟事件。 */ captured: boolean;
  /** 屏幕坐标到起始视图坐标的变换。 */ inverse: DOMMatrix;
  /** 按下位置在起始视图中的坐标。 */ start: DOMPoint;
  /** Alt 拖动时记录视口左上角，普通框选时为空。 */ panFrom: DOMPoint | null;
}

/** 支持平移、鼠标框选、键盘选点和围绕选区缩放。 */
export function VectorMap({
  sample,
  profile,
  collection,
  using,
  t,
  explore,
  headerMeta,
  headerActions,
}: {
  /** 标题旁的统计入口。 */ headerMeta: HTMLElement | null;
  /** 标题右侧的图表操作入口。 */ headerActions: HTMLElement | null;
  /** 读取选中点详情的连接。 */ profile: string;
  /** 抽样所属集合。 */ collection: string;
  /** 相似查询沿用绘图时的向量字段。 */ using: string;
  /** 最近一次成功返回的样本。 */ sample: MapSample;
  /** 当前界面语言。 */ t: Translate;
  /** 以所选 Point 为中心打开近邻图。 */ explore: (id: string) => void;
}) {
  const [selection, setSelection] = useState<number[]>([]);
  const [focused, setFocused] = useState<number | null>(null);
  const [box, setBox] = useState<number[] | null>(null);
  const [copied, setCopied] = useState(false);
  const [issue, setIssue] = useState("");
  const drag = useRef<MapDrag | null>(null);
  const renderer = useRef<MapRenderer>(null);
  const controls = usePlotZoom((bounds) => renderer.current?.draw(bounds));
  const { zoom, origin, setOrigin } = controls;
  /** 平移时只更新 SVG 视口，避免每次移动都重新渲染所有样本点。 */
  function movePan(svg: SVGSVGElement, gesture: MapDrag, point: DOMPoint) {
    if (!gesture.panFrom) return;
    const view = svg.viewBox.baseVal;
    view.x = gesture.panFrom.x + gesture.start.x - point.x;
    view.y = gesture.panFrom.y + gesture.start.y - point.y;
    renderer.current?.draw(view);
  }
  /** 松开、取消或失去指针捕获时，将当前视口位置交回 React。 */
  function finishDrag(e: PointerEvent<SVGSVGElement>) {
    const gesture = drag.current;
    if (gesture?.pointerId !== e.pointerId) return;
    if (gesture.panFrom) {
      const view = e.currentTarget.viewBox.baseVal;
      setOrigin([view.x + view.width / 2, view.y + view.height / 2]);
    }
    drag.current = null;
    delete e.currentTarget.dataset.panning;
    delete e.currentTarget.dataset.selecting;
    setBox(null);
  }
  /** 更新选区并清除上一次复制的状态。 */
  function select(indices: number[]) {
    setSelection(indices);
    setFocused(null);
    setCopied(false);
    setIssue("");
  }
  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const value of sample.groups ?? []) if (value !== null) counts.set(value, (counts.get(value) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([value]) => value);
  }, [sample]);
  const top = categories.slice(0, 7);
  const selected = useMemo(() => new Set(focused === null ? selection : [...selection, focused]), [selection, focused]);
  const ids = useMemo(() => selection.map((i) => sample.ids[i]!), [selection, sample.ids]);
  const scoreRange = useMemo(() => { let min = Infinity, max = -Infinity; for (const score of sample.scores ?? []) if (score != null) { min = Math.min(min, score); max = Math.max(max, score); } return min === Infinity ? null : { min, max }; }, [sample]);
  return (
    <>
      {scoreRange && <div className="map-legend"><span>{t("score")}</span><code>{scoreRange.min.toPrecision(5)}</code><span className="map-score-gradient" /><code>{scoreRange.max.toPrecision(5)}</code></div>}
      {sample.groups && (
        <div className="map-legend">
          {top.map((value, i) => (
            <span key={value}>
              <i className={"map-key tone-" + i} />
              {value || '""'}
            </span>
          ))}
          {categories.length > 7 && (
            <span>
              <i className="map-key tone-7" />
              {t("otherGroups")}
            </span>
          )}
          {sample.groups.includes(null) && (
            <span>
              <i className="map-key tone-8" />
              {t("missingField")}
            </span>
          )}
        </div>
      )}
      {headerMeta && createPortal(<span className="map-meta">
        {t("mapCount", { count: sample.ids.length })}<HelpTip t={t} title={t("distribution")}>{t("mapHelp")}</HelpTip>
        {sample.matches && " · " + t("highlightCount", { count: sample.matches.filter(Boolean).length })}
      </span>, headerMeta)}
      {headerActions && createPortal(<button type="button" disabled={zoom === 1 && origin[0] === 320 && origin[1] === 175} onClick={controls.reset}>
        {t("resetMapView")}
      </button>, headerActions)}
      <div className="map-viewport" ref={controls.viewport}>
      <MapCanvas sample={sample} selected={selected} top={top} zoom={zoom} origin={origin} renderer={renderer} />
      <svg
        className="analysis-plot" tabIndex={0} ref={controls.svg}
        onKeyDown={(e) => {
          if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
          e.preventDefault();
          const next = ((selection[0] ?? 0) + (e.key === "ArrowRight" ? 1 : -1) + sample.ids.length) % sample.ids.length;
          select([next]);
        }}
        aria-label={t("distribution")}
        role="group"
        viewBox={`${origin[0]! - 320 / zoom} ${origin[1]! - 175 / zoom} ${640 / zoom} ${350 / zoom}`}
        onPointerDown={(e) => {
          if (e.button !== 0 || drag.current) return;
          const svg = e.currentTarget, matrix = svg.getScreenCTM();
          if (!matrix) return;
          const inverse = matrix.inverse();
          const view = svg.viewBox.baseVal;
          drag.current = {
            pointerId: e.pointerId, captured: false, inverse,
            start: new DOMPoint(e.clientX, e.clientY).matrixTransform(inverse),
            panFrom: e.altKey ? new DOMPoint(view.x, view.y) : null,
          };
          if (e.altKey) {
            e.preventDefault();
            svg.dataset.panning = "true";
          }
          if (!e.altKey) svg.dataset.selecting = "true";
          svg.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const gesture = drag.current;
          if (gesture?.pointerId !== e.pointerId) return;
          const point = new DOMPoint(e.clientX, e.clientY).matrixTransform(gesture.inverse);
          if (gesture.panFrom) movePan(e.currentTarget, gesture, point);
          else setBox([gesture.start.x, gesture.start.y, point.x, point.y]);
        }}
        onPointerCancel={finishDrag}
        onGotPointerCapture={(e) => {
          if (drag.current?.pointerId === e.pointerId) drag.current.captured = true;
        }}
        onLostPointerCapture={(e) => {
          if (drag.current?.captured && !e.currentTarget.hasPointerCapture(e.pointerId)) finishDrag(e);
        }}
        onPointerUp={(e) => {
          const gesture = drag.current;
          if (gesture?.pointerId !== e.pointerId) return;
          const point = new DOMPoint(e.clientX, e.clientY).matrixTransform(gesture.inverse);
          if (gesture.panFrom) {
            movePan(e.currentTarget, gesture, point);
            finishDrag(e);
            return;
          }
          const {x, y} = point, {x: a, y: b} = gesture.start;
          if (Math.hypot(x - a, y - b) < 5 / zoom) {
            let best = -1, distance = 9 / zoom;
            sample.positions.forEach(([px, py], i) => { const d = Math.hypot(px! - x, py! - y); if (d < distance) { distance = d; best = i; } });
            select(best < 0 ? [] : [best]);
          } else
            select(
              sample.positions.flatMap(([px, py], i) =>
                px! >= Math.min(a, x) && px! <= Math.max(a, x) && py! >= Math.min(b, y) && py! <= Math.max(b, y)
                  ? [i]
                  : [],
              ),
            );
          finishDrag(e);
        }}
      >
        {box && (
          <rect
            x={Math.min(box[0]!, box[2]!)}
            y={Math.min(box[1]!, box[3]!)}
            width={Math.abs(box[0]! - box[2]!)}
            height={Math.abs(box[1]! - box[3]!)}
          />
        )}
      </svg><PlotZoomBar controls={controls} t={t} /></div>
      <div className="action-row">
        <span className="spacer" />
        <span>{t("selectionCount", { count: ids.length })}</span>
        <button
          disabled={!ids.length}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(db.pretty({ must: [{ has_id: ids }] }));
              setCopied(true);
            } catch (e) {
              setIssue(String(e));
            }
          }}
        >
          {t(copied ? "copied" : "copyFilter")}
        </button>
        <button disabled={ids.length !== 1} onClick={() => explore(db.pointId(ids[0]))}>
          {t("findNeighbors")}
        </button>
      </div>
      {!!ids.length && <MapPointResults ids={ids} profile={profile} collection={collection} using={using} t={t} explore={explore}
        focus={(id) => { const index = sample.ids.findIndex((value) => db.pointId(value) === id); setFocused(index >= 0 ? index : null); }} />}
      {issue && (
        <p className="notice error" role="alert">
          {issue}
        </p>
      )}
    </>
  );
}
