import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CircleAlert, X } from "lucide-react";
import type { Translate } from "./i18n";

/** 紧邻字段的按需说明。浮层进入顶层，不参与表单或页面布局。 */
export function HelpTip({ t, title, children }: {
  /** 当前界面语言。 */ t: Translate;
  /** 说明所属字段或功能的名称。 */ title: string;
  /** 点击后展示的说明内容。 */ children: ReactNode;
}) {
  const id = useId(), trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  // label 内的首个可标记元素可能是说明按钮；显式关联真正的字段，保留调用方已有的 for/id。
  useLayoutEffect(() => {
    const label = trigger.current?.closest("label");
    if (!label || label.htmlFor) return;
    const control = label.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input:not([type="hidden"]), select, textarea');
    if (!control) return;
    const generated = !control.id, controlId = control.id || id + "-field";
    if (generated) control.id = controlId;
    label.htmlFor = controlId;
    return () => {
      if (label.htmlFor === controlId) label.removeAttribute("for");
      if (generated && control.id === controlId) control.removeAttribute("id");
    };
  });
  /** 优先放在按钮下方，空间不足时向上展开，并限制在窗口可见范围内。 */
  function place() {
    const target = panel.current, button = trigger.current;
    if (!target?.matches(":popover-open") || !button) return;
    const anchor = button.getBoundingClientRect(), bounds = target.getBoundingClientRect();
    const left = Math.max(12, Math.min(anchor.left, innerWidth - bounds.width - 12));
    const top = anchor.bottom + bounds.height + 8 <= innerHeight - 12 ? anchor.bottom + 8 :
      Math.max(12, anchor.top - bounds.height - 8);
    target.style.left = left + "px"; target.style.top = top + "px";
  }
  /** 鼠标与键盘共用同一入口，显示后直接聚焦说明内容。 */
  function toggle() {
    const target = panel.current!;
    target.togglePopover(); place();
    if (target.matches(":popover-open")) target.focus({ preventScroll: true });
  }
  /** Escape 和关闭按钮均只关闭说明，并将焦点返回感叹号入口。 */
  function close() {
    panel.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (!open) return;
    const onScroll = (event: Event) => { if (!panel.current?.contains(event.target as Node)) place(); };
    window.addEventListener("resize", place);
    document.addEventListener("scroll", onScroll, true);
    return () => { window.removeEventListener("resize", place); document.removeEventListener("scroll", onScroll, true); };
  }, [open]);
  return <span className="help-tip">
    <button type="button" className="icon-button help-trigger" ref={trigger} aria-label={t("helpFor", { subject: title })}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={id} onClick={(event) => {
        // 放在 label 或 checkbox 旁时，说明按钮不能触发表单提交或切换字段。
        event.preventDefault(); event.stopPropagation();
        toggle();
      }} onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault(); event.stopPropagation(); toggle();
      }}><CircleAlert size={15} aria-hidden="true" /></button>
    <span id={id} className="help-popover" ref={panel} popover="auto" role="dialog" tabIndex={-1} aria-labelledby={id + "-title"}
      onBeforeToggle={(event) => { event.currentTarget.inert = event.newState === "closed"; }}
      onToggle={(event) => { const visible = event.currentTarget.matches(":popover-open"); setOpen(visible); if (visible) place(); }}
      onClick={(event) => { event.preventDefault(); event.stopPropagation(); }}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); } }}>
      <span className="help-heading"><strong id={id + "-title"}>{title}</strong>
        <button type="button" className="icon-button" aria-label={t("close")} onClick={(event) => { event.preventDefault(); event.stopPropagation(); close(); }}><X size={15} aria-hidden="true" /></button>
      </span>
      <span className="help-content">{children}</span>
    </span>
  </span>;
}
