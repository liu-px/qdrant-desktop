import { preferences } from "./client-storage.ts";
import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import type { Translate } from "./i18n";

/** Point 表格使用的稳定列标识，显示名称由当前语言提供。 */
export type PointColumn = "id" | "score" | "payload" | "vector";
/** 最小宽度保证表头及向量读取按钮仍能操作。 */
const minimum: Record<PointColumn, number> = { id: 100, score: 88, payload: 120, vector: 112 };
/** 单列最大宽度也用于校验本地偏好，避免无效存储撑出异常表格。 */
const maximum = 4096;

/** 一次指针拖动只修改 col 和 table，不在每帧重新渲染 Point 数据。 */
interface ColumnDrag {
  /** 捕获此次拖动的指针。 */ pointer: number;
  /** 正在调整的列下标。 */ index: number;
  /** 按下时的横坐标。 */ x: number;
  /** 开始时的实际列宽，用于从总位移计算新宽度。 */ initial: number[];
  /** 最近一次写入 DOM 的宽度。 */ current: number[];
  /** 开始前的偏好，null 表示使用自动列宽。 */ previous: number[] | null;
}

/** 只接受当前列结构对应的有限像素宽度，损坏或禁用的存储回退到自动布局。 */
function readWidths(key: string, columns: PointColumn[]): number[] | null {
  try {
    const value: unknown = JSON.parse(preferences.getItem(key) ?? "null");
    return Array.isArray(value) && value.length === columns.length && value.every((width, i) =>
      typeof width === "number" && Number.isFinite(width) && width >= minimum[columns[i]!] && width <= maximum) ? value : null;
  } catch { return null; }
}

