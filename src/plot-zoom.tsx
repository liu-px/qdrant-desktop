import { useEffect, useRef, useState } from "react";
import type { Translate } from "./i18n";

/** 图表视口的中心与比例，固定世界坐标为 640 × 350。 */
interface PlotView {
  /** 当前缩放倍率。 */ zoom: number;
  /** 视口中心的世界坐标。 */ origin: number[];
}
/** 提供给 Canvas 的可见世界坐标范围。 */
export interface PlotBounds {
  /** 视口左边界。 */ x: number;
  /** 视口上边界。 */ y: number;
  /** 可见宽度。 */ width: number;
  /** 可见高度。 */ height: number;
}
/** SVG 与 Canvas 共用同一视口，Ctrl 滚轮以鼠标所在点为缩放中心。 */
export function usePlotZoom(paint?: (bounds: PlotBounds) => void) {
  const [view, setView] = useState<PlotView>({ zoom: 1, origin: [320, 175] });
  const [active, setActive] = useState(false);
  const viewport = useRef<HTMLDivElement>(null), svg = useRef<SVGSVGElement>(null);
  const latest = useRef(view), drawing = useRef(paint), holding = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  drawing.current = paint;
  /** 收起已操作的滑条时，将键盘焦点交还图表。 */
  function hide() {
    const bar = viewport.current?.querySelector(".plot-zoom-overlay");
    if (bar?.contains(document.activeElement)) svg.current?.focus({ preventScroll: true });
    setActive(false);
  }
  /** 只在缩放操作期间展示控件，最后一次操作后延迟收起。 */
  function reveal() {
    setActive(true); clearTimeout(timer.current);
    if (!holding.current) timer.current = setTimeout(hide, 1000);
  }
  /** 同一帧同步 SVG 和 Canvas，连续滚轮事件不会使用上一个画面的比例。 */
  function commit(next: PlotView) {
    latest.current = next;
    const bounds = { x: next.origin[0]! - 320 / next.zoom, y: next.origin[1]! - 175 / next.zoom, width: 640 / next.zoom, height: 350 / next.zoom };
    svg.current?.setAttribute("viewBox", [bounds.x, bounds.y, bounds.width, bounds.height].join(" "));
    drawing.current?.(bounds); setView(next);
  }
  /** 滑条围绕当前视口中心缩放，滚轮则保留鼠标下的世界坐标。 */
  function scale(value: number, pivot?: DOMPoint) {
    if (!Number.isFinite(value)) return;
    const zoom = Math.max(.25, Math.min(6, value));
    const previous = latest.current;
    const box = svg.current?.viewBox.baseVal;
    const center = box ? [box.x + box.width / 2, box.y + box.height / 2] : previous.origin;
    const ratio = previous.zoom / zoom;
    const origin = pivot ? [pivot.x + (center[0]! - pivot.x) * ratio, pivot.y + (center[1]! - pivot.y) * ratio] : center;
    commit({ zoom, origin }); reveal();
  }
  useEffect(() => {
    const frame = viewport.current, plot = svg.current;
    if (!frame || !plot) return;
    /** 显式使用非被动监听，阻止 Ctrl 滚轮触发整个 WebView 的页面缩放。 */
    function wheel(event: WheelEvent) {
      if (!event.ctrlKey) return;
      event.preventDefault(); event.stopPropagation();
      if (plot!.dataset.panning || plot!.dataset.selecting) return;
      const matrix = plot!.getScreenCTM();
      if (!matrix) return;
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? frame!.clientHeight : 1;
      const delta = Math.max(-240, Math.min(240, event.deltaY * unit));
      if (delta !== 0) scale(latest.current.zoom * Math.exp(-delta * .0015), point);
    }
    function key(event: KeyboardEvent) {
      if (!plot!.contains(event.target as Node) && event.target !== plot) return;
      if (!["+", "=", "-", "_"].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      scale(latest.current.zoom * (event.key === "-" || event.key === "_" ? 1 / 1.2 : 1.2));
    }
    frame.addEventListener("wheel", wheel, { passive: false });
    frame.addEventListener("keydown", key);
    return () => { frame.removeEventListener("wheel", wheel); frame.removeEventListener("keydown", key); clearTimeout(timer.current); };
  }, []);
  return { ...view, viewport, svg, active, scale,
    /** 平移松开时提交最终中心。 */ setOrigin: (origin: number[]) => commit({ zoom: latest.current.zoom, origin }),
    /** 复位不唤出缩放条，保持右上角按钮的独立操作。 */ reset: () => { holding.current = false; clearTimeout(timer.current); setActive(false); commit({ zoom: 1, origin: [320, 175] }); },
    /** 拖动滑条时保持可见，松开后再计时。 */ hold: () => { holding.current = true; reveal(); },
    /** 松开、取消或失去捕获时结束拖动。 */ release: () => { holding.current = false; reveal(); },
  };
}
/** 浮在图内的临时滑条，显示和隐藏均不占据页面高度。 */
export function PlotZoomBar({ controls, t }: {
  /** 所属图表的缩放状态和操作。 */ controls: ReturnType<typeof usePlotZoom>;
  /** 界面语言。 */ t: Translate;
}) {
  return <div className="plot-zoom-overlay" hidden={!controls.active} inert={!controls.active}
    onPointerDown={controls.hold} onPointerUp={controls.release} onPointerCancel={controls.release}
    onLostPointerCapture={controls.release}>
    <input type="range" min={.25} max={6} step={.01} value={controls.zoom} aria-label={t("zoom")}
      aria-valuetext={Math.round(controls.zoom * 100) + "%"} onChange={(event) => controls.scale(Number(event.target.value))} />
    <output>{Math.round(controls.zoom * 100)}%</output>
  </div>;
}