/** 数据浏览和有分数的查询分别保存列宽；翻页、刷新和切换资源均沿用当前结构的偏好。 */
export function usePointColumns(columns: PointColumn[]) {
  const table = useRef<HTMLTableElement>(null);
  const key = "qdrant.pointColumns.v1." + columns.join(".");
  const [widths, setWidths] = useState<number[] | null>(() => readWidths(key, columns));
  const drag = useRef<ColumnDrag | null>(null);

  /** colgroup 优先决定像素宽度，表格超出容器时由现有表格滚动区承载。 */
  function apply(value: number[] | null) {
    const element = table.current;
    if (!element) return;
    element.style.width = value ? value.reduce((sum, width) => sum + width, 0) + "px" : "";
    element.querySelectorAll<HTMLTableColElement>("col").forEach((col, i) => { col.style.width = value ? value[i] + "px" : ""; });
    element.querySelectorAll<HTMLElement>(".column-resizer").forEach((handle, i) => {
      const width = value?.[i] ?? element.tHead?.rows[0]?.cells[i]?.getBoundingClientRect().width;
      if (width !== undefined) handle.setAttribute("aria-valuenow", String(Math.round(width)));
    });
  }
  /** 只在拖动结束或键盘操作后保存偏好，存储不可用不影响当前窗口。 */
  function save(value: number[] | null) {
    setWidths(value);
    try { if (value) preferences.setItem(key, JSON.stringify(value)); else preferences.removeItem(key); } catch { /* 浏览器禁用存储时继续使用本次列宽。 */ }
  }
  /** 成功抬起才提交；Escape、系统取消和丢失捕获均恢复拖动前的布局。 */
  function finish(commit: boolean, pointer?: number) {
    const session = drag.current;
    if (!session || (pointer !== undefined && session.pointer !== pointer)) return;
    drag.current = null;
    document.documentElement.classList.remove("point-column-resizing");
    delete table.current?.dataset.resizing;
    if (commit) save(session.current); else apply(session.previous);
  }
  useLayoutEffect(() => {
    finish(false);
    setWidths(readWidths(key, columns));
    return () => { if (drag.current) { drag.current = null; document.documentElement.classList.remove("point-column-resizing"); } };
  }, [key]);
  useLayoutEffect(() => {
    const element = table.current;
    if (!element) return;
    // 自动列宽随窗口变化；只更新辅助属性，不触发数据行重新渲染。
    const observer = new ResizeObserver(() => {
      element.querySelectorAll<HTMLElement>(".column-resizer").forEach((handle, i) => {
        const width = element.tHead?.rows[0]?.cells[i]?.getBoundingClientRect().width;
        if (width !== undefined) handle.setAttribute("aria-valuenow", String(Math.round(width)));
      });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  /** 开始时一次性测量全部列，后续移动沿用快照，避免交替测量和改写布局。 */
  function start(index: number, event: ReactPointerEvent<HTMLSpanElement>) {
    if (event.button !== 0 || drag.current || document.documentElement.classList.contains("point-column-resizing")) return;
    const row = table.current?.tHead?.rows[0];
    if (!row) return;
    event.preventDefault(); event.stopPropagation();
    const initial = Array.from(row.cells, (cell, i) => Math.max(minimum[columns[i]!], cell.getBoundingClientRect().width));
    drag.current = { pointer: event.pointerId, index, x: event.clientX, initial, current: initial, previous: widths };
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    document.documentElement.classList.add("point-column-resizing");
    table.current!.dataset.resizing = "true";
  }
  /** 左右拖动只调整这一列，其余列不重新分配，内容始终限制在各自单元格内。 */
  function move(index: number, event: ReactPointerEvent<HTMLSpanElement>) {
    const session = drag.current;
    if (!session || session.pointer !== event.pointerId || session.index !== index) return;
    const next = [...session.initial];
    next[index] = Math.min(maximum, Math.max(minimum[columns[index]!], session.initial[index]! + event.clientX - session.x));
    session.current = next;
    apply(next);
  }
  /** 键盘左右键每次调整 8px，Shift 为 32px；Home 恢复当前表格默认宽度。 */
  function step(index: number, amount: number) {
    const row = table.current?.tHead?.rows[0];
    if (!row) return;
    const next = Array.from(row.cells, (cell, i) => Math.max(minimum[columns[i]!], cell.getBoundingClientRect().width));
    next[index] = Math.min(maximum, Math.max(minimum[columns[index]!], next[index]! + amount));
    apply(next); save(next);
  }
  return { table, widths, columns, start, move, finish, step, isResizing: () => !!drag.current,
    reset: () => { finish(false); apply(null); save(null); },
    style: widths ? { width: widths.reduce((sum, width) => sum + width, 0) } satisfies CSSProperties : undefined,
  };
}

/** 每列表头右侧的窄拖动区，不遮挡标题、说明入口和向量读取按钮。 */
export function PointColumnResizer({ layout, column, label, t }: {
  /** 当前表格的列宽与拖动状态。 */ layout: ReturnType<typeof usePointColumns>;
  /** 要调整的列标识。 */ column: PointColumn;
  /** 当前语言下的表头文本。 */ label: string;
  /** 当前语言。 */ t: Translate;
}) {
  const index = layout.columns.indexOf(column);
  return <span className="column-resizer" role="separator" tabIndex={0} aria-orientation="vertical"
    aria-label={t("resizePointColumn", { column: label })} title={t("resizePointColumnHelp", { column: label })}
    aria-valuemin={minimum[column]} aria-valuemax={maximum} aria-valuenow={Math.round(layout.widths?.[index] ?? minimum[column])}
    onPointerDown={(event) => layout.start(index, event)} onPointerMove={(event) => layout.move(index, event)}
    onPointerUp={(event) => layout.finish(true, event.pointerId)} onPointerCancel={(event) => layout.finish(false, event.pointerId)} onLostPointerCapture={(event) => layout.finish(false, event.pointerId)}
    onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => { event.preventDefault(); event.stopPropagation(); layout.reset(); }}
    onKeyDown={(event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "Escape"].includes(event.key)) return;
      if (event.key === "Escape" && !layout.isResizing()) return;
      event.preventDefault(); event.stopPropagation();
      if (event.key === "Escape") layout.finish(false);
      else if (event.key === "Home") layout.reset();
      else layout.step(index, (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 32 : 8));
    }} />;
}
